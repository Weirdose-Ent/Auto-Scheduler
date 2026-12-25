//! Tauri commands the UI calls. Every data command takes exactly one group id.

use crate::groups::{self, Group, GroupStore};
use crate::edit;
use crate::postiz::{build_create_body, build_retry_body, upload_server, CreatedPost, Integration, Media, NewPost, Post, PostizClient};
use crate::snapshot;
use serde_json::Value;
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use tauri::State;

/// Failed posts already sent again from this computer.
pub(crate) const RETRIED: &str = "retried.json";

pub struct AppState {
    pub store: GroupStore,
}

fn client_for(state: &AppState, group_id: &str) -> Result<(Group, PostizClient), String> {
    let group = state.store.get(group_id)?;
    let key = groups::get_api_key(group_id)?;
    let client = PostizClient::new(&group.server, &key);
    Ok((group, client))
}

/// How long the saved account list is trusted before asking Postiz again.
/// Accounts rarely change, and Postiz only allows so many calls an hour.
const ACCOUNTS_FRESH_MINUTES: u64 = 15;

/// Age of a cached file in the group's folder, if it exists.
fn cache_age(state: &AppState, group_id: &str, name: &str) -> Option<std::time::Duration> {
    let modified = std::fs::metadata(state.store.group_dir(group_id).join(name)).ok()?.modified().ok()?;
    modified.elapsed().ok()
}

/// The group's account list: the saved copy if it's recent, otherwise fresh from Postiz.
async fn group_accounts(state: &AppState, group: &Group, client: &PostizClient) -> Result<Vec<Integration>, String> {
    if cache_age(state, &group.id, "accounts.json").is_some_and(|a| a.as_secs() < ACCOUNTS_FRESH_MINUTES * 60) {
        if let Some(a) = state.store.read_cache::<Vec<Integration>>(&group.id, "accounts.json") {
            return Ok(a);
        }
    }
    let accounts = client.integrations(group.customer_id.as_deref()).await.map_err(|e| e.to_string())?;
    state.store.write_cache(&group.id, "accounts.json", &accounts)?;
    Ok(accounts)
}

