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
    /// Pillow draws the overlay caption styles; without it they fall back to plain Text+.
    #[serde(default)]
    pub pillow: bool,
    pub problem: Option<String>,
}

/// One caption look the user can pick in Make shorts.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaptionStyle {
    /// "group" (the group's own style), "default" (house style) or "presets/<name>".
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub kind: String,
    /// Preview image (data URL) for styles saved on this computer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// Just the words, transparent and cropped close (data URL), for the plain view.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_plain: Option<String>,
}

/// A saved preview image as a data URL.
fn data_url(path: &Path) -> Option<String> {
    let mime = if path.extension().is_some_and(|x| x == "png") { "image/png" } else { "image/jpeg" };
    std::fs::read(path)
        .ok()
        .map(|b| format!("data:{mime};base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b)))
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
    /// A CaptionStyle id; left out = the group's own style, else the house style.
    #[serde(default)]
    pub caption_style: Option<String>,
    /// Hide swear words in captions (f*ck). Keeps each word's timing.
    #[serde(default)]
    pub censor: bool,
    /// The user's own word list, one per line; left out = the script's built-in list.
    #[serde(default)]
    pub censor_words: Option<Vec<String>>,
}

/// The word list for a run, tidied: notes kept out, odd characters and very long lists refused.
fn censor_list(words: &[String]) -> String {
    words
        .iter()
        .map(|w| w.trim())
        .filter(|w| !w.is_empty() && !w.starts_with('#') && w.chars().count() <= 60)
        .filter(|w| w.chars().all(|c| c.is_alphanumeric() || "*'’-".contains(c)))
        .take(2000)
        .collect::<Vec<_>>()
        .join("\n")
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

/// The group's own style file, if it has one (styles/<group name>.json).
fn group_style(script_dir: &Path, group_name: &str) -> Option<PathBuf> {
    let p = script_dir.join("styles").join(format!("{}.json", groups::slug(group_name)));
    p.is_file().then_some(p)
}

/// The style file for a picked id. Ids are checked so a run can only point
/// inside the styles folder.
pub fn style_by_id(script_dir: &Path, custom_dir: &Path, group_name: &str, id: Option<&str>) -> Option<PathBuf> {
    let styles = script_dir.join("styles");
    let safe = |n: &&str| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    let picked = match id {
        None | Some("") | Some("group") => None,
        Some("default") => Some(styles.join("default.json")),
        Some(other) => {
            if let Some(n) = other.strip_prefix("presets/").filter(safe) {
                Some(styles.join("presets").join(format!("{n}.json")))
            } else {
                other.strip_prefix("custom/").filter(safe).map(|n| custom_dir.join(format!("{n}.json")))
            }
        }
    };
    picked.filter(|p| p.is_file()).or_else(|| style_for(script_dir, group_name))
}

fn read_style(path: &Path) -> Option<(String, Option<String>)> {
    let v: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let name = v.get("name").and_then(Value::as_str)?.to_string();
    let description = v.get("description").and_then(Value::as_str).map(str::to_string);
    Some((name, description))
}

/// The group's own style (if any), the house style, then the built-in presets.
pub fn caption_styles_in(script_dir: &Path, custom_dir: &Path, group_name: &str) -> Vec<CaptionStyle> {
    let mut out = Vec::new();
    // Styles saved from the style editor on this computer come first.
    let mut custom: Vec<PathBuf> = std::fs::read_dir(custom_dir)
        .map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "json")).collect())
        .unwrap_or_default();
    custom.sort();
    for p in custom {
        let Some(stem) = p.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        if let Some((name, description)) = read_style(&p) {
            let preview = data_url(&p.with_extension("jpg"));
            let preview_plain = data_url(&p.with_extension("png"));
            out.push(CaptionStyle { id: format!("custom/{stem}"), name, description, kind: "custom".into(), preview, preview_plain });
        }
    }
    if let Some(p) = group_style(script_dir, group_name) {
        if let Some((name, description)) = read_style(&p) {
            out.push(CaptionStyle {
                id: "group".into(),
                name,
                description: description.or_else(|| Some(format!("{group_name}'s own style, taken from past shorts."))),
                kind: "group".into(),
                preview: None,
                preview_plain: None,
            });
        }
    }
    let house = script_dir.join("styles").join("default.json");
    if let Some((name, description)) = read_style(&house) {
        out.push(CaptionStyle { id: "default".into(), name, description, kind: "house".into(), preview: None, preview_plain: None });
    }
    let mut presets: Vec<PathBuf> = std::fs::read_dir(script_dir.join("styles").join("presets"))
        .map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "json")).collect())
        .unwrap_or_default();
    presets.sort();
    for p in presets {
        let Some(stem) = p.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        if let Some((name, description)) = read_style(&p) {
            out.push(CaptionStyle { id: format!("presets/{stem}"), name, description, kind: "preset".into(), preview: None, preview_plain: None });
        }
    }
    out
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

