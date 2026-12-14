//! Stored YouTube and TikTok data, kept to what the platforms allow
//! (docs/platform-audits.md).
//!
//! - YouTube Developer Policies III.E.4: numbers from the YouTube Data API (per
//!   video views/likes, which Postiz reads with `videos.list`) may be stored for
//!   at most 30 days, then must be refreshed or deleted. Channel numbers from
//!   the YouTube Analytics API may be kept while the channel is still
//!   authorised (checked by the 30-day sign-in rule in `reauth.rs`).
//! - When a channel is removed from Postiz, its stored data is deleted at the
//!   next refresh, well inside YouTube's 7-day limit when the app is in use.
//!   One that stays "needs reconnecting" (access revoked at Google or TikTok)
//!   for 25 days is forgotten too, inside YouTube's 30-day limit.
//! - Anyone can delete a platform's stored data from Settings → Connected
//!   platforms. This never deletes anything on YouTube or TikTok.

use crate::commands::AppState;
use crate::groups::GroupStore;
use crate::postiz::{Integration, Post};
use chrono::{DateTime, Duration, Utc};
use rusqlite::params;
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::State;

/// Days a YouTube Data API number may be kept without a refresh.
pub const KEEP_DAYS: i64 = 30;
/// Platforms whose stored data this module manages.
pub const PLATFORMS: [&str; 2] = ["youtube", "tiktok"];
/// Every YouTube/TikTok account this group has stored data for: id -> platform.
/// Kept so data can still be found after the account is gone from Postiz.
const SEEN_ACCOUNTS: &str = "platform-accounts.json";
/// When each YouTube/TikTok account was first seen needing a reconnect: id -> time.
const NEEDS_RECONNECT: &str = "platform-reconnect.json";
/// Days an account may stay disconnected (access revoked at Google or TikTok, or
/// expired) before its saved data is deleted. YouTube allows 30 at most.
pub const REVOKED_DAYS: i64 = 25;

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub accounts: usize,
    pub post_numbers: usize,
    pub account_numbers: usize,
}

fn seen(store: &GroupStore, group_id: &str) -> BTreeMap<String, String> {
    store.read_cache(group_id, SEEN_ACCOUNTS).unwrap_or_default()
}

fn provider(p: &Post) -> &str {
    p.integration.provider_identifier.as_deref().unwrap_or("")
}

/// Deletes everything stored for these accounts: daily account numbers, per-post
/// numbers, the offline copies of their posts and analytics.
fn forget_accounts(store: &GroupStore, group_id: &str, ids: &[String]) -> Result<Removed, String> {
    let mut out = Removed { accounts: ids.len(), ..Default::default() };
    if ids.is_empty() {
        return Ok(out);
    }
    let db = crate::metrics::open(store, group_id)?;
    let mut known: Vec<Post> = store.read_cache(group_id, "published.json").unwrap_or_default();
    for id in ids {
        out.account_numbers += db.execute("DELETE FROM account_metrics WHERE account_id = ?1", params![id]).map_err(|e| e.to_string())?;
        out.account_numbers += db.execute("DELETE FROM account_window WHERE account_id = ?1", params![id]).map_err(|e| e.to_string())?;
        for p in known.iter().filter(|p| &p.integration.id == id) {
            out.post_numbers += db.execute("DELETE FROM post_metrics WHERE post_id = ?1", params![p.id]).map_err(|e| e.to_string())?;
        }
        // Offline copies of the account's analytics (analytics-<id>-<days>.json).
        let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if let Ok(dir) = std::fs::read_dir(store.group_dir(group_id)) {
            for f in dir.flatten() {
                let name = f.file_name().to_string_lossy().to_string();
                if name.starts_with(&format!("analytics-{safe}-")) && name.ends_with(".json") {
                    let _ = std::fs::remove_file(f.path());
                }
            }
        }
    }
    known.retain(|p| !ids.contains(&p.integration.id));
    store.write_cache(group_id, "published.json", &known)?;
    Ok(out)
}

