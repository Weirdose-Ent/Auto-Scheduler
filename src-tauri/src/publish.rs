//! P7 `view-export`: publish the phone site's read-only snapshots to Cloudflare
//! after every sync, so view.weirdose.com stays current with no manual export.
//!
//! The snapshots go into a Workers KV namespace that the Pages site reads
//! through two tiny Pages Functions (mobile/functions). The site's code only
//! needs deploying when it changes; the data updates on its own.
//! The API token only needs "Workers KV Storage: Edit" on the account.

use crate::commands::{collect_snapshots, AppState};
use crate::snapshot::{self, site_id};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

const SETTINGS: &str = "phone-site.json";
const STATUS: &str = "phone-site-status.json";
const KEYCHAIN_SERVICE: &str = "com.weirdose.autoscheduler";
const API: &str = "https://api.cloudflare.com/client/v4";
/// How often the app republishes while it is open (also after each analytics refresh).
pub const PUBLISH_EVERY_MINUTES: u64 = 30;

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PhoneSiteSettings {
    pub account_id: Option<String>,
    pub namespace_id: Option<String>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PublishStatus {
    pub last_published: Option<String>,
    pub groups: usize,
    pub offline: Vec<String>,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneSiteInfo {
    #[serde(flatten)]
    pub settings: PhoneSiteSettings,
    pub has_token: bool,
    pub status: PublishStatus,
}

fn token_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, "cloudflare:phone-site").map_err(|e| e.to_string())
}

fn token() -> Option<String> {
    token_entry().ok()?.get_password().ok()
}

fn read<T: for<'de> Deserialize<'de> + Default>(state: &AppState, name: &str) -> T {
    std::fs::read(state.store.app_file(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write<T: Serialize>(state: &AppState, name: &str, value: &T) -> Result<(), String> {
    let path = state.store.app_file(name);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(value).unwrap()).map_err(|e| e.to_string())
}

/// Cloudflare ids are 32 hex characters; refuse anything else before it goes in a URL.
pub fn valid_id(s: &str) -> bool {
    s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// The KV key a snapshot is stored under: the same path the site requests.
pub fn snapshot_key(group_id: &str) -> String {
    format!("g/{}/snapshot.json", site_id(group_id))
}

async fn put(http: &reqwest::Client, url: &str, token: &str, body: String) -> Result<(), String> {
    let res = http
        .put(url)
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Cloudflare: {e}"))?;
    if res.status().is_success() {
        return Ok(());
    }
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.pointer("/errors/0/message").and_then(|m| m.as_str()).map(String::from))
        .unwrap_or(text);
    Err(format!("Cloudflare said {status}: {msg}"))
}

/// Builds every group's snapshot and uploads them. Does nothing (Ok(None)) until set up.
pub async fn publish(state: &AppState) -> Result<Option<PublishStatus>, String> {
    let s: PhoneSiteSettings = read(state, SETTINGS);
    let (Some(acct), Some(ns), Some(tok)) = (s.account_id, s.namespace_id, token()) else { return Ok(None) };
    if !valid_id(&acct) || !valid_id(&ns) {
        return Err("The Cloudflare account or KV namespace id doesn't look right.".into());
    }
    let (snaps, offline) = collect_snapshots(state).await;
    let http = reqwest::Client::new();
    let base = format!("{API}/accounts/{acct}/storage/kv/namespaces/{ns}/values");
    let result = async {
        for snap in &snaps {
            let json = serde_json::to_string(snap).map_err(|e| e.to_string())?;
            put(&http, &format!("{base}/{}", urlencode(&snapshot_key(&snap.group.id))), &tok, json).await?;
        }
        let index: Vec<_> = snaps.iter().map(|s| s.group.clone()).collect();
        put(&http, &format!("{base}/groups.json"), &tok, snapshot::index_json(&index)?).await
    }
    .await;
    let status = match result {
        Ok(()) => PublishStatus { last_published: Some(Utc::now().to_rfc3339()), groups: snaps.len(), offline, error: None },
        Err(e) => PublishStatus { error: Some(e), ..read(state, STATUS) },
    };
    write(state, STATUS, &status)?;
    match &status.error {
        Some(e) => Err(e.clone()),
        None => Ok(Some(status)),
    }
}

/// KV keys go in the URL path, so slashes must be encoded.
fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[tauri::command(async)]
pub fn phone_site_settings(state: State<AppState>) -> PhoneSiteInfo {
    PhoneSiteInfo { settings: read(&state, SETTINGS), has_token: token().is_some(), status: read(&state, STATUS) }
}

#[tauri::command(async)]
pub fn save_phone_site_settings(
    state: State<AppState>,
    settings: PhoneSiteSettings,
    token: Option<String>,
) -> Result<PhoneSiteInfo, String> {
    let clean = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let s = PhoneSiteSettings { account_id: clean(settings.account_id), namespace_id: clean(settings.namespace_id) };
    for id in [&s.account_id, &s.namespace_id].into_iter().flatten() {
        if !valid_id(id) {
            return Err(format!("\"{id}\" isn't a Cloudflare id (32 letters and numbers)."));
        }
    }
    write(&state, SETTINGS, &s)?;
    if let Some(t) = clean(token) {
        token_entry()?.set_password(&t).map_err(|e| e.to_string())?;
    }
    Ok(phone_site_settings(state))
}

#[tauri::command]
pub async fn publish_phone_site(state: State<'_, AppState>) -> Result<PublishStatus, String> {
    publish(&state).await?.ok_or_else(|| "Fill in the Cloudflare details first.".to_string())
}

/// Republishes every PUBLISH_EVERY_MINUTES while the app runs.
pub fn start_background_publish(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(90)).await;
        loop {
            let state = app.state::<AppState>();
            let _ = publish(&state).await;
            tokio::time::sleep(std::time::Duration::from_secs(PUBLISH_EVERY_MINUTES * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_keys() {
        assert!(valid_id("0123456789abcdef0123456789ABCDEF"));
        assert!(!valid_id("0123456789abcdef0123456789abcde/"));
        assert!(!valid_id("short"));
        assert_eq!(snapshot_key("ab-12/../x"), "g/ab-12x/snapshot.json");
        assert_eq!(urlencode("g/ab-1/snapshot.json"), "g%2Fab-1%2Fsnapshot.json");
    }
}
