//! Research Technologies: what's trending in short-form, what's working, hooks
//! and how-to guides. Claude researches and publishes it about once a day as a
//! property on `<calendar folder>/research/` on the team calendar server (see
//! `research/publish.py`), so no one's PC does the research. The app reads it
//! with the group's calendar login and keeps a copy so it opens instantly.

use crate::caldav::CalDav;
use crate::commands::AppState;
use crate::groups::{self, Group};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

const CACHE: &str = "research.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResearchState {
    /// The feed as Claude published it (shape in `research/README.md`), or None before the first fetch.
    pub feed: Option<Value>,
    pub checked_at: Option<DateTime<Utc>>,
    /// Why the last check didn't work; the saved copy is still shown.
    pub error: Option<String>,
    /// False when this group has no shared-calendar login, so there is nowhere to read from.
    #[serde(default)]
    pub enabled: bool,
}

pub fn research_url(group: &Group) -> Option<String> {
    let base = group.calendar_url.as_deref()?.trim_end_matches('/');
    group.calendar_user.as_ref()?;
    Some(format!("{base}/research/"))
}

/// A feed is only taken if it looks like one, so a half-written property never blanks the screen.
fn valid(v: &Value) -> bool {
    v.get("version").and_then(Value::as_u64) == Some(1) && v.get("entries").is_some_and(Value::is_array)
}

/// The saved copy, straight away.
#[tauri::command]
pub fn research_saved(state: State<'_, AppState>, group_id: String) -> Result<ResearchState, String> {
    let group = state.store.get(&group_id)?;
    let mut st: ResearchState = state.store.read_cache(&group_id, CACHE).unwrap_or_default();
    st.enabled = research_url(&group).is_some();
    Ok(st)
}

/// Fetches the latest feed and saves it. Keeps the old copy if the server can't be reached.
#[tauri::command]
pub async fn research_refresh(state: State<'_, AppState>, group_id: String) -> Result<ResearchState, String> {
    let group = state.store.get(&group_id)?;
    let mut st: ResearchState = state.store.read_cache(&group_id, CACHE).unwrap_or_default();
    let Some(url) = research_url(&group) else {
        st.enabled = false;
        return Ok(st);
    };
    st.enabled = true;
    let result = async {
        let user = group.calendar_user.clone().unwrap_or_default();
        let pass = groups::get_calendar_password(&group.id)?;
        CalDav::new(&user, &pass).get_prop(&url, "research").await
    }
    .await;
    match result {
        Ok(Some(json)) => match serde_json::from_str::<Value>(&json) {
            Ok(v) if valid(&v) => {
                st.feed = Some(v);
                st.error = None;
            }
            _ => st.error = Some("Today's research didn't come through properly; showing the last copy".into()),
        },
        Ok(None) => st.error = None,
        Err(e) => st.error = Some(e),
    }
    st.checked_at = Some(Utc::now());
    state.store.write_cache(&group_id, CACHE, &st)?;
    Ok(st)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_research_property() {
        let x = r#"<multistatus xmlns="DAV:" xmlns:ns5="https://weirdose.com/ns/autoscheduler"><response><href>/team/research/</href><propstat><prop><ns5:research>{"version":1,"entries":[{"title":"A &amp; B"}]}</ns5:research></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"#;
        let j = crate::caldav::our_prop(x, "research").unwrap();
        let v: Value = serde_json::from_str(&j).unwrap();
        assert!(valid(&v));
        assert_eq!(v["entries"][0]["title"], "A & B");
        let missing = r#"<multistatus xmlns="DAV:"><response><propstat><prop><ns5:research /></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>"#;
        assert_eq!(crate::caldav::our_prop(missing, "research"), None);
    }

    #[test]
    fn rejects_things_that_are_not_a_feed() {
        assert!(!valid(&serde_json::json!({"version": 2, "entries": []})));
        assert!(!valid(&serde_json::json!({"version": 1})));
    }
}