fn pillow_installed() -> bool {
    let (exe, pre) = python();
    std::process::Command::new(exe)
        .args(pre)
        .args(["-c", "import PIL"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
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
    let (python, resolve, pillow) = tokio::task::spawn_blocking(|| {
        let py = python_version();
        let pillow = py.is_some() && pillow_installed();
        (py, find_resolve(), pillow)
    })
        .await
        .map_err(|e| e.to_string())?;
    let Some(dir) = script_dir(&app, &load(&state)) else {
        return Ok(ShortsCheck {
            script_found: false,
            script_dir: None,
            resolve,
            style: None,
            python,
            pillow,
            problem: Some("Choose the shorts script folder first.".into()),
        });
    };
    let script_found = dir.join(SCRIPT).is_file();
    let style = style_for(&dir, &group.name).map(|p| p.display().to_string());
    let problem = if !script_found {
        Some(format!("{SCRIPT} isn't in that folder. Pick the \"resolve\" folder from the Daily Dose code."))
    } else if python.is_none() {
        Some(if cfg!(windows) { "Python 3 isn't installed (the \"py\" launcher wasn't found)." } else { "python3 wasn't found." }.into())
    } else {
        None
    };
    Ok(ShortsCheck { script_found, script_dir: Some(dir.display().to_string()), resolve, style, python, pillow, problem })
}

#[tauri::command(async)]
pub fn caption_styles(app: AppHandle, state: State<AppState>, group_id: String) -> Result<Vec<CaptionStyle>, String> {
    let group = state.store.get(&group_id)?;
    let dir = script_dir(&app, &load(&state)).ok_or("Choose the shorts script folder first.")?;
    Ok(caption_styles_in(&dir, &custom_dir(&state), &group.name))
}

/// Styles saved from the style editor live here, outside the app, so updates keep them.
fn custom_dir(state: &AppState) -> PathBuf {
    state.store.app_file("caption-styles")
}

/// A style's JSON, to start the editor from.
#[tauri::command(async)]
pub fn caption_style_json(app: AppHandle, state: State<AppState>, group_id: String, id: String) -> Result<Value, String> {
    let group = state.store.get(&group_id)?;
    let dir = script_dir(&app, &load(&state)).ok_or("Choose the shorts script folder first.")?;
    let path = style_by_id(&dir, &custom_dir(&state), &group.name, Some(&id)).ok_or("That style isn't there any more.")?;
    serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Runs one of the shorts script's helpers with Python and returns its stdout.
async fn run_helper(app: &AppHandle, state: &AppState, args: Vec<String>) -> Result<String, String> {
    let dir = script_dir(app, &load(state)).ok_or("Choose the shorts script folder first.")?;
    let (exe, pre) = python();
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(pre).args(&args).current_dir(&dir).env("PYTHONDONTWRITEBYTECODE", "1");
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().await.map_err(|e| format!("Couldn't start Python: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        if err.contains("No module named 'PIL'") {
            return Err("Previews need Pillow. Use Install it on the Make shorts screen.".into());
        }
        return Err(err.lines().last().unwrap_or("The preview failed.").to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Font families (fonts that come with the app and those installed on this
/// computer) with the weights each one has, for the style editor.
#[tauri::command]
pub async fn caption_fonts(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let out = run_helper(&app, &state, vec!["font_index.py".into()]).await?;
    serde_json::from_str(&out).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StylePreview {
    /// data:image/jpeg URL (over a frame) or data:image/png URL (plain)
    pub image: String,
    pub missing_font: Option<String>,
}

async fn draw_preview(app: &AppHandle, state: &AppState, style: &Value, out: &Path, plain: bool) -> Result<Option<String>, String> {
    let tmp = std::env::temp_dir().join(format!("auto-scheduler-style-{}.json", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec(style).unwrap()).map_err(|e| e.to_string())?;
    let mut args = vec!["caption_preview.py".into(), tmp.display().to_string(), out.display().to_string()];
    if plain {
        args.push("--plain".into());
    }
    let res = run_helper(app, state, args).await;
    let _ = std::fs::remove_file(&tmp);
    let info: Value = serde_json::from_str(res?.trim()).unwrap_or(Value::Null);
    Ok(info.get("missing_font").and_then(Value::as_str).map(str::to_string))
}

/// Draws the style for the picker and the editor's live preview: over the
/// sample frame, or with `plain` just the words (transparent, cropped close).
#[tauri::command]
pub async fn preview_caption_style(app: AppHandle, state: State<'_, AppState>, style: Value, plain: Option<bool>) -> Result<StylePreview, String> {
    let plain = plain.unwrap_or(false);
    let ext = if plain { "png" } else { "jpg" };
    let out = std::env::temp_dir().join(format!("auto-scheduler-preview-{}.{ext}", uuid::Uuid::new_v4()));
    let missing_font = draw_preview(&app, &state, &style, &out, plain).await?;
    let image = data_url(&out).ok_or("The preview wasn't drawn.")?;
    let _ = std::fs::remove_file(&out);
    Ok(StylePreview { image, missing_font })
}

/// Saves an edited style under a name of the user's choosing (replacing one of
/// the same name), with its preview, and returns it for the picker.
#[tauri::command]
pub async fn save_caption_style(app: AppHandle, state: State<'_, AppState>, name: String, mut style: Value) -> Result<CaptionStyle, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Give the style a name.".into());
    }
    let slug = groups::slug(&name);
    if slug.is_empty() {
        return Err("Use some letters or numbers in the name.".into());
    }
    let obj = style.as_object_mut().ok_or("That style isn't valid.")?;
    obj.insert("name".into(), Value::String(name.clone()));
    obj.insert("mode".into(), Value::String("overlay".into()));
    obj.remove("group");
    let dir = custom_dir(&state);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{slug}.json"));
    std::fs::write(&path, serde_json::to_vec_pretty(&style).unwrap()).map_err(|e| e.to_string())?;
    let _ = draw_preview(&app, &state, &style, &path.with_extension("jpg"), false).await;
    let _ = draw_preview(&app, &state, &style, &path.with_extension("png"), true).await;
    let preview = data_url(&path.with_extension("jpg"));
    let preview_plain = data_url(&path.with_extension("png"));
    let description = style.get("description").and_then(Value::as_str).map(str::to_string);
    Ok(CaptionStyle { id: format!("custom/{slug}"), name, description, kind: "custom".into(), preview, preview_plain })
}

#[tauri::command(async)]
pub fn delete_caption_style(state: State<AppState>, id: String) -> Result<(), String> {
    let slug = id.strip_prefix("custom/").filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    let slug = slug.ok_or("Only your own styles can be deleted.")?;
    let dir = custom_dir(&state);
    let _ = std::fs::remove_file(dir.join(format!("{slug}.jpg")));
    let _ = std::fs::remove_file(dir.join(format!("{slug}.png")));
    std::fs::remove_file(dir.join(format!("{slug}.json"))).map_err(|e| e.to_string())
}

/// Installs Pillow for this user (`py -3 -m pip install --user pillow`), so the
/// overlay caption styles can be drawn. Returns pip's last lines on failure.
#[tauri::command]
pub async fn install_pillow() -> Result<(), String> {
    tokio::task::spawn_blocking(|| {
        let (exe, pre) = python();
        let mut cmd = std::process::Command::new(exe);
        cmd.args(pre).args(["-m", "pip", "install", "--user", "--upgrade", "pillow"]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().map_err(|e| format!("Couldn't start Python: {e}"))?;
        if out.status.success() && pillow_installed() {
            Ok(())
        } else {
            let text = String::from_utf8_lossy(&out.stderr);
            let tail: Vec<&str> = text.lines().rev().take(3).collect();
            Err(format!("Pillow didn't install. {}", tail.into_iter().rev().collect::<Vec<_>>().join(" ")))
        }
    })
    .await
    .map_err(|e| e.to_string())?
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
    if let Some(style) = style_by_id(&dir, &custom_dir(&state), &group.name, options.caption_style.as_deref()) {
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
    // Older copies of the script (a folder picked in Settings) don't know --censor.
    if options.censor && !options.no_captions && dir.join("censor.py").is_file() {
        args.push("--censor".into());
        match &options.censor_words {
            Some(words) => {
                let path = out.join("censor-words.txt");
                std::fs::write(&path, censor_list(words)).map_err(|e| e.to_string())?;
                args.push(path.display().to_string());
            }
            None => args.push("default".into()),
        }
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
    fn censor_list_is_tidied() {
        let words: Vec<String> = ["# note", " fuck* ", "", "*shit*", "rm -rf /", "d'oh"].iter().map(|s| s.to_string()).collect();
        assert_eq!(censor_list(&words), "fuck*\n*shit*\nd'oh");
    }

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

    #[test]
    fn picking_caption_styles() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        std::fs::create_dir_all(d.join("styles/presets")).unwrap();
        std::fs::write(d.join("styles/default.json"), r#"{"name":"House","description":"Ours"}"#).unwrap();
        std::fs::write(d.join("styles/presets/karaoke.json"), r#"{"name":"Karaoke"}"#).unwrap();
        std::fs::write(d.join("styles/presets/broken.json"), "not json").unwrap();

        let none = d.join("none");
        let list = caption_styles_in(d, &none, "Abel");
        let ids: Vec<&str> = list.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["default", "presets/karaoke"]);

        std::fs::write(d.join("styles/abel.json"), r#"{"name":"Abel"}"#).unwrap();
        let list = caption_styles_in(d, &none, "Abel");
        assert_eq!(list[0].id, "group");
        assert_eq!(list[0].kind, "group");

        assert!(style_by_id(d, &none, "Abel", Some("presets/karaoke")).unwrap().ends_with("karaoke.json"));
        assert!(style_by_id(d, &none, "Abel", Some("default")).unwrap().ends_with("default.json"));
        assert!(style_by_id(d, &none, "Abel", None).unwrap().ends_with("abel.json"));
        // Unknown or unsafe ids fall back to the group's style.
        assert!(style_by_id(d, &none, "Abel", Some("presets/../../secret")).unwrap().ends_with("abel.json"));
        assert!(style_by_id(d, &none, "Abel", Some("presets/missing")).unwrap().ends_with("abel.json"));

        // Styles saved on this computer are listed first and can be picked.
        let custom = d.join("custom");
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::write(custom.join("my-look.json"), r#"{"name":"My look"}"#).unwrap();
        let list = caption_styles_in(d, &custom, "Abel");
        assert_eq!(list[0].id, "custom/my-look");
        assert_eq!(list[0].kind, "custom");
        assert!(style_by_id(d, &custom, "Abel", Some("custom/my-look")).unwrap().ends_with("my-look.json"));
        assert!(style_by_id(d, &custom, "Abel", Some("custom/../x")).unwrap().ends_with("abel.json"));
    }
}
