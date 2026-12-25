//! Changing a scheduled post, and what this computer remembers about the posts
//! it made.
//!
//! Postiz's public API can create, list and delete posts, but not change a
//! caption or time, and its post list leaves out the attached video. So the app
//! remembers each post's video when it makes it, and an edit puts a new copy in
//! the schedule first and only then takes the old one out.

use crate::groups::GroupStore;
use crate::planner::{TimelineItem, Todo, TIMELINE, TODOS};
use crate::postiz::{settings_of, Integration, Media, Post};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const SENT: &str = "sent-posts.json";
/// A post this close to going out can't be swapped safely: both copies might be posted.
pub const LOCKED_MINUTES: i64 = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    pub media: Vec<Media>,
    /// Shared by the posts made together from one New post form.
    pub batch: String,
    pub at: DateTime<Utc>,
}

type SentMap = BTreeMap<String, Sent>;

fn read(store: &GroupStore, group_id: &str) -> SentMap {
    store.read_cache(group_id, SENT).unwrap_or_default()
}

/// Remembers what was attached to newly made posts. Kept for a year.
pub fn remember(store: &GroupStore, group_id: &str, post_ids: &[String], media: &[Media], batch: Option<String>) {
    let mut all = read(store, group_id);
    let now = Utc::now();
    let batch = batch.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    all.retain(|_, s| s.at > now - Duration::days(365));
    for id in post_ids {
        all.insert(id.clone(), Sent { media: media.to_vec(), batch: batch.clone(), at: now });
    }
    let _ = store.write_cache(group_id, SENT, &all);
}

/// What's attached to a post: from Postiz if it says, otherwise from this
/// computer's memory. None when neither knows.
pub fn media_for(store: &GroupStore, group_id: &str, post: &Post) -> Option<Vec<Media>> {
    let theirs = post.media();
    if !theirs.is_empty() {
        return Some(theirs);
    }
    read(store, group_id).remove(&post.id).map(|s| s.media)
}

pub fn batch_of(store: &GroupStore, group_id: &str, post_id: &str) -> Option<String> {
    read(store, group_id).remove(post_id).map(|s| s.batch)
}

/// Another post from the same New post form that is still in the schedule.
pub fn sibling(store: &GroupStore, group_id: &str, post_id: &str, posts: &[Post]) -> Option<(String, String)> {
    let all = read(store, group_id);
    let batch = &all.get(post_id)?.batch;
    posts
        .iter()
        .find(|p| p.id != post_id && p.state != "ERROR" && all.get(&p.id).is_some_and(|s| &s.batch == batch))
        .map(|p| (p.id.clone(), p.publish_date.clone()))
}

/// Points To-Dos and Timeline items at `to` (post id, time) instead of the post
/// `from`, or frees them to be scheduled again when `to` is None.
pub fn relink(store: &GroupStore, group_id: &str, from: &str, to: Option<(&str, &str)>) -> Result<(), String> {
    let (id, at) = (to.map(|t| t.0.to_string()), to.map(|t| t.1.to_string()));
    let now = Some(Utc::now());
    let mut todos: Vec<Todo> = store.read_cache(group_id, TODOS).unwrap_or_default();
    let mut changed = false;
    for t in todos.iter_mut().filter(|t| t.post_id.as_deref() == Some(from)) {
        (t.post_id, t.post_at, t.updated_at) = (id.clone(), at.clone(), now);
        changed = true;
    }
    if changed {
        store.write_cache(group_id, TODOS, &todos)?;
    }
    let mut items: Vec<TimelineItem> = store.read_cache(group_id, TIMELINE).unwrap_or_default();
    changed = false;
    for i in items.iter_mut().filter(|i| i.post_id.as_deref() == Some(from)) {
        (i.post_id, i.post_at, i.updated_at) = (id.clone(), at.clone(), now);
        changed = true;
    }
    if changed {
        store.write_cache(group_id, TIMELINE, &items)?;
    }
    Ok(())
}

