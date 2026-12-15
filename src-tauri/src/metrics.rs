//! Analytics history (P2): daily account numbers and per-post numbers from
//! Postiz, saved in a small SQLite file inside each group's own folder, so
//! history builds up beyond what Postiz returns and works offline. One file per
//! group keeps groups' data apart (requirement 10).

use crate::commands::AppState;
use crate::groups::{self, Group, GroupStore};
use crate::postiz::{Integration, Post, PostizClient};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use tauri::{AppHandle, Manager, State};

/// How often the app refreshes analytics in the background while it is open.
pub const REFRESH_EVERY_HOURS: u64 = 6;

pub fn open(store: &GroupStore, group_id: &str) -> Result<Connection, String> {
    let dir = store.group_dir(group_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let db = Connection::open(dir.join("metrics.sqlite")).map_err(|e| e.to_string())?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS account_metrics (
             account_id TEXT NOT NULL, label TEXT NOT NULL, day TEXT NOT NULL, value REAL NOT NULL,
             PRIMARY KEY (account_id, label, day));
         CREATE TABLE IF NOT EXISTS post_metrics (
             post_id TEXT NOT NULL, label TEXT NOT NULL, value REAL NOT NULL, fetched_at TEXT NOT NULL,
             PRIMARY KEY (post_id, label));
         CREATE TABLE IF NOT EXISTS account_window (
             account_id TEXT NOT NULL, label TEXT NOT NULL, days INTEGER NOT NULL, value REAL NOT NULL, fetched_at TEXT NOT NULL,
             PRIMARY KEY (account_id, label, days));
         CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;
    Ok(db)
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// (label, day, value) points from a Postiz analytics reply.
pub fn points(reply: &Value) -> Vec<(String, String, f64)> {
    let mut out = vec![];
    for series in reply.as_array().into_iter().flatten() {
        let Some(label) = series.get("label").and_then(Value::as_str) else { continue };
        for p in series.get("data").and_then(Value::as_array).into_iter().flatten() {
            let day = p.get("date").and_then(Value::as_str).unwrap_or("").chars().take(10).collect::<String>();
            if let (false, Some(v)) = (day.is_empty(), p.get("total").and_then(num)) {
                out.push((label.to_string(), day, v));
            }
        }
    }
    out
}

/// One number per metric for a post: the highest value Postiz reported
/// (post counters only go up).
pub fn post_totals(reply: &Value) -> BTreeMap<String, f64> {
    let mut out: BTreeMap<String, f64> = BTreeMap::new();
    for (label, _, v) in points(reply) {
        let e = out.entry(label).or_insert(v);
        if v > *e {
            *e = v;
        }
    }
    out
}

/// Labels whose reply is one total for the whole period rather than a value per day.
/// Instagram's likes, views, comments, shares, saves and replies come back like this
/// (Meta's `total_value`), dated the day they were fetched.
pub fn window_labels(reply: &Value) -> BTreeSet<String> {
    reply
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s.get("data").and_then(Value::as_array).is_some_and(|d| d.len() == 1))
        .filter_map(|s| s.get("label").and_then(Value::as_str).map(String::from))
        .collect()
}

/// Saves an account's reply for a `days`-long period. Daily values go into the daily
/// history. Period totals are kept per period length instead: adding them up day by
/// day would count the same likes once for every day the app refreshed.
pub fn save_account(db: &Connection, account_id: &str, days: i64, reply: &Value, now: DateTime<Utc>) -> Result<usize, String> {
    let windows = window_labels(reply);
    let mut n = 0;
    for (label, day, v) in points(reply) {
        if windows.contains(&label) {
            // Earlier versions saved these as daily values: drop them.
            db.execute("DELETE FROM account_metrics WHERE account_id = ?1 AND label = ?2", params![account_id, label])
                .map_err(|e| e.to_string())?;
            n += db
                .execute(
                    "INSERT INTO account_window VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(account_id, label, days) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at",
                    params![account_id, label, days, v, now.to_rfc3339()],
                )
                .map_err(|e| e.to_string())?;
            continue;
        }
        n += db
            .execute(
                "INSERT INTO account_metrics VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(account_id, label, day) DO UPDATE SET value = excluded.value",
                params![account_id, label, day, v],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(n)
}

pub fn save_post(db: &Connection, post_id: &str, reply: &Value, now: DateTime<Utc>) -> Result<(), String> {
    for (label, v) in post_totals(reply) {
        db.execute(
            "INSERT INTO post_metrics VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(post_id, label) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at",
            params![post_id, label, v, now.to_rfc3339()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Saves already-worked-out numbers for a post (e.g. skip rate from a platform API).
pub fn save_values(db: &Connection, post_id: &str, values: &BTreeMap<String, f64>, now: DateTime<Utc>) -> Result<(), String> {
    for (label, v) in values {
        db.execute(
            "INSERT INTO post_metrics VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(post_id, label) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at",
            params![post_id, label, v, now.to_rfc3339()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn set_meta(db: &Connection, key: &str, value: &str) -> Result<(), String> {
    db.execute("INSERT OR REPLACE INTO meta VALUES (?1, ?2)", params![key, value]).map_err(|e| e.to_string())?;
    Ok(())
}

fn get_meta(db: &Connection, key: &str) -> Option<String> {
    db.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0)).ok()
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RefreshResult {
    pub refreshed_at: String,
    pub accounts: usize,
    pub posts: usize,
    pub problems: Vec<String>,
}

/// Pulls the last 30 days for every account and every published post of the
/// last 30 days into the group's history file.
pub async fn refresh_group(store: &GroupStore, group: &Group, client: &PostizClient) -> Result<RefreshResult, String> {
    let now = Utc::now();
    let accounts: Vec<Integration> = client.integrations(group.customer_id.as_deref()).await.map_err(|e| e.to_string())?;
    let posts = client
        .posts(now - Duration::days(30), now, group.customer_id.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    let posts: Vec<Post> = groups::posts_for_group(posts, &accounts);
    let mut problems = vec![];
    let mut account_replies = vec![];
    let seen: std::collections::BTreeMap<String, chrono::DateTime<Utc>> =
        store.read_cache(&group.id, crate::reauth::SEEN).unwrap_or_default();
    let lapsed = crate::reauth::lapsed_ids(&accounts, &seen, now);
    for a in accounts.iter().filter(|a| lapsed.contains(&a.id)) {
        problems.push(format!("{}: sign-in lapsed, reconnect it in Postiz to resume statistics", a.name));
    }
    for a in accounts.iter().filter(|a| !a.disabled && !lapsed.contains(&a.id)) {
        match client.account_analytics(&a.id, 30).await {
            Ok(v) => {
                // Period totals can't be cut into 7 or 90 days, so ask for those too.
                let extra = !window_labels(&v).is_empty();
                account_replies.push((a.id.clone(), 30, v));
                if extra {
                    for d in [7, 90] {
                        if let Ok(v) = client.account_analytics(&a.id, d as u32).await {
                            account_replies.push((a.id.clone(), d, v));
                        }
                    }
                }
            }
            Err(e) => problems.push(format!("{}: {e}", a.name)),
        }
    }
    // Postiz allows a limited number of calls an hour: skip posts whose numbers were
    // fetched in the last 20 hours (the table still shows those).
    let recent: BTreeSet<String> = {
        let db = open(store, &group.id)?;
        let since = (now - Duration::hours(20)).to_rfc3339();
        let mut stmt = db.prepare("SELECT DISTINCT post_id FROM post_metrics WHERE fetched_at >= ?1").map_err(|e| e.to_string())?;
        let ids = stmt.query_map(params![since], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        ids.filter_map(Result::ok).collect()
    };
    let mut post_replies = vec![];
    for p in posts.iter().filter(|p| p.state == "PUBLISHED" && !lapsed.contains(&p.integration.id) && !recent.contains(&p.id)) {
        match client.post_analytics(&p.id, 30).await {
            Ok(v) => post_replies.push((p.id.clone(), v)),
            Err(e) => problems.push(format!("post {}: {e}", p.id)),
        }
    }
    // Skip rate straight from Instagram, when the group has a Meta token.
    let mut retention = vec![];
    if let Some(token) = groups::get_meta_token(&group.id) {
        let live: Vec<Post> = posts.iter().filter(|p| !lapsed.contains(&p.integration.id)).cloned().collect();
        let (found, issues) = crate::retention::instagram(&token, &live).await;
        retention = found;
        problems.extend(issues);
    }
    // Keep a copy of the published posts so the table works offline.
    let mut known: Vec<Post> = store.read_cache(&group.id, "published.json").unwrap_or_default();
    for p in posts.into_iter().filter(|p| p.state == "PUBLISHED") {
        known.retain(|k| k.id != p.id);
        known.push(p);
    }
    store.write_cache(&group.id, "published.json", &known)?;

    let db = open(store, &group.id)?;
    for (id, days, v) in &account_replies {
        save_account(&db, id, *days, v, now)?;
    }
    for (id, v) in &post_replies {
        save_post(&db, id, v, now)?;
    }
    for (id, values) in &retention {
        save_values(&db, id, values, now)?;
    }
    // YouTube/TikTok storage limits (docs/platform-audits.md).
    crate::platform_data::tidy(store, &group.id, &accounts, now)?;
    set_meta(&db, "refreshed_at", &now.to_rfc3339())?;
    Ok(RefreshResult { refreshed_at: now.to_rfc3339(), accounts: account_replies.len(), posts: post_replies.len(), problems })
}

#[tauri::command]
pub async fn refresh_analytics(state: State<'_, AppState>, group_id: String) -> Result<RefreshResult, String> {
    let group = state.store.get(&group_id)?;
    let key = groups::get_api_key(&group_id)?;
    refresh_group(&state.store, &group, &PostizClient::new(&group.server, &key)).await
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PostRow {
    pub post_id: String,
    pub account_id: String,
    pub account_name: Option<String>,
    pub platform: Option<String>,
    pub published: String,
    pub caption: String,
    pub url: Option<String>,
    pub metrics: BTreeMap<String, f64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PostTable {
    pub refreshed_at: Option<String>,
    pub labels: Vec<String>,
    pub rows: Vec<PostRow>,
}

pub fn post_table(store: &GroupStore, group_id: &str, days: i64) -> Result<PostTable, String> {
    let db = open(store, group_id)?;
    let since = Utc::now() - Duration::days(days);
    let known: Vec<Post> = store.read_cache(group_id, "published.json").unwrap_or_default();
    let mut stmt = db.prepare("SELECT label, value FROM post_metrics WHERE post_id = ?1").map_err(|e| e.to_string())?;
    let mut labels = BTreeSet::new();
    let mut rows = vec![];
    for p in known {
        let when = p.publish_date.parse::<DateTime<Utc>>().ok();
        if when.is_some_and(|w| w < since) {
            continue;
        }
        let metrics: BTreeMap<String, f64> = stmt
            .query_map(params![p.id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        labels.extend(metrics.keys().cloned());
        rows.push(PostRow {
            post_id: p.id,
            account_id: p.integration.id,
            account_name: p.integration.name,
            platform: p.integration.provider_identifier,
            published: p.publish_date,
            caption: p.content.chars().take(200).collect(),
            url: p.release_url,
            metrics,
        });
    }
    rows.sort_by(|a, b| b.published.cmp(&a.published));
    {
        let mut scored: Vec<(String, &mut BTreeMap<String, f64>)> =
            rows.iter_mut().map(|r| (r.account_id.clone(), &mut r.metrics)).collect();
        crate::retention::add_hook_scores(&mut scored);
    }
    labels.remove(crate::retention::HOOK_SCORE);
    if rows.iter().any(|r| r.metrics.contains_key(crate::retention::HOOK_SCORE)) {
        labels.insert(crate::retention::HOOK_SCORE.to_string());
    }
    Ok(PostTable { refreshed_at: get_meta(&db, "refreshed_at"), labels: labels.into_iter().collect(), rows })
}

#[tauri::command(async)]
pub fn post_metrics_table(state: State<AppState>, group_id: String, days: i64) -> Result<PostTable, String> {
    state.store.get(&group_id)?;
    post_table(&state.store, &group_id, days.clamp(1, 3650))
}

/// Saved daily history for one account: label -> [(day, value)].
#[tauri::command(async)]
pub fn account_history(
    state: State<AppState>,
    group_id: String,
    account_id: String,
    days: i64,
) -> Result<BTreeMap<String, Vec<(String, f64)>>, String> {
    state.store.get(&group_id)?;
    let db = open(&state.store, &group_id)?;
    let since = (Utc::now() - Duration::days(days.clamp(1, 3650))).format("%Y-%m-%d").to_string();
    let mut stmt = db
        .prepare("SELECT label, day, value FROM account_metrics WHERE account_id = ?1 AND day >= ?2 ORDER BY day")
        .map_err(|e| e.to_string())?;
    let mut out: BTreeMap<String, Vec<(String, f64)>> = BTreeMap::new();
    let rows = stmt
        .query_map(params![account_id, since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?)))
        .map_err(|e| e.to_string())?;
    for (label, day, v) in rows.filter_map(Result::ok) {
        out.entry(label).or_default().push((day, v));
    }
    Ok(out)
}

/// The few headline numbers the Overview adds up across platforms. Postiz names
/// metrics differently per platform, so labels are matched by keywords.
pub const CATEGORIES: [(&str, &[&str]); 6] = [
    ("Followers", &["follower", "subscriber", "fans"]),
    ("New followers", &[]),
    ("Views", &["view", "impression", "play"]),
    ("Likes", &["like", "reaction"]),
    ("Comments", &["comment"]),
    ("Shares", &["share"]),
];

/// Follower labels that are new follows per day, not a running count: Instagram's
/// `follower_count` and Facebook's `page_daily_follows`, as Postiz names them.
pub const NEW_FOLLOWER_LABELS: [&str; 2] = ["Follower Count", "Page followers"];

pub fn category_of(label: &str) -> Option<&'static str> {
    if NEW_FOLLOWER_LABELS.contains(&label) {
        return Some("New followers");
    }
    let l = label.to_lowercase();
    // "Followers gained" style labels are changes, not running counts: leave them out.
    if l.contains("lost") || l.contains("gained") || l.contains("unfollow") {
        return None;
    }
    CATEGORIES.iter().find(|(_, words)| words.iter().any(|w| l.contains(w))).map(|(c, _)| *c)
}

#[derive(Serialize, Debug, Default, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverviewItem {
    pub category: String,
    pub total: f64,
    /// platform id -> total
    pub by_platform: BTreeMap<String, f64>,
    /// day -> total across accounts
    pub daily: BTreeMap<String, f64>,
    /// platform id -> day -> total (for the per-platform lines in Graphs)
    pub daily_by_platform: BTreeMap<String, BTreeMap<String, f64>>,
}

/// rows: (account id, platform, label, day, value). Followers count the latest day per
/// account; everything else is summed over the period. One label per account and
/// category (the first in alphabetical order) so e.g. "Views" and "Video views" don't double up.
///
/// windows: (account id, platform, label, value) period totals for the same period.
/// They count towards the total and the platform split but have no daily line.
pub fn build_overview(rows: &[(String, String, String, String, f64)], windows: &[(String, String, String, f64)]) -> Vec<OverviewItem> {
    let mut chosen: BTreeMap<(String, &'static str), String> = BTreeMap::new();
    let labels = rows.iter().map(|(a, _, l, _, _)| (a, l)).chain(windows.iter().map(|(a, _, l, _)| (a, l)));
    for (acc, label) in labels {
        if let Some(c) = category_of(label) {
            let e = chosen.entry((acc.clone(), c)).or_insert_with(|| label.clone());
            if label < e {
                *e = label.clone();
            }
        }
    }
    let mut items: BTreeMap<&'static str, OverviewItem> = BTreeMap::new();
    let mut latest: BTreeMap<(String, &'static str), (String, f64, String)> = BTreeMap::new();
    for (acc, platform, label, day, v) in rows {
        let Some(c) = category_of(label) else { continue };
        if chosen.get(&(acc.clone(), c)) != Some(label) {
            continue;
        }
        let item = items.entry(c).or_insert_with(|| OverviewItem { category: c.into(), ..Default::default() });
        *item.daily.entry(day.clone()).or_default() += v;
        *item.daily_by_platform.entry(platform.clone()).or_default().entry(day.clone()).or_default() += v;
        if c == "Followers" {
            let e = latest.entry((acc.clone(), c)).or_insert((day.clone(), *v, platform.clone()));
            if day >= &e.0 {
                *e = (day.clone(), *v, platform.clone());
            }
        } else {
            item.total += v;
            *item.by_platform.entry(platform.clone()).or_default() += v;
        }
    }
    for (acc, platform, label, v) in windows {
        let Some(c) = category_of(label) else { continue };
        if c == "Followers" || chosen.get(&(acc.clone(), c)) != Some(label) {
            continue;
        }
        let item = items.entry(c).or_insert_with(|| OverviewItem { category: c.into(), ..Default::default() });
        item.total += v;
        *item.by_platform.entry(platform.clone()).or_default() += v;
    }
    for ((_, c), (_, v, platform)) in latest {
        let item = items.get_mut(c).unwrap();
        item.total += v;
        *item.by_platform.entry(platform).or_default() += v;
    }
    CATEGORIES.iter().filter_map(|(c, _)| items.remove(c)).collect()
}

/// Totals across every account in the group, from the saved history (no Postiz call).
#[tauri::command(async)]
pub fn analytics_overview(state: State<AppState>, group_id: String, days: i64) -> Result<Vec<OverviewItem>, String> {
    state.store.get(&group_id)?;
    let accounts: Vec<Integration> = state.store.read_cache(&group_id, "accounts.json").unwrap_or_default();
    overview_for(&state.store, &group_id, &accounts, days)
}

/// The Overview totals for `accounts` (the group's own; others are left out).
pub fn overview_for(store: &GroupStore, group_id: &str, accounts: &[Integration], days: i64) -> Result<Vec<OverviewItem>, String> {
    let db = open(store, group_id)?;
    let since = (Utc::now() - Duration::days(days.clamp(1, 3650))).format("%Y-%m-%d").to_string();
    let mut stmt = db
        .prepare("SELECT account_id, label, day, value FROM account_metrics WHERE day >= ?1")
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String, String, String, f64)> = stmt
        .query_map(params![since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, f64>(3)?)))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        // only accounts still in the group
        .filter_map(|(acc, label, day, v)| {
            let a = accounts.iter().find(|a| a.id == acc && !a.disabled)?;
            Some((acc, a.identifier.clone(), label, day, v))
        })
        .collect();
    // Period totals saved for exactly this period length (7, 30 or 90 days).
    let mut stmt = db
        .prepare("SELECT account_id, label, value FROM account_window WHERE days = ?1")
        .map_err(|e| e.to_string())?;
    let windows: Vec<(String, String, String, f64)> = stmt
        .query_map(params![days], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?)))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .filter_map(|(acc, label, v)| {
            let a = accounts.iter().find(|a| a.id == acc && !a.disabled)?;
            Some((acc, a.identifier.clone(), label, v))
        })
        .collect();
    Ok(build_overview(&rows, &windows))
}

fn csv_cell(s: &str) -> String {
    // Quote every cell, and stop spreadsheet apps treating text as a formula.
    let s = if s.starts_with(['=', '+', '-', '@']) { format!("'{s}") } else { s.to_string() };
    format!("\"{}\"", s.replace('"', "\"\""))
}

pub fn table_csv(t: &PostTable) -> String {
    let mut head = vec!["Published", "Platform", "Account", "Caption", "Link"].into_iter().map(String::from).collect::<Vec<_>>();
    head.extend(t.labels.iter().cloned());
    let mut out = head.iter().map(|h| csv_cell(h)).collect::<Vec<_>>().join(",") + "\n";
    for r in &t.rows {
        let mut cells = vec![
            csv_cell(&r.published),
            csv_cell(r.platform.as_deref().unwrap_or("")),
            csv_cell(r.account_name.as_deref().unwrap_or("")),
            csv_cell(&r.caption.replace('\n', " ")),
            csv_cell(r.url.as_deref().unwrap_or("")),
        ];
        for l in &t.labels {
            cells.push(r.metrics.get(l).map(|v| v.to_string()).unwrap_or_default());
        }
        out += &(cells.join(",") + "\n");
    }
    out
}

#[tauri::command(async)]
pub fn export_posts_csv(state: State<AppState>, group_id: String, days: i64, path: String) -> Result<usize, String> {
    state.store.get(&group_id)?;
    let path = if path.to_lowercase().ends_with(".csv") { path } else { format!("{path}.csv") };
    let t = post_table(&state.store, &group_id, days.clamp(1, 3650))?;
    std::fs::write(&path, table_csv(&t)).map_err(|e| e.to_string())?;
    Ok(t.rows.len())
}

/// Refreshes every group with a saved key, now and then every few hours, while the app runs.
pub fn start_background_refresh(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        loop {
            let state = app.state::<AppState>();
            for g in state.store.list() {
                if let Ok(key) = groups::get_api_key(&g.id) {
                    let _ = refresh_group(&state.store, &g, &PostizClient::new(&g.server, &key)).await;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(REFRESH_EVERY_HOURS * 3600)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn reply() -> Value {
        json!([
            { "label": "Followers", "data": [ { "total": "1250", "date": "2026-12-01" }, { "total": 1260, "date": "2026-12-02T00:00:00Z" } ] },
            { "label": "Likes", "data": [ { "total": "7", "date": "2026-12-01" }, { "total": "n/a", "date": "2026-12-02" } ] },
            { "nolabel": true }
        ])
    }

    #[test]
    fn overview_adds_up_across_platforms() {
        let r = |a: &str, p: &str, l: &str, d: &str, v: f64| (a.to_string(), p.to_string(), l.to_string(), d.to_string(), v);
        let rows = vec![
            r("ig", "instagram", "Followers", "2026-12-01", 100.0),
            r("ig", "instagram", "Followers", "2026-12-02", 110.0),
            r("ig", "instagram", "Views", "2026-12-01", 50.0),
            r("ig", "instagram", "Views", "2026-12-02", 70.0),
            r("fb", "facebook", "Page followers", "2026-12-01", 2.0),
            r("fb", "facebook", "Page followers", "2026-12-02", 3.0),
            r("fb", "facebook", "Media views", "2026-12-02", 30.0),
            r("yt", "youtube", "Subscribers gained", "2026-12-02", 5.0),
        ];
        let o = build_overview(&rows, &[]);
        let get = |c: &str| o.iter().find(|i| i.category == c).unwrap();
        assert_eq!(get("Followers").total, 110.0); // latest IG, "gained" ignored
        assert_eq!(get("New followers").total, 5.0); // Facebook's daily follows add up
        assert_eq!(get("Views").total, 150.0);
        assert_eq!(get("Views").by_platform["instagram"], 120.0);
        assert_eq!(get("Views").daily["2026-12-02"], 100.0);
        assert_eq!(get("Views").daily_by_platform["instagram"]["2026-12-02"], 70.0);
        assert_eq!(get("Views").daily_by_platform["facebook"]["2026-12-02"], 30.0);
        assert_eq!(o[0].category, "Followers");
    }

    #[test]
    fn period_totals_count_once() {
        let r = |l: &str, d: &str, v: f64| ("ig".to_string(), "instagram".to_string(), l.to_string(), d.to_string(), v);
        let w = |l: &str, v: f64| ("ig".to_string(), "instagram".to_string(), l.to_string(), v);
        let rows = vec![r("Follower Count", "2026-12-01", 1.0), r("Follower Count", "2026-12-02", 2.0)];
        let o = build_overview(&rows, &[w("Likes", 538.0), w("Views", 14332.0)]);
        let get = |c: &str| o.iter().find(|i| i.category == c).unwrap();
        assert_eq!(get("Likes").total, 538.0);
        assert_eq!(get("Views").total, 14332.0);
        assert!(get("Views").daily.is_empty());
        assert_eq!(get("New followers").total, 3.0);
        assert!(o.iter().all(|i| i.category != "Followers"));
    }

    #[test]
    fn period_totals_replace_old_daily_copies() {
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let db = open(&store, "g1").unwrap();
        // What earlier versions left behind: one 30-day total per refresh day.
        for (d, v) in [("2026-12-11", 469.0), ("2026-12-12", 527.0)] {
            db.execute("INSERT INTO account_metrics VALUES ('ig', 'Likes', ?1, ?2)", params![d, v]).unwrap();
        }
        let reply = json!([
            { "label": "Reach", "data": [{ "total": 13, "date": "2026-12-12" }, { "total": 7, "date": "2026-12-13" }] },
            { "label": "Likes", "data": [{ "total": 538, "date": "2026-12-14" }] }
        ]);
        for _ in 0..2 {
            save_account(&db, "ig", 30, &reply, Utc::now()).unwrap();
        }
        let daily_likes: i64 = db.query_row("SELECT COUNT(*) FROM account_metrics WHERE label = 'Likes'", [], |r| r.get(0)).unwrap();
        assert_eq!(daily_likes, 0);
        let reach: i64 = db.query_row("SELECT COUNT(*) FROM account_metrics WHERE label = 'Reach'", [], |r| r.get(0)).unwrap();
        assert_eq!(reach, 2);
        let likes: f64 = db.query_row("SELECT value FROM account_window WHERE label = 'Likes' AND days = 30", [], |r| r.get(0)).unwrap();
        assert_eq!(likes, 538.0);
    }

    #[test]
    fn reads_points_whatever_the_number_format() {
        let p = points(&reply());
        assert_eq!(p.len(), 3);
        assert_eq!(p[1], ("Followers".into(), "2026-12-02".into(), 1260.0));
        assert_eq!(post_totals(&reply())["Followers"], 1260.0);
    }

    #[test]
    fn history_upserts_and_table_and_csv() {
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let db = open(&store, "g1").unwrap();
        save_account(&db, "a", 30, &reply(), Utc::now()).unwrap();
        save_account(&db, "a", 30, &reply(), Utc::now()).unwrap();
        let n: i64 = db.query_row("SELECT COUNT(*) FROM account_metrics", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 3);

        let post: Post = serde_json::from_value(json!({
            "id": "p1", "content": "=SUM(A1) caption, \"quoted\"", "publishDate": Utc::now().to_rfc3339(),
            "state": "PUBLISHED", "integration": { "id": "a", "providerIdentifier": "instagram", "name": "IG" }
        }))
        .unwrap();
        store.write_cache("g1", "published.json", &vec![post]).unwrap();
        save_post(&db, "p1", &json!([{ "label": "Views", "data": [{ "total": 10, "date": "2026-12-01" }, { "total": 40, "date": "2026-12-02" }] }]), Utc::now()).unwrap();
        let t = post_table(&store, "g1", 30).unwrap();
        assert_eq!(t.labels, vec!["Views"]);
        assert_eq!(t.rows[0].metrics["Views"], 40.0);
        let csv = table_csv(&t);
        assert!(csv.contains("\"'=SUM(A1) caption, \"\"quoted\"\"\""));
        assert!(csv.lines().nth(1).unwrap().ends_with(",40"));

        // another group's file is separate
        assert!(post_table(&store, "g2", 30).unwrap().rows.is_empty());
    }
}
