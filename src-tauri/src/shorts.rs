//! "Make shorts": runs the DaVinci Resolve pipeline (resolve/shorts_pipeline.py,
//! P3/P4) on clips the user picks, streams its log to the screen, and reads the
//! report.json it writes so each finished short can become a draft post.
//!
//! The script folder is a setting of this computer. The caption style is the
//! group's own (styles/<group>.json, falling back to styles/default.json), so
//! groups never share a style by accident.

use crate::commands::AppState;
use crate::groups;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};

const SETTINGS: &str = "shorts-settings.json";
const SCRIPT: &str = "shorts_pipeline.py";
static RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShortsSettings {
    /// The `resolve` folder that holds shorts_pipeline.py.
    #[serde(default)]
    pub script_dir: Option<String>,
    /// Where finished shorts go; a dated sub-folder per run is made inside.
    #[serde(default)]
    pub out_dir: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShortsCheck {
    pub script_found: bool,
    /// The script folder in use (the chosen one, or the copy inside the app).
    pub script_dir: Option<String>,
    /// Where DaVinci Resolve was found, if it's in the usual place.
    pub resolve: Option<String>,
    pub style: Option<String>,
    pub python: Option<String>,
    pub problem: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOptions {
    pub clips: Vec<String>,
    #[serde(default)]
    pub no_captions: bool,
    #[serde(default)]
    pub no_reframe: bool,
    #[serde(default)]
    pub no_render: bool,
    #[serde(default)]
    pub language: Option<String>,
    /// follow | wide | auto (wide = whole shot over a blurred copy, for 2+ people)
    #[serde(default)]
    pub layout: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShortClip {
    pub source: String,
    pub name: Option<String>,
    pub status: String,
    pub output: Option<String>,
    pub srt: Option<String>,
    pub error: Option<String>,
    #[serde(default)]
    pub reframe: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShortsReport {
    pub out_dir: String,
    pub exit_code: Option<i32>,
    pub clips: Vec<ShortClip>,
}

fn load(state: &AppState) -> ShortsSettings {
    std::fs::read(state.store.app_file(SETTINGS))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The group's caption style: styles/<group name>.json, else styles/default.json.
pub fn style_for(script_dir: &Path, group_name: &str) -> Option<PathBuf> {
    let styles = script_dir.join("styles");
    [format!("{}.json", groups::slug(group_name)), "default.json".into()]
        .into_iter()
        .map(|f| styles.join(f))
        .find(|p| p.is_file())
}

/// `py -3` on Windows, `python3` elsewhere.
fn python() -> (String, Vec<String>) {
    if cfg!(windows) {
        ("py".into(), vec!["-3".into()])
    } else {
        ("python3".into(), vec![])
    }
}

fn python_version() -> Option<String> {
    let (exe, pre) = python();
    let out = std::process::Command::new(exe).args(pre).arg("--version").output().ok()?;
    let v = String::from_utf8_lossy(if out.stdout.is_empty() { &out.stderr } else { &out.stdout }).trim().to_string();
    out.status.success().then_some(v)
}

pub fn parse_report(v: &Value) -> Vec<ShortClip> {
    v.get("clips")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|c| serde_json::from_value(c.clone()).ok()).collect())
        .unwrap_or_default()
}

#[tauri::command(async)]
pub fn shorts_settings(state: State<AppState>) -> ShortsSettings {
    load(&state)
}

#[tauri::command(async)]
pub fn save_shorts_settings(state: State<AppState>, settings: ShortsSettings) -> Result<ShortsSettings, String> {
    let clean = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let s = ShortsSettings { script_dir: clean(settings.script_dir), out_dir: clean(settings.out_dir) };
    let path = state.store.app_file(SETTINGS);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(&s).unwrap()).map_err(|e| e.to_string())?;
    Ok(s)
}

/// The chosen script folder, else the copy of `resolve/` bundled with the app.
fn script_dir(app: &AppHandle, settings: &ShortsSettings) -> Option<PathBuf> {
    if let Some(d) = settings.script_dir.as_ref() {
        return Some(PathBuf::from(d));
    }
    let bundled = app.path().resource_dir().ok()?.join("resolve");
    bundled.join(SCRIPT).is_file().then_some(bundled)
}

/// Usual install places for DaVinci Resolve on Windows and macOS.
pub fn resolve_candidates() -> Vec<PathBuf> {
    if cfg!(windows) {
        vec![PathBuf::from(r"C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe")]
    } else if cfg!(target_os = "macos") {
        vec![PathBuf::from("/Applications/DaVinci Resolve/DaVinci Resolve.app")]
    } else {
        vec![PathBuf::from("/opt/resolve/bin/resolve")]
    }
}

fn find_resolve() -> Option<String> {
    resolve_candidates().into_iter().find(|p| p.exists()).map(|p| p.display().to_string())
}

#[tauri::command]
pub async fn check_shorts(app: AppHandle, state: State<'_, AppState>, group_id: String) -> Result<ShortsCheck, String> {
    let group = state.store.get(&group_id)?;
    // Starting Python can take a second on Windows: keep it off the UI thread.
    let (python, resolve) = tokio::task::spawn_blocking(|| (python_version(), find_resolve()))
        .await
        .map_err(|e| e.to_string())?;
    let Some(dir) = script_dir(&app, &load(&state)) else {
        return Ok(ShortsCheck {
            script_found: false,
            script_dir: None,
            resolve,
            style: None,
            python,
            problem: Some("Choose the shorts script folder first.".into()),
        });
    };
    let script_found = dir.join(SCRIPT).is_file();
    let style = style_for(&dir, &group.name).map(|p| p.display().to_string());
    let problem = if !script_found {
        Some(format!("{SCRIPT} isn't in that folder. Pick the \"resolve\" folder from the Auto Scheduler code."))
    } else if python.is_none() {
        Some(if cfg!(windows) { "Python 3 isn't installed (the \"py\" launcher wasn't found)." } else { "python3 wasn't found." }.into())
    } else {
        None
    };
    Ok(ShortsCheck { script_found, script_dir: Some(dir.display().to_string()), resolve, style, python, problem })
}

#[tauri::command]
pub async fn run_shorts(app: AppHandle, state: State<'_, AppState>, group_id: String, options: RunOptions) -> Result<ShortsReport, String> {
    let group = state.store.get(&group_id)?;
    if options.clips.is_empty() {
        return Err("Pick at least one clip.".into());
    }
    if let Some(bad) = options.clips.iter().find(|c| !Path::new(c).is_file()) {
        return Err(format!("Can't find {bad}"));
    }
    let settings = load(&state);
    let dir = script_dir(&app, &settings).ok_or("Choose the shorts script folder first.")?;
    let script = dir.join(SCRIPT);
    if !script.is_file() {
        return Err(format!("{SCRIPT} isn't in {}", dir.display()));
    }
    let base = settings
        .out_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| state.store.group_dir(&group.id).join("shorts"));
    let out = base.join(groups::slug(&group.name)).join(chrono::Local::now().format("%Y-%m-%d %H%M").to_string());
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;

    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Shorts are already being made. Wait for that run to finish.".into());
    }
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            RUNNING.store(false, Ordering::SeqCst);
        }
    }
    let _done = Done;

    let (exe, mut args) = python();
    args.push(script.display().to_string());
    args.push("--out".into());
    args.push(out.display().to_string());
    if let Some(style) = style_for(&dir, &group.name) {
        args.push("--style".into());
        args.push(style.display().to_string());
    }
    if let Some(lang) = options.language.filter(|l| l.chars().all(|c| c.is_ascii_alphabetic()) && !l.is_empty()) {
        args.push("--language".into());
        args.push(lang);
    }
    if let Some(layout) = options.layout.filter(|l| ["follow", "wide", "auto"].contains(&l.as_str())) {
        args.push("--layout".into());
        args.push(layout);
    }
    for (on, flag) in [(options.no_captions, "--no-captions"), (options.no_reframe, "--no-reframe"), (options.no_render, "--no-render")] {
        if on {
            args.push(flag.into());
        }
    }
    args.push("--".into());
    args.extend(options.clips.iter().cloned());

    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(&args).current_dir(&dir).env("PYTHONUNBUFFERED", "1").env("PYTHONDONTWRITEBYTECODE", "1").stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start Python: {e}"))?;
    let emit = |app: AppHandle, r: Box<dyn tokio::io::AsyncRead + Unpin + Send>| {
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(r).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let _ = app.emit("shorts-log", l);
            }
        })
    };
    let a = emit(app.clone(), Box::new(child.stdout.take().unwrap()));
    let b = emit(app.clone(), Box::new(child.stderr.take().unwrap()));
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = a.await;
    let _ = b.await;

    let report: Value = std::fs::read(out.join("report.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    Ok(ShortsReport { out_dir: out.display().to_string(), exit_code: status.code(), clips: parse_report(&report) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_and_style() {
        let v: Value = serde_json::json!({"clips": [
            {"source": "C:/a.mp4", "name": "a", "status": "rendered", "output": "C:/out/a - 9x16.mp4", "srt": "C:/out/a.srt", "reframe": "smart reframe"},
            {"source": "C:/b.mp4", "status": "failed", "error": "Resolve could not import this file."}
        ]});
        let clips = parse_report(&v);
        assert_eq!(clips.len(), 2);
        assert_eq!(clips[0].output.as_deref(), Some("C:/out/a - 9x16.mp4"));
        assert_eq!(clips[1].error.as_deref(), Some("Resolve could not import this file."));

        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("styles")).unwrap();
        assert_eq!(style_for(dir.path(), "Tiahana"), None);
        std::fs::write(dir.path().join("styles/default.json"), "{}").unwrap();
        assert!(style_for(dir.path(), "Tiahana").unwrap().ends_with("default.json"));
        std::fs::write(dir.path().join("styles/tiahana.json"), "{}").unwrap();
        assert!(style_for(dir.path(), "Tiahana").unwrap().ends_with("tiahana.json"));
    }
}