/// Run after each analytics refresh with the accounts Postiz lists now.
/// Forgets YouTube/TikTok accounts that are no longer connected and deletes
/// YouTube per-video numbers older than 30 days.
pub fn tidy(store: &GroupStore, group_id: &str, current: &[Integration], now: DateTime<Utc>) -> Result<Removed, String> {
    let mut map = seen(store, group_id);
    for a in current.iter().filter(|a| PLATFORMS.contains(&a.identifier.as_str())) {
        map.insert(a.id.clone(), a.identifier.clone());
    }
    // Accounts Postiz says need reconnecting: access may have been revoked.
    let mut waiting: BTreeMap<String, DateTime<Utc>> = store.read_cache(group_id, NEEDS_RECONNECT).unwrap_or_default();
    waiting.retain(|id, _| current.iter().any(|a| &a.id == id && a.refresh_needed));
    for a in current.iter().filter(|a| a.refresh_needed && PLATFORMS.contains(&a.identifier.as_str())) {
        waiting.entry(a.id.clone()).or_insert(now);
    }
    let revoked: Vec<String> = waiting.iter().filter(|(_, since)| now - **since > Duration::days(REVOKED_DAYS)).map(|(id, _)| id.clone()).collect();
    store.write_cache(group_id, NEEDS_RECONNECT, &waiting)?;
    let mut gone: Vec<String> = map.keys().filter(|id| !current.iter().any(|a| &a.id == *id)).cloned().collect();
    for id in revoked {
        if !gone.contains(&id) {
            gone.push(id);
        }
    }
    let mut out = forget_accounts(store, group_id, &gone)?;
    for id in gone.iter().filter(|id| !current.iter().any(|a| &a.id == *id)) {
        map.remove(id);
    }
    store.write_cache(group_id, SEEN_ACCOUNTS, &map)?;

    let cutoff = (now - Duration::days(KEEP_DAYS)).to_rfc3339();
    let db = crate::metrics::open(store, group_id)?;
    let known: Vec<Post> = store.read_cache(group_id, "published.json").unwrap_or_default();
    for p in known.iter().filter(|p| provider(p) == "youtube") {
        out.post_numbers += db
            .execute("DELETE FROM post_metrics WHERE post_id = ?1 AND fetched_at < ?2", params![p.id, cutoff])
            .map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// Deletes everything this computer stored for one platform in one group.
pub fn delete_platform(store: &GroupStore, group_id: &str, platform: &str) -> Result<Removed, String> {
    if !PLATFORMS.contains(&platform) {
        return Err("Only YouTube or TikTok data can be deleted here".into());
    }
    let mut map = seen(store, group_id);
    let current: Vec<Integration> = store.read_cache(group_id, "accounts.json").unwrap_or_default();
    for a in current.iter().filter(|a| a.identifier == platform) {
        map.insert(a.id.clone(), a.identifier.clone());
    }
    let known: Vec<Post> = store.read_cache(group_id, "published.json").unwrap_or_default();
    for p in known.iter().filter(|p| provider(p) == platform) {
        map.insert(p.integration.id.clone(), platform.to_string());
    }
    let ids: Vec<String> = map.iter().filter(|(_, p)| p.as_str() == platform).map(|(id, _)| id.clone()).collect();
    let out = forget_accounts(store, group_id, &ids)?;
    map.retain(|_, p| p != platform);
    store.write_cache(group_id, SEEN_ACCOUNTS, &map)?;
    Ok(out)
}

#[tauri::command(async)]
pub fn delete_platform_data(state: State<AppState>, group_id: String, platform: String) -> Result<Removed, String> {
    state.store.get(&group_id)?;
    delete_platform(&state.store, &group_id, &platform)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metrics::{open, save_account, save_post};
    use serde_json::json;

    fn integ(id: &str, identifier: &str) -> Integration {
        Integration { id: id.into(), name: id.into(), identifier: identifier.into(), picture: None, disabled: false, profile: None, refresh_needed: false }
    }

    fn post(id: &str, account: &str, platform: &str) -> Post {
        serde_json::from_value(json!({
            "id": id, "content": "c", "publishDate": Utc::now().to_rfc3339(), "state": "PUBLISHED",
            "integration": { "id": account, "providerIdentifier": platform, "name": account }
        }))
        .unwrap()
    }

    fn series() -> serde_json::Value {
        json!([{ "label": "Views", "data": [{ "total": 5, "date": "2026-12-01" }] }])
    }

    /// Two daily views and one period total for likes.
    fn account_reply() -> serde_json::Value {
        json!([
            { "label": "Views", "data": [{ "total": 5, "date": "2026-12-01" }, { "total": 6, "date": "2026-12-02" }] },
            { "label": "Likes", "data": [{ "total": 9, "date": "2026-12-02" }] }
        ])
    }

    fn count(store: &GroupStore, table: &str) -> i64 {
        open(store, "g").unwrap().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    fn setup() -> (tempfile::TempDir, GroupStore) {
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let db = open(&store, "g").unwrap();
        for a in ["yt", "tt", "ig"] {
            save_account(&db, a, 30, &account_reply(), chrono::Utc::now()).unwrap();
        }
        store
            .write_cache("g", "published.json", &vec![post("p-yt", "yt", "youtube"), post("p-tt", "tt", "tiktok"), post("p-ig", "ig", "instagram")])
            .unwrap();
        (tmp, store)
    }

    #[test]
    fn youtube_video_numbers_older_than_30_days_are_deleted() {
        let (_t, store) = setup();
        let db = open(&store, "g").unwrap();
        let now = Utc::now();
        save_post(&db, "p-yt", &series(), now - Duration::days(31)).unwrap();
        save_post(&db, "p-tt", &series(), now - Duration::days(31)).unwrap();
        save_post(&db, "p-ig", &series(), now - Duration::days(31)).unwrap();
        let accounts = [integ("yt", "youtube"), integ("tt", "tiktok"), integ("ig", "instagram")];
        let r = tidy(&store, "g", &accounts, now).unwrap();
        assert_eq!(r.post_numbers, 1);
        assert_eq!(count(&store, "post_metrics"), 2);
        // a fresh number stays
        save_post(&db, "p-yt", &series(), now).unwrap();
        assert_eq!(tidy(&store, "g", &accounts, now).unwrap().post_numbers, 0);
    }

    #[test]
    fn removed_channel_is_forgotten() {
        let (_t, store) = setup();
        let now = Utc::now();
        tidy(&store, "g", &[integ("yt", "youtube"), integ("tt", "tiktok"), integ("ig", "instagram")], now).unwrap();
        std::fs::write(store.group_dir("g").join("analytics-yt-30.json"), "[]").unwrap();
        let r = tidy(&store, "g", &[integ("tt", "tiktok"), integ("ig", "instagram")], now).unwrap();
        assert_eq!(r.accounts, 1);
        assert_eq!(count(&store, "account_metrics"), 4);
        assert_eq!(count(&store, "account_window"), 2);
        assert!(!store.group_dir("g").join("analytics-yt-30.json").exists());
        let known: Vec<Post> = store.read_cache("g", "published.json").unwrap();
        assert!(known.iter().all(|p| p.integration.id != "yt"));
    }

    #[test]
    fn account_left_disconnected_is_forgotten_after_25_days() {
        let (_t, store) = setup();
        let now = Utc::now();
        let mut yt = integ("yt", "youtube");
        yt.refresh_needed = true;
        let accounts = [yt, integ("tt", "tiktok"), integ("ig", "instagram")];
        assert_eq!(tidy(&store, "g", &accounts, now - Duration::days(26)).unwrap().accounts, 0);
        assert_eq!(tidy(&store, "g", &accounts, now - Duration::days(10)).unwrap().accounts, 0);
        assert_eq!(tidy(&store, "g", &accounts, now).unwrap().accounts, 1);
        assert_eq!(count(&store, "account_metrics"), 4);
        // reconnecting clears the clock
        let fixed = [integ("yt", "youtube"), integ("tt", "tiktok"), integ("ig", "instagram")];
        tidy(&store, "g", &fixed, now).unwrap();
        let w: BTreeMap<String, DateTime<Utc>> = store.read_cache("g", NEEDS_RECONNECT).unwrap();
        assert!(w.is_empty());
    }

    #[test]
    fn delete_one_platform_leaves_the_others() {
        let (_t, store) = setup();
        store.write_cache("g", "accounts.json", &vec![integ("tt", "tiktok"), integ("ig", "instagram")]).unwrap();
        let r = delete_platform(&store, "g", "tiktok").unwrap();
        assert_eq!(r.accounts, 1);
        assert_eq!(count(&store, "account_metrics"), 4);
        assert!(delete_platform(&store, "g", "instagram").is_err());
    }
}