#[tauri::command(async)]
pub fn list_groups(state: State<AppState>) -> Vec<Group> {
    state.store.list()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupWithKey {
    #[serde(flatten)]
    pub group: Group,
    pub has_api_key: bool,
    pub has_calendar_password: bool,
    pub has_meta_token: bool,
    /// Other groups on this computer that use the same Postiz workspace (same
    /// address and API key). A Postiz key opens its whole workspace, so their
    /// data isn't truly separate: each group should have its own workspace.
    pub shares_workspace_with: Vec<String>,
}

/// Names of the other groups whose Postiz address and key match this one's.
pub fn same_workspace(group: &Group, others: &[(Group, Option<String>)], key: Option<&str>) -> Vec<String> {
    let Some(key) = key.map(str::trim).filter(|k| !k.is_empty()) else { return vec![] };
    others
        .iter()
        .filter(|(g, k)| g.id != group.id && g.server == group.server && k.as_deref().map(str::trim) == Some(key))
        .map(|(g, _)| g.name.clone())
        .collect()
}

#[tauri::command(async)]
pub fn get_group(state: State<AppState>, group_id: String) -> Result<GroupWithKey, String> {
    let group = state.store.get(&group_id)?;
    let key = groups::get_api_key(&group_id).ok();
    let others: Vec<(Group, Option<String>)> = state
        .store
        .list()
        .into_iter()
        .filter(|g| g.id != group_id)
        .map(|g| {
            let k = groups::get_api_key(&g.id).ok();
            (g, k)
        })
        .collect();
    Ok(GroupWithKey {
        shares_workspace_with: same_workspace(&group, &others, key.as_deref()),
        has_api_key: key.is_some(),
        has_calendar_password: groups::get_calendar_password(&group_id).is_ok(),
        has_meta_token: groups::get_meta_token(&group_id).is_some(),
        group,
    })
}

#[tauri::command(async)]
pub fn save_group(
    state: State<AppState>,
    group: Group,
    api_key: Option<String>,
    calendar_password: Option<String>,
    meta_token: Option<String>,
) -> Result<Group, String> {
    let saved = state.store.save(group)?;
    if let Some(k) = api_key.filter(|k| !k.trim().is_empty()) {
        groups::set_api_key(&saved.id, &k)?;
    }
    if let Some(p) = calendar_password.filter(|p| !p.is_empty()) {
        groups::set_calendar_password(&saved.id, &p)?;
    }
    if let Some(t) = meta_token.filter(|t| !t.trim().is_empty()) {
        groups::set_meta_token(&saved.id, &t)?;
    }
    Ok(saved)
}

#[tauri::command(async)]
pub fn delete_group(state: State<AppState>, group_id: String) -> Result<(), String> {
    state.store.delete(&group_id)
}

#[tauri::command]
pub async fn test_connection(state: State<'_, AppState>, group_id: String) -> Result<bool, String> {
    let (_, client) = client_for(&state, &group_id)?;
    client.is_connected().await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cached<T> {
    pub data: T,
    /// true when Postiz couldn't be reached and this is the last saved copy
    pub offline: bool,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn list_accounts(
    state: State<'_, AppState>,
    group_id: String,
    cached_only: Option<bool>,
) -> Result<Cached<Vec<Integration>>, String> {
    if cached_only == Some(true) {
        state.store.get(&group_id)?;
        let data = state.store.read_cache(&group_id, "accounts.json").unwrap_or_default();
        return Ok(Cached { data, offline: false, error: None });
    }
    let (group, client) = client_for(&state, &group_id)?;
    match group_accounts(&state, &group, &client).await {
        Ok(data) => Ok(Cached { data, offline: false, error: None }),
        Err(e) => Ok(Cached {
            data: state.store.read_cache(&group_id, "accounts.json").unwrap_or_default(),
            offline: true,
            error: Some(e),
        }),
    }
}

#[tauri::command]
pub async fn list_posts(
    state: State<'_, AppState>,
    group_id: String,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    cached_only: Option<bool>,
) -> Result<Cached<Vec<Post>>, String> {
    if cached_only == Some(true) {
        state.store.get(&group_id)?;
        return Ok(Cached { data: cached_posts_in(&state, &group_id, start, end), offline: false, error: None });
    }
    client_for(&state, &group_id)?;
    match fetch_posts(&state, &group_id, start, end).await {
        Ok(posts) => Ok(Cached { data: posts, offline: false, error: None }),
        Err(e) => Ok(Cached { data: cached_posts_in(&state, &group_id, start, end), offline: true, error: Some(e) }),
    }
}

/// Asks Postiz for the group's posts in a range and updates the saved copy.
pub async fn fetch_posts(state: &AppState, group_id: &str, start: DateTime<Utc>, end: DateTime<Utc>) -> Result<Vec<Post>, String> {
    let (group, client) = client_for(state, group_id)?;
    let accounts = group_accounts(state, &group, &client).await?;
    let posts = client.posts(start, end, group.customer_id.as_deref()).await.map_err(|e| e.to_string())?;
    let posts = groups::posts_for_group(posts, &accounts);
    // Merge into the saved copy (it holds every week looked at), replacing this range.
    let mut saved: Vec<Post> = state.store.read_cache(group_id, "posts.json").unwrap_or_default();
    saved.retain(|p| !in_range(p, start, end) && !posts.iter().any(|n| n.id == p.id));
    saved.extend(posts.iter().cloned());
    state.store.write_cache(group_id, "posts.json", &saved)?;
    crate::planner::tick_published_in_store(&state.store, group_id, &posts);
    Ok(posts)
}

fn in_range(p: &Post, start: DateTime<Utc>, end: DateTime<Utc>) -> bool {
    p.publish_date.parse::<DateTime<Utc>>().map(|d| d >= start && d <= end).unwrap_or(false)
}

fn cached_posts_in(state: &AppState, group_id: &str, start: DateTime<Utc>, end: DateTime<Utc>) -> Vec<Post> {
    let cached: Vec<Post> = state.store.read_cache(group_id, "posts.json").unwrap_or_default();
    cached.into_iter().filter(|p| in_range(p, start, end)).collect()
}

#[tauri::command]
pub async fn create_post(state: State<'_, AppState>, group_id: String, post: NewPost) -> Result<Vec<CreatedPost>, String> {
    let (group, client) = client_for(&state, &group_id)?;
    post.options.validate()?;
    if post.mode == "schedule" && post.date < Utc::now() {
        return Err("That time is in the past".into());
    }
    let accounts = group_accounts(&state, &group, &client).await?;
    let targets = groups::owned_integrations(&post.integration_ids, &accounts)?;
    if post.media.is_empty() && targets.iter().any(|t| post.caption_for(&t.identifier).trim().is_empty()) {
        return Err("Add a caption or a video".into());
    }
    let body = build_create_body(&post, &targets);
    let created = client.create_post(&body).await.map_err(|e| e.to_string())?;
    // Postiz doesn't hand the video back later, so keep it (with its cover) for Edit and Retry.
    let media: Vec<Media> = serde_json::from_value(body["posts"][0]["value"][0]["image"].clone()).unwrap_or_default();
    let ids: Vec<String> = created.iter().map(|c| c.post_id.clone()).collect();
    edit::remember(&state.store, &group_id, &ids, &media, None);
    Ok(created)
}

#[tauri::command]
pub async fn delete_post(state: State<'_, AppState>, group_id: String, post_id: String) -> Result<(), String> {
    let (_, client) = client_for(&state, &group_id)?;
    // Only delete a post we can see inside this group.
    cached_post(&state, &group_id, &post_id)?;
    client.delete_post(&post_id).await.map_err(|e| e.to_string())?;
    let mut saved: Vec<Post> = state.store.read_cache(&group_id, "posts.json").unwrap_or_default();
    saved.retain(|p| p.id != post_id);
    state.store.write_cache(&group_id, "posts.json", &saved)?;
    // Its To-Do can be scheduled again, unless another post made with it is still going out.
    let other = edit::sibling(&state.store, &group_id, &post_id, &saved);
    edit::relink(&state.store, &group_id, &post_id, other.as_ref().map(|(id, at)| (id.as_str(), at.as_str())))
}

/// The video attached to a post, or null when this computer doesn't know.
#[tauri::command(async)]
pub fn post_media(state: State<AppState>, group_id: String, post_id: String) -> Result<Option<Vec<Media>>, String> {
    let post = cached_post(&state, &group_id, &post_id)?;
    Ok(edit::media_for(&state.store, &group_id, &post))
}

/// Changes a scheduled, draft or failed post. The new copy goes in first, so a
/// failure on the way never loses the post.
#[tauri::command]
pub async fn edit_post(state: State<'_, AppState>, group_id: String, post_id: String, edit: edit::PostEdit) -> Result<CreatedPost, String> {
    let (group, client) = client_for(&state, &group_id)?;
    let post = cached_post(&state, &group_id, &post_id)?;
    if let Some(why) = edit::refusal(&post, &edit, Utc::now()) {
        return Err(why.into());
    }
    let accounts = group_accounts(&state, &group, &client).await?;
    let account = groups::owned_integrations(&[post.integration.id.clone()], &accounts)?.remove(0);
    let created = client.create_post(&edit::build_edit_body(&post, &account, &edit)).await.map_err(|e| e.to_string())?;
    let new = created.into_iter().next().ok_or("Postiz didn't confirm the change, so check the Schedule")?;
    if post.state == "ERROR" {
        // The failed post stays so its error is still there to read.
        mark_retried(&state, &group_id, &post_id)?;
    } else if let Err(e) = client.delete_post(&post_id).await {
        return Err(match client.delete_post(&new.post_id).await {
            Ok(()) => format!("The post wasn't changed. {e}"),
            Err(_) => format!("Both the old and the new version are now in the schedule. Refresh and delete the one you don't want. {e}"),
        });
    }
    let batch = edit::batch_of(&state.store, &group_id, &post_id);
    edit::remember(&state.store, &group_id, std::slice::from_ref(&new.post_id), &edit.media, batch);
    let at = edit.date.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    edit::relink(&state.store, &group_id, &post_id, Some((&new.post_id, &at)))?;
    crate::team::move_post_project(&state.store, &group_id, &post_id, &new.post_id)?;
    Ok(new)
}

fn mark_retried(state: &AppState, group_id: &str, post_id: &str) -> Result<(), String> {
    let mut retried: Vec<String> = state.store.read_cache(group_id, RETRIED).unwrap_or_default();
    retried.push(post_id.to_string());
    state.store.write_cache(group_id, RETRIED, &retried)
}

#[tauri::command]
pub async fn upload_media(state: State<'_, AppState>, group_id: String, path: String, local_server: Option<String>) -> Result<Media, String> {
    let group = state.store.get(&group_id)?;
    let size = tokio::fs::metadata(&path).await.map_err(|e| format!("Can't read the file: {e}"))?.len();
    // Our own server has no 100 MB limit in front of it, unlike the team's Cloudflare tunnel.
    let server = if crate::hosted::is_hosted(&group.server) { &group.server } else { upload_server(&group.server, local_server.as_deref(), size)? };
    let client = PostizClient::new(server, &groups::get_api_key(&group_id)?);
    client.upload(std::path::Path::new(&path)).await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub groups: usize,
    /// Groups whose schedule came from the saved copy because Postiz was off.
    pub offline: Vec<String>,
}

/// One read-only snapshot per group for the phone site, plus the names of
/// groups whose schedule came from the saved copy because Postiz was off.
/// Covers posts from 14 days ago to 60 days ahead.
pub async fn collect_snapshots(state: &AppState) -> (Vec<snapshot::Snapshot>, Vec<String>) {
    let now = Utc::now();
    let (start, end) = (now - Duration::days(14), now + Duration::days(60));
    let mut snaps = Vec::new();
    let mut offline = Vec::new();
    for group in state.store.list() {
        let fetched = async {
            let (_, client) = client_for(state, &group.id)?;
            let accounts = group_accounts(state, &group, &client).await?;
            let posts = client.posts(start, end, group.customer_id.as_deref()).await.map_err(|e| e.to_string())?;
            Ok::<_, String>((accounts, posts))
        }
        .await;
        let (accounts, posts, fresh) = match fetched {
            Ok((a, p)) => (a, p, true),
            Err(_) => (
                state.store.read_cache::<Vec<Integration>>(&group.id, "accounts.json").unwrap_or_default(),
                state.store.read_cache::<Vec<Post>>(&group.id, "posts.json").unwrap_or_default(),
                false,
            ),
        };
        if !fresh {
            offline.push(group.name.clone());
        }
        let overview = crate::metrics::overview_for(&state.store, &group.id, &accounts, 30).unwrap_or_default();
        let analytics = snapshot::analytics_from(crate::metrics::post_table(&state.store, &group.id, 30).ok(), overview, &accounts);
        let parts = snapshot::Parts {
            todos: {
                // The phone site shows names, so swap each person's id for their name.
                let team = crate::team::read(&state.store, &group.id);
                let mut todos: Vec<crate::planner::Todo> = state.store.read_cache(&group.id, crate::planner::TODOS).unwrap_or_default();
                for t in &mut todos {
                    if let Some(p) = t.assignee.as_deref().and_then(|a| team.person(a)) {
                        t.assignee = Some(p.name.clone());
                    }
                }
                todos
            },
            timeline: state.store.read_cache(&group.id, crate::planner::TIMELINE).unwrap_or_default(),
            accounts,
            posts,
            analytics,
        };
        snaps.push(snapshot::build(&group, parts, fresh, now));
    }
    (snaps, offline)
}

/// Writes the read-only phone site data (one snapshot per group) into `out_dir`.
#[tauri::command]
pub async fn export_phone_site(state: State<'_, AppState>, out_dir: String) -> Result<ExportResult, String> {
    let out = std::path::PathBuf::from(out_dir);
    let (snaps, offline) = collect_snapshots(&state).await;
    for snap in &snaps {
        snapshot::write(&out, snap)?;
    }
    let index: Vec<_> = snaps.iter().map(|s| s.group.clone()).collect();
    snapshot::write_index(&out, &index)?;
    Ok(ExportResult { groups: index.len(), offline })
}

/// A post this group can see, from the last loaded schedule.
fn cached_post(state: &AppState, group_id: &str, post_id: &str) -> Result<Post, String> {
    let cached: Vec<Post> = state.store.read_cache(group_id, "posts.json").unwrap_or_default();
    cached
        .into_iter()
        .find(|p| p.id == post_id)
        .ok_or_else(|| "That post isn't part of this group".to_string())
}

/// Re-sends a failed post (same account, caption, media and settings) now, or
/// at `when`. The failed post is kept so its error stays visible; it is marked
/// as retried on this computer.
#[tauri::command]
pub async fn retry_post(
    state: State<'_, AppState>,
    group_id: String,
    post_id: String,
    when: Option<DateTime<Utc>>,
) -> Result<Vec<CreatedPost>, String> {
    let (group, client) = client_for(&state, &group_id)?;
    let post = cached_post(&state, &group_id, &post_id)?;
    if post.state != "ERROR" {
        return Err("Only failed posts can be retried".into());
    }
    if when.is_some_and(|w| w < Utc::now()) {
        return Err("That time is in the past".into());
    }
    let accounts = group_accounts(&state, &group, &client).await?;
    let account = groups::owned_integrations(&[post.integration.id.clone()], &accounts)?.remove(0);
    let media = edit::media_for(&state.store, &group_id, &post)
        .ok_or("This computer doesn't have this post's video, so it can't be sent again as it was. Press Edit and choose the video.")?;
    let created = client
        .create_post(&build_retry_body(&post, &account, &media, when))
        .await
        .map_err(|e| e.to_string())?;
    mark_retried(&state, &group_id, &post_id)?;
    if let Some(new) = created.first() {
        let batch = edit::batch_of(&state.store, &group_id, &post_id);
        edit::remember(&state.store, &group_id, std::slice::from_ref(&new.post_id), &media, batch);
        let at = when.unwrap_or_else(Utc::now).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        edit::relink(&state.store, &group_id, &post_id, Some((&new.post_id, &at)))?;
        crate::team::move_post_project(&state.store, &group_id, &post_id, &new.post_id)?;
    }
    Ok(created)
}

#[tauri::command(async)]
pub fn retried_posts(state: State<AppState>, group_id: String) -> Vec<String> {
    state.store.read_cache(&group_id, RETRIED).unwrap_or_default()
}

fn check_days(days: u32) -> Result<u32, String> {
    if (1..=365).contains(&days) { Ok(days) } else { Err("Pick between 1 and 365 days".into()) }
}

/// Account-level analytics for one account in the group (cached per group for offline use).
#[tauri::command]
pub async fn account_analytics(
    state: State<'_, AppState>,
    group_id: String,
    account_id: String,
    days: u32,
    cached_only: Option<bool>,
) -> Result<Cached<Value>, String> {
    let days = check_days(days)?;
    let cache_name = format!("analytics-{}-{}.json", account_id.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>(), days);
    state.store.get(&group_id)?;
    // Platform numbers move slowly: a copy from the last hour is shown without asking Postiz again.
    let recent = cache_age(&state, &group_id, &cache_name).is_some_and(|a| a.as_secs() < 3600);
    if cached_only == Some(true) || recent {
        let data = state.store.read_cache(&group_id, &cache_name).unwrap_or(Value::Null);
        if cached_only == Some(true) || !data.is_null() {
            return Ok(Cached { data, offline: false, error: None });
        }
    }
    let (group, client) = client_for(&state, &group_id)?;
    let fetched = async {
        let accounts = group_accounts(&state, &group, &client).await?;
        groups::owned_integrations(&[account_id.clone()], &accounts)?;
        client.account_analytics(&account_id, days).await.map_err(|e| e.to_string())
    }
    .await;
    match fetched {
        Ok(data) => {
            state.store.write_cache(&group_id, &cache_name, &data)?;
            Ok(Cached { data, offline: false, error: None })
        }
        Err(e) => Ok(Cached {
            data: state.store.read_cache(&group_id, &cache_name).unwrap_or(Value::Null),
            offline: true,
            error: Some(e),
        }),
    }
}

/// Post-level analytics for a post in the group's schedule.
#[tauri::command]
pub async fn post_analytics(state: State<'_, AppState>, group_id: String, post_id: String, days: u32) -> Result<Value, String> {
    let days = check_days(days)?;
    let (_, client) = client_for(&state, &group_id)?;
    cached_post(&state, &group_id, &post_id)?;
    client.post_analytics(&post_id, days).await.map_err(|e| e.to_string())
}

/// Shows and focuses the main window (used by the global shortcut).
#[tauri::command(async)]
pub fn show_window(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn g(id: &str, server: &str) -> Group {
        Group { id: id.into(), name: format!("Group {id}"), server: server.into(), customer_id: None, calendar_url: None, calendar_user: None, calendar_prefix: None }
    }

    #[test]
    fn spots_groups_sharing_a_postiz_workspace() {
        let me = g("1", "https://p.example");
        let others = vec![
            (g("2", "https://p.example"), Some("KEY".into())),
            (g("3", "https://p.example"), Some("OTHER".into())),
            (g("4", "https://q.example"), Some("KEY".into())),
            (g("5", "https://p.example"), None),
        ];
        assert_eq!(same_workspace(&me, &others, Some("KEY")), vec!["Group 2".to_string()]);
        assert!(same_workspace(&me, &others, None).is_empty());
    }
}
