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
/// group id -> the calendar-link key last published, so a reset link's old key is removed.
const FEEDS: &str = "phone-site-feeds.json";
/// Where the phone site (and the calendar links) live.
pub const SITE_URL: &str = "https://view.weirdose.com";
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

async fn delete(http: &reqwest::Client, url: &str, token: &str) -> Result<(), String> {
    let res = http.delete(url).bearer_auth(token).send().await.map_err(|e| format!("Cloudflare: {}", e.without_url()))?;
    if res.status().is_success() || res.status() == reqwest::StatusCode::NOT_FOUND {
        Ok(())
    } else {
        Err(format!("Cloudflare said {} when removing an old calendar link", res.status()))
    }
}

async fn put(http: &reqwest::Client, url: &str, token: &str, body: String) -> Result<(), String> {
    let res = http
        .put(url)
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Cloudflare: {}", e.without_url()))?;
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

/// The phone site's storage, for things other than the snapshots (push.rs).
pub struct Kv {
    http: reqwest::Client,
    /// Ends in the namespace id.
    base: String,
    token: String,
}

impl Kv {
    /// None on computers that don't publish the phone site.
    pub fn from_settings(state: &AppState) -> Result<Option<Self>, String> {
        let s: PhoneSiteSettings = read(state, SETTINGS);
        let (Some(acct), Some(ns), Some(token)) = (s.account_id, s.namespace_id, token()) else { return Ok(None) };
        if !valid_id(&acct) || !valid_id(&ns) {
            return Err("The Cloudflare account or KV namespace id doesn't look right.".into());
        }
        Ok(Some(Self { http: reqwest::Client::new(), base: format!("{API}/accounts/{acct}/storage/kv/namespaces/{ns}"), token }))
    }

    fn value_url(&self, key: &str) -> String {
        format!("{}/values/{}", self.base, urlencode(key))
    }

    /// None when there's nothing saved under that name. Any other problem is an error.
    pub async fn get(&self, key: &str) -> Result<Option<String>, String> {
        let res = self.http.get(self.value_url(key)).bearer_auth(&self.token).send().await.map_err(|e| format!("Cloudflare: {}", e.without_url()))?;
        match res.status() {
            s if s.is_success() => res.text().await.map(Some).map_err(|e| e.without_url().to_string()),
            reqwest::StatusCode::NOT_FOUND => Ok(None),
            s => Err(format!("Cloudflare said {s} when reading the phone site's storage")),
        }
    }

    pub async fn put(&self, key: &str, body: String) -> Result<(), String> {
        put(&self.http, &self.value_url(key), &self.token, body).await
    }

    pub async fn delete(&self, key: &str) -> Result<(), String> {
        delete(&self.http, &self.value_url(key), &self.token).await
    }

    /// Names that start with `prefix` (up to 1,000, far more phones than a team has).
    pub async fn list(&self, prefix: &str) -> Result<Vec<String>, String> {
        let url = format!("{}/keys", self.base);
        let res = self.http.get(url).query(&[("prefix", prefix)]).bearer_auth(&self.token).send().await.map_err(|e| format!("Cloudflare: {}", e.without_url()))?;
        if !res.status().is_success() {
            return Err(format!("Cloudflare said {} when listing the phone site's storage", res.status()));
        }
        let v: serde_json::Value = res.json().await.map_err(|e| e.without_url().to_string())?;
        Ok(v["result"].as_array().into_iter().flatten().filter_map(|k| k["name"].as_str().map(String::from)).collect())
    }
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
        let mut feeds: std::collections::BTreeMap<String, String> = read(state, FEEDS);
        for snap in &snaps {
            let json = serde_json::to_string(snap).map_err(|e| e.to_string())?;
            put(&http, &format!("{base}/{}", urlencode(&snapshot_key(&snap.group.id))), &tok, json).await?;
            // The group's "Add to my calendar" feed, once someone has made its link.
            let team = crate::team::read(&state.store, &snap.group.id);
            let key = team.feed_token.as_deref().and_then(crate::feed::feed_key);
            if let Some(old) = feeds.get(&snap.group.id).filter(|old| Some(*old) != key.as_ref()) {
                delete(&http, &format!("{base}/{}", urlencode(old)), &tok).await?;
                feeds.remove(&snap.group.id);
            }
            if let Some(key) = key {
                put(&http, &format!("{base}/{}", urlencode(&key)), &tok, crate::feed::build(snap, &team, Utc::now())).await?;
                feeds.insert(snap.group.id.clone(), key);
            }
        }
        write(state, FEEDS, &feeds)?;
        // Research Technologies: one shared copy, read from the team calendar server.
        if let Some(json) = crate::research::for_phone_site(&state.store).await {
            put(&http, &format!("{base}/research.json"), &tok, json).await?;
        }
        // Who may open each group on the phone site. Written before groups.json so a
        // new group is never listed before its viewers are known.
        let viewers: Vec<(String, Vec<String>)> =
            snaps.iter().map(|s| (s.group.id.clone(), crate::team::viewer_emails(&crate::team::read(&state.store, &s.group.id)))).collect();
        put(&http, &format!("{base}/access.json"), &tok, access_json(&viewers)?).await?;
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

/// access.json: site group id -> the emails allowed to open it (the phone
/// site's worker checks the signed-in email against this). A group with no
/// emails yet is left out: the worker then only shows it while it is the only
/// group, so adding a second group can never open one group to another's people.
pub fn access_json(viewers: &[(String, Vec<String>)]) -> Result<String, String> {
    let map: std::collections::BTreeMap<String, &Vec<String>> =
        viewers.iter().filter(|(_, emails)| !emails.is_empty()).map(|(id, emails)| (site_id(id), emails)).collect();
    serde_json::to_string(&map).map_err(|e| e.to_string())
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

    #[tokio::test]
    async fn storage_tells_missing_from_broken() {
        let mut server = mockito::Server::new_async().await;
        server.mock("GET", "/values/push%2Fa").with_body("hi").create_async().await;
        server.mock("GET", "/values/push%2Fnone").with_status(404).create_async().await;
        server.mock("GET", "/values/push%2Fdown").with_status(500).create_async().await;
        server
            .mock("GET", "/keys")
            .match_query(mockito::Matcher::UrlEncoded("prefix".into(), "push/sub/".into()))
            .with_body(r#"{"result":[{"name":"push/sub/1"},{"name":"push/sub/2","metadata":{}}]}"#)
            .create_async()
            .await;
        let kv = Kv { http: reqwest::Client::new(), base: server.url(), token: "t".into() };
        assert_eq!(kv.get("push/a").await.unwrap().as_deref(), Some("hi"));
        assert_eq!(kv.get("push/none").await.unwrap(), None);
        assert!(kv.get("push/down").await.is_err(), "so nothing is sent twice because the log couldn't be read");
        assert_eq!(kv.list("push/sub/").await.unwrap(), ["push/sub/1", "push/sub/2"]);
    }

    #[test]
    fn ids_and_keys() {
        assert!(valid_id("0123456789abcdef0123456789ABCDEF"));
        assert!(!valid_id("0123456789abcdef0123456789abcde/"));
        assert!(!valid_id("short"));
        assert_eq!(snapshot_key("ab-12/../x"), "g/ab-12x/snapshot.json");
        assert_eq!(urlencode("g/ab-1/snapshot.json"), "g%2Fab-1%2Fsnapshot.json");
    }

    #[test]
    fn access_list_per_group() {
        let json = access_json(&[
            ("g-1".into(), vec!["a@x.com".into()]),
            ("g/2".into(), vec!["b@y.com".into(), "c@y.com".into()]),
            ("g-3".into(), vec![]),
        ])
        .unwrap();
        assert_eq!(json, r#"{"g-1":["a@x.com"],"g2":["b@y.com","c@y.com"]}"#);
    }
}
