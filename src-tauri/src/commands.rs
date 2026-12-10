//! Tauri commands the UI calls. Every data command takes exactly one group id.

use crate::groups::{self, Group, GroupStore};
use crate::postiz::{build_create_body, CreatedPost, Integration, Media, NewPost, Post, PostizClient};
use crate::snapshot;
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use tauri::State;

pub struct AppState {
    pub store: GroupStore,
}

fn client_for(state: &AppState, group_id: &str) -> Result<(Group, PostizClient), String> {
    let group = state.store.get(group_id)?;
    let key = groups::get_api_key(group_id)?;
    let client = PostizClient::new(&group.server, &key);
    Ok((group, client))
}

/// Fresh account list for the group (and cache it for offline use).
async fn group_accounts(state: &AppState, group: &Group, client: &PostizClient) -> Result<Vec<Integration>, String> {
    let accounts = client.integrations(group.customer_id.as_deref()).await.map_err(|e| e.to_string())?;
    state.store.write_cache(&group.id, "accounts.json", &accounts)?;
    Ok(accounts)
}

#[tauri::command]
pub fn list_groups(state: State<AppState>) -> Vec<Group> {
    state.store.list()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupWithKey {
    #[serde(flatten)]
    pub group: Group,
    pub has_api_key: bool,
}

#[tauri::command]
pub fn get_group(state: State<AppState>, group_id: String) -> Result<GroupWithKey, String> {
    let group = state.store.get(&group_id)?;
    Ok(GroupWithKey { has_api_key: groups::get_api_key(&group_id).is_ok(), group })
}

#[tauri::command]
pub fn save_group(state: State<AppState>, group: Group, api_key: Option<String>) -> Result<Group, String> {
    let saved = state.store.save(group)?;
    if let Some(k) = api_key.filter(|k| !k.trim().is_empty()) {
        groups::set_api_key(&saved.id, &k)?;
    }
    Ok(saved)
}

#[tauri::command]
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
pub async fn list_accounts(state: State<'_, AppState>, group_id: String) -> Result<Cached<Vec<Integration>>, String> {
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
) -> Result<Cached<Vec<Post>>, String> {
    let (group, client) = client_for(&state, &group_id)?;
    let fetched = async {
        let accounts = group_accounts(&state, &group, &client).await?;
        let posts = client.posts(start, end, group.customer_id.as_deref()).await.map_err(|e| e.to_string())?;
        Ok::<_, String>(groups::posts_for_group(posts, &accounts))
    }
    .await;
    match fetched {
        Ok(posts) => {
            state.store.write_cache(&group_id, "posts.json", &posts)?;
            Ok(Cached { data: posts, offline: false, error: None })
        }
        Err(e) => {
            let cached: Vec<Post> = state.store.read_cache(&group_id, "posts.json").unwrap_or_default();
            let in_range = cached
                .into_iter()
                .filter(|p| {
                    p.publish_date.parse::<DateTime<Utc>>().map(|d| d >= start && d <= end).unwrap_or(true)
                })
                .collect();
            Ok(Cached { data: in_range, offline: true, error: Some(e) })
        }
    }
}

#[tauri::command]
pub async fn create_post(state: State<'_, AppState>, group_id: String, post: NewPost) -> Result<Vec<CreatedPost>, String> {
    let (group, client) = client_for(&state, &group_id)?;
    if post.content.trim().is_empty() && post.media.is_empty() {
        return Err("Add a caption or a video".into());
    }
    if post.mode == "schedule" && post.date < Utc::now() {
        return Err("That time is in the past".into());
    }
    let accounts = group_accounts(&state, &group, &client).await?;
    let targets = groups::owned_integrations(&post.integration_ids, &accounts)?;
    let body = build_create_body(&post, &targets);
    client.create_post(&body).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_post(state: State<'_, AppState>, group_id: String, post_id: String) -> Result<(), String> {
    let (group, client) = client_for(&state, &group_id)?;
    // Only delete a post we can see inside this group.
    let cached: Vec<Post> = state.store.read_cache(&group.id, "posts.json").unwrap_or_default();
    if !cached.iter().any(|p| p.id == post_id) {
        return Err("That post isn't part of this group".into());
    }
    client.delete_post(&post_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn upload_media(state: State<'_, AppState>, group_id: String, path: String) -> Result<Media, String> {
    let (_, client) = client_for(&state, &group_id)?;
    let file_name = std::path::Path::new(&path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("upload")
        .to_string();
    let bytes = tokio::fs::read(&path).await.map_err(|e| format!("Can't read the file: {e}"))?;
    client.upload(&file_name, bytes).await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub groups: usize,
    /// Groups whose schedule came from the saved copy because Postiz was off.
    pub offline: Vec<String>,
}

/// Writes the read-only phone site data (one snapshot per group) into `out_dir`.
/// Covers posts from 14 days ago to 60 days ahead.
#[tauri::command]
pub async fn export_phone_site(state: State<'_, AppState>, out_dir: String) -> Result<ExportResult, String> {
    let out = std::path::PathBuf::from(out_dir);
    let now = Utc::now();
    let (start, end) = (now - Duration::days(14), now + Duration::days(60));
    let mut index = Vec::new();
    let mut offline = Vec::new();
    for group in state.store.list() {
        let fetched = async {
            let (_, client) = client_for(&state, &group.id)?;
            let accounts = group_accounts(&state, &group, &client).await?;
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
        let snap = snapshot::build(&group, &accounts, &posts, fresh, now);
        snapshot::write(&out, &snap)?;
        index.push(snap.group.clone());
    }
    snapshot::write_index(&out, &index)?;
    Ok(ExportResult { groups: index.len(), offline })
}