/// What the Edit form sends. Everything else about the post stays as it was.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostEdit {
    pub content: String,
    /// "schedule" | "draft"
    pub mode: String,
    pub date: DateTime<Utc>,
    pub media: Vec<Media>,
    /// YouTube only.
    #[serde(default)]
    pub title: Option<String>,
}

/// Why this post can't be edited right now, if it can't.
pub fn refusal(post: &Post, edit: &PostEdit, now: DateTime<Utc>) -> Option<&'static str> {
    if !["schedule", "draft"].contains(&edit.mode.as_str()) {
        return Some("Pick Scheduled post or Draft");
    }
    match post.state.as_str() {
        "QUEUE" => {
            let due = post.publish_date.parse::<DateTime<Utc>>().ok();
            if due.is_none_or(|d| d < now + Duration::minutes(LOCKED_MINUTES)) {
                return Some("This post is about to go out, so it can't be changed now");
            }
        }
        "DRAFT" | "ERROR" => {}
        _ => return Some("This post has already gone out, so it can't be changed here"),
    }
    if edit.mode == "schedule" && edit.date < now {
        return Some("That time is in the past");
    }
    if edit.content.trim().is_empty() && edit.media.is_empty() {
        return Some("Add a caption or a video");
    }
    None
}

fn first_line(s: &str, max: usize) -> String {
    s.lines().next().unwrap_or("").chars().take(max).collect()
}

