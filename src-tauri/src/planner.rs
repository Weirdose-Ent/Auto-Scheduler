//! To-Do list and Timeline (requirements 4 and 5), stored per group on this
//! computer. Shapes match the phone site's snapshot (mobile/src/snapshot.ts) and
//! map one-to-one onto CalDAV (VTODO / VEVENT) so a shared server can be added
//! later (decision `dec-sync`) without changing the screens.

use crate::commands::AppState;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use tauri::State;

pub(crate) const TODOS: &str = "todos.json";
pub(crate) const TIMELINE: &str = "timeline.json";

/// Screens a To-Do step can open inside the app.
pub const STEP_ACTIONS: [&str; 6] = ["new-post", "shorts", "schedule", "analytics", "timeline", "settings"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TodoStep {
    pub title: String,
    #[serde(default)]
    pub done: bool,
    /// One of STEP_ACTIONS, or an https:// link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    #[serde(default)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub done: bool,
    /// YYYY-MM-DD
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub assignee: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub steps: Vec<TodoStep>,
    #[serde(default)]
    pub timeline_id: Option<String>,
    /// The scheduled post made from this item (Postiz post id) and when it goes out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_at: Option<String>,
    /// Project id from the group's team file (see team.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default)]
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineItem {
    #[serde(default)]
    pub id: String,
    pub title: String,
    /// event | campaign | date
    pub kind: String,
    /// YYYY-MM-DD
    pub start: String,
    #[serde(default)]
    pub end: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// The scheduled post made from this item (Postiz post id) and when it goes out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_at: Option<String>,
    /// Project id from the group's team file (see team.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default)]
    pub updated_at: Option<DateTime<Utc>>,
}

fn check_date(d: &str) -> Result<NaiveDate, String> {
    NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| format!("\"{d}\" isn't a date"))
}

fn clean(s: Option<String>) -> Option<String> {
    s.map(|x| x.trim().to_string()).filter(|x| !x.is_empty())
}

pub fn validate_todo(mut t: Todo, timeline: &[TimelineItem]) -> Result<Todo, String> {
    t.title = t.title.trim().to_string();
    if t.title.is_empty() {
        return Err("Give the To-Do a title".into());
    }
    t.due = clean(t.due);
    if let Some(d) = &t.due {
        check_date(d)?;
    }
    t.assignee = clean(t.assignee);
    t.notes = clean(t.notes);
    t.project = clean(t.project);
    t.timeline_id = clean(t.timeline_id);
    if let Some(tid) = &t.timeline_id {
        if !timeline.iter().any(|i| &i.id == tid) {
            return Err("That Timeline item isn't in this group".into());
        }
    }
    t.steps.retain(|s| !s.title.trim().is_empty());
    for s in &mut t.steps {
        s.title = s.title.trim().to_string();
        s.action = clean(s.action.take());
        if let Some(a) = &s.action {
            if !STEP_ACTIONS.contains(&a.as_str()) && !a.starts_with("https://") {
                return Err(format!("Unknown step link \"{a}\""));
            }
        }
    }
    if t.id.is_empty() {
        t.id = uuid::Uuid::new_v4().to_string();
    }
    t.updated_at = Some(Utc::now());
    Ok(t)
}

pub fn validate_item(mut i: TimelineItem) -> Result<TimelineItem, String> {
    i.title = i.title.trim().to_string();
    if i.title.is_empty() {
        return Err("Give it a title".into());
    }
    if !["event", "campaign", "date"].contains(&i.kind.as_str()) {
        return Err("Pick event, campaign or important date".into());
    }
    let start = check_date(&i.start)?;
    i.end = clean(i.end);
    if let Some(e) = &i.end {
        if check_date(e)? < start {
            return Err("The end date is before the start".into());
        }
    }
    i.notes = clean(i.notes);
    i.project = clean(i.project);
    if i.id.is_empty() {
        i.id = uuid::Uuid::new_v4().to_string();
    }
    i.updated_at = Some(Utc::now());
    Ok(i)
}

fn upsert<T: Clone, F: Fn(&T) -> &str>(list: &mut Vec<T>, item: T, id: F) {
    let key = id(&item).to_string();
    match list.iter_mut().find(|x| id(x) == key) {
        Some(x) => *x = item,
        None => list.push(item),
    }
}

fn group_exists(state: &AppState, group_id: &str) -> Result<(), String> {
    state.store.get(group_id).map(|_| ())
}

#[tauri::command(async)]
pub fn list_todos(state: State<AppState>, group_id: String) -> Result<Vec<Todo>, String> {
    group_exists(&state, &group_id)?;
    Ok(state.store.read_cache(&group_id, TODOS).unwrap_or_default())
}

#[tauri::command(async)]
pub fn save_todo(state: State<AppState>, group_id: String, todo: Todo) -> Result<Todo, String> {
    group_exists(&state, &group_id)?;
    let timeline: Vec<TimelineItem> = state.store.read_cache(&group_id, TIMELINE).unwrap_or_default();
    let todo = validate_todo(todo, &timeline)?;
    let mut list: Vec<Todo> = state.store.read_cache(&group_id, TODOS).unwrap_or_default();
    upsert(&mut list, todo.clone(), |t| &t.id);
    if todo.done {
        crate::reminders::ticked_here(&state.store, &group_id, &todo.id);
    }
    state.store.write_cache(&group_id, TODOS, &list)?;
    Ok(todo)
}

#[tauri::command(async)]
pub fn delete_todo(state: State<AppState>, group_id: String, todo_id: String) -> Result<(), String> {
    group_exists(&state, &group_id)?;
    let list: Vec<Todo> = state.store.read_cache(&group_id, TODOS).unwrap_or_default();
    let list: Vec<Todo> = list.into_iter().filter(|t| t.id != todo_id).collect();
    state.store.write_cache(&group_id, TODOS, &list)?;
    crate::caldav::note_deleted(&state.store, &group_id, "todo", &todo_id);
    Ok(())
}

#[tauri::command(async)]
pub fn list_timeline(state: State<AppState>, group_id: String) -> Result<Vec<TimelineItem>, String> {
    group_exists(&state, &group_id)?;
    let mut list: Vec<TimelineItem> = state.store.read_cache(&group_id, TIMELINE).unwrap_or_default();
    list.sort_by(|a, b| a.start.cmp(&b.start));
    Ok(list)
}

#[tauri::command(async)]
pub fn save_timeline_item(state: State<AppState>, group_id: String, item: TimelineItem) -> Result<TimelineItem, String> {
    group_exists(&state, &group_id)?;
    let item = validate_item(item)?;
    let mut list: Vec<TimelineItem> = state.store.read_cache(&group_id, TIMELINE).unwrap_or_default();
    upsert(&mut list, item.clone(), |t| &t.id);
    state.store.write_cache(&group_id, TIMELINE, &list)?;
    Ok(item)
}

/// Remembers which scheduled post was made from a To-Do or Timeline item.
#[tauri::command(async)]
pub fn link_post(state: State<AppState>, group_id: String, kind: String, item_id: String, post_id: String, post_at: String) -> Result<(), String> {
    group_exists(&state, &group_id)?;
    let now = Some(Utc::now());
    match kind.as_str() {
        "todo" => {
            let mut list: Vec<Todo> = state.store.read_cache(&group_id, TODOS).unwrap_or_default();
            let t = list.iter_mut().find(|t| t.id == item_id).ok_or("That To-Do is gone")?;
            t.post_id = Some(post_id);
            t.post_at = Some(post_at);
            t.updated_at = now;
            state.store.write_cache(&group_id, TODOS, &list)
        }
        "timeline" => {
            let mut list: Vec<TimelineItem> = state.store.read_cache(&group_id, TIMELINE).unwrap_or_default();
            let i = list.iter_mut().find(|i| i.id == item_id).ok_or("That Timeline item is gone")?;
            i.post_id = Some(post_id);
            i.post_at = Some(post_at);
            i.updated_at = now;
            state.store.write_cache(&group_id, TIMELINE, &list)
        }
        _ => Err("Unknown item".into()),
    }
}

/// Ticks off To-Dos whose post has gone live. Returns how many changed.
pub fn tick_published(todos: &mut [Todo], posts: &[crate::postiz::Post]) -> usize {
    let mut n = 0;
    for t in todos.iter_mut().filter(|t| !t.done) {
        let live = t.post_id.as_deref().is_some_and(|id| posts.iter().any(|p| p.id == id && p.state == "PUBLISHED"));
        if live {
            t.done = true;
            t.updated_at = Some(Utc::now());
            n += 1;
        }
    }
    n
}

pub fn tick_published_in_store(store: &crate::groups::GroupStore, group_id: &str, posts: &[crate::postiz::Post]) {
    let mut todos: Vec<Todo> = store.read_cache(group_id, TODOS).unwrap_or_default();
    if tick_published(&mut todos, posts) > 0 {
        let _ = store.write_cache(group_id, TODOS, &todos);
    }
}

/// Deletes a Timeline item; its To-Dos are kept and just unlinked.
#[tauri::command(async)]
pub fn delete_timeline_item(state: State<AppState>, group_id: String, item_id: String) -> Result<(), String> {
    group_exists(&state, &group_id)?;
    let list: Vec<TimelineItem> = state.store.read_cache(&group_id, TIMELINE).unwrap_or_default();
    let list: Vec<TimelineItem> = list.into_iter().filter(|t| t.id != item_id).collect();
    state.store.write_cache(&group_id, TIMELINE, &list)?;
    crate::caldav::note_deleted(&state.store, &group_id, "timeline", &item_id);
    let mut todos: Vec<Todo> = state.store.read_cache(&group_id, TODOS).unwrap_or_default();
    for t in &mut todos {
        if t.timeline_id.as_deref() == Some(&item_id) {
            t.timeline_id = None;
            t.updated_at = Some(Utc::now());
        }
    }
    state.store.write_cache(&group_id, TODOS, &todos)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo(title: &str) -> Todo {
        Todo { id: String::new(), title: title.into(), done: false, due: None, assignee: None, notes: None, steps: vec![], timeline_id: None, post_id: None, post_at: None, project: None, updated_at: None }
    }

    fn post(id: &str, state: &str) -> crate::postiz::Post {
        serde_json::from_value(serde_json::json!({ "id": id, "publishDate": "2026-12-12T12:00:00Z", "state": state, "integration": { "id": "i1" } })).unwrap()
    }

    #[test]
    fn todo_ticks_when_its_post_goes_live() {
        let mut list = vec![
            Todo { post_id: Some("p1".into()), ..todo("Posted") },
            Todo { post_id: Some("p2".into()), ..todo("Still queued") },
            todo("No post"),
        ];
        let n = tick_published(&mut list, &[post("p1", "PUBLISHED"), post("p2", "QUEUE")]);
        assert_eq!(n, 1);
        assert!(list[0].done && list[0].updated_at.is_some());
        assert!(!list[1].done && !list[2].done);
        // already done: nothing changes
        assert_eq!(tick_published(&mut list, &[post("p1", "PUBLISHED")]), 0);
    }
    fn item(kind: &str, start: &str, end: Option<&str>) -> TimelineItem {
        TimelineItem { id: String::new(), title: "Launch".into(), kind: kind.into(), start: start.into(), end: end.map(Into::into), notes: None, post_id: None, post_at: None, project: None, updated_at: None }
    }

    #[test]
    fn todo_gets_id_and_cleans_steps() {
        let mut t = todo("  Film teaser ");
        t.steps = vec![
            TodoStep { title: "Upload".into(), done: false, action: Some("new-post".into()) },
            TodoStep { title: "  ".into(), done: false, action: None },
        ];
        let t = validate_todo(t, &[]).unwrap();
        assert_eq!(t.title, "Film teaser");
        assert!(!t.id.is_empty());
        assert_eq!(t.steps.len(), 1);
    }

    #[test]
    fn todo_rejects_bad_input() {
        assert!(validate_todo(todo(""), &[]).is_err());
        let mut t = todo("x");
        t.due = Some("31/12/2026".into());
        assert!(validate_todo(t, &[]).is_err());
        let mut t = todo("x");
        t.steps = vec![TodoStep { title: "s".into(), done: false, action: Some("javascript:alert(1)".into()) }];
        assert!(validate_todo(t, &[]).is_err());
        let mut t = todo("x");
        t.timeline_id = Some("not-in-this-group".into());
        assert!(validate_todo(t, &[]).is_err());
    }

    #[test]
    fn timeline_checks_kind_and_dates() {
        assert!(validate_item(item("campaign", "2026-12-01", Some("2026-12-14"))).is_ok());
        assert!(validate_item(item("party", "2026-12-01", None)).is_err());
        assert!(validate_item(item("event", "2026-12-10", Some("2026-12-01"))).is_err());
    }
}