/// The body for the new copy: same account and platform settings, new caption, time and video.
pub fn build_edit_body(post: &Post, account: &Integration, edit: &PostEdit) -> Value {
    let mut settings = settings_of(post, account);
    match account.identifier.as_str() {
        "youtube" => {
            if let Some(t) = edit.title.as_deref().map(str::trim).filter(|t| t.chars().count() >= 2) {
                settings["title"] = json!(t.chars().take(100).collect::<String>());
            }
        }
        // TikTok's title is made from the caption's first line, so it follows the caption.
        "tiktok" => settings["title"] = json!(first_line(&edit.content, 90)),
        _ => {}
    }
    json!({
        "type": edit.mode,
        "date": edit.date.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "shortLink": false,
        "tags": [],
        "posts": [{
            "integration": { "id": account.id },
            "value": [{ "content": edit.content, "image": edit.media }],
            "settings": settings,
        }],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(id: &str, state: &str, settings: Value) -> Post {
        serde_json::from_value(json!({
            "id": id, "content": "<p>old</p>", "publishDate": "2026-12-24T10:00:00.000Z", "state": state,
            "integration": { "id": "a" }, "settings": settings
        }))
        .unwrap()
    }
    fn account(identifier: &str) -> Integration {
        Integration { id: "a".into(), name: "a".into(), identifier: identifier.into(), picture: None, disabled: false, profile: None, refresh_needed: false }
    }
    fn edit(mode: &str, date: &str) -> PostEdit {
        PostEdit {
            content: "New first line\nmore".into(),
            mode: mode.into(),
            date: date.parse().unwrap(),
            media: vec![Media { id: "m".into(), path: "https://m/v.mp4".into(), thumbnail_timestamp: Some(1500) }],
            title: Some("New title".into()),
        }
    }
    fn store() -> (tempfile::TempDir, GroupStore) {
        let dir = tempfile::tempdir().unwrap();
        let s = GroupStore::new(dir.path().into());
        (dir, s)
    }

    #[test]
    fn edit_keeps_platform_settings_sent_as_text_or_object() {
        for settings in [json!({ "type": "unlisted", "title": "Old" }), json!("{\"type\":\"unlisted\",\"title\":\"Old\"}")] {
            let b = build_edit_body(&post("p", "QUEUE", settings), &account("youtube"), &edit("schedule", "2026-12-25T10:00:00Z"));
            let p = &b["posts"][0];
            assert_eq!(p["settings"]["type"], "unlisted");
            assert_eq!(p["settings"]["title"], "New title");
            assert_eq!(p["value"][0]["content"], "New first line\nmore");
            assert_eq!(p["value"][0]["image"][0]["thumbnailTimestamp"], 1500);
            assert_eq!(b["date"], "2026-12-25T10:00:00.000Z");
        }
        let b = build_edit_body(&post("p", "DRAFT", json!({ "title": "old" })), &account("tiktok"), &edit("draft", "2026-12-25T10:00:00Z"));
        assert_eq!(b["posts"][0]["settings"]["title"], "New first line");
        assert_eq!(b["posts"][0]["settings"]["content_posting_method"], "UPLOAD");
    }

    #[test]
    fn refuses_unsafe_edits() {
        let now: DateTime<Utc> = "2026-12-24T09:00:00Z".parse().unwrap();
        let ok = edit("schedule", "2026-12-25T10:00:00Z");
        assert_eq!(refusal(&post("p", "QUEUE", Value::Null), &ok, now), None);
        assert_eq!(refusal(&post("p", "ERROR", Value::Null), &ok, now), None);
        assert!(refusal(&post("p", "PUBLISHED", Value::Null), &ok, now).is_some());
        assert!(refusal(&post("p", "QUEUE", Value::Null), &ok, "2026-12-24T09:58:00Z".parse().unwrap()).is_some(), "about to go out");
        assert!(refusal(&post("p", "QUEUE", Value::Null), &edit("schedule", "2026-12-23T10:00:00Z"), now).is_some(), "past");
        assert_eq!(refusal(&post("p", "DRAFT", Value::Null), &edit("draft", "2026-12-23T10:00:00Z"), now), None);
        assert!(refusal(&post("p", "DRAFT", Value::Null), &edit("now", "2026-12-25T10:00:00Z"), now).is_some());
    }

    #[test]
    fn remembers_media_and_finds_siblings() {
        let (_d, s) = store();
        let m = edit("draft", "2026-12-25T10:00:00Z").media;
        remember(&s, "g", &["p1".into(), "p2".into()], &m, None);
        remember(&s, "g", &["other".into()], &[], None);
        let (p1, p2, other) = (post("p1", "QUEUE", Value::Null), post("p2", "QUEUE", Value::Null), post("other", "QUEUE", Value::Null));
        assert_eq!(media_for(&s, "g", &p1), Some(m));
        assert_eq!(media_for(&s, "g", &other), Some(vec![]), "known to have no video");
        assert_eq!(media_for(&s, "g", &post("x", "QUEUE", Value::Null)), None, "made somewhere else");
        assert_eq!(sibling(&s, "g", "p1", &[p1.clone(), other.clone(), p2]).unwrap().0, "p2");
        assert_eq!(sibling(&s, "g", "p1", &[p1, other]), None);
    }

    #[test]
    fn relink_moves_or_frees_todos() {
        let (_d, s) = store();
        let t: Todo = serde_json::from_value(json!({ "id": "t", "title": "T", "postId": "p1", "postAt": "x" })).unwrap();
        let i: TimelineItem = serde_json::from_value(json!({ "id": "i", "title": "I", "kind": "event", "start": "2026-12-24", "postId": "p1", "postAt": "x" })).unwrap();
        s.write_cache("g", TODOS, &vec![t]).unwrap();
        s.write_cache("g", TIMELINE, &vec![i]).unwrap();
        relink(&s, "g", "p1", Some(("p2", "later"))).unwrap();
        let t: Vec<Todo> = s.read_cache("g", TODOS).unwrap();
        assert_eq!((t[0].post_id.as_deref(), t[0].post_at.as_deref()), (Some("p2"), Some("later")));
        assert!(t[0].updated_at.is_some(), "so the change syncs");
        relink(&s, "g", "p2", None).unwrap();
        let t: Vec<Todo> = s.read_cache("g", TODOS).unwrap();
        let i: Vec<TimelineItem> = s.read_cache("g", TIMELINE).unwrap();
        assert_eq!((t[0].post_id.clone(), t[0].post_at.clone(), i[0].post_id.clone()), (None, None, None));
    }
}
