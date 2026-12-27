//! Groups hosted by Daily Dose (see hosted/README.md): one person hosts a group,
//! others join with a code, and nobody sees Postiz or a calendar address.
//!
//! Off unless the app is built with DAILY_DOSE_HOSTED_URL, so the team's own
//! app is unchanged. A hosted group is saved like any other: its address is the
//! gateway, and its "API key" and calendar password are this person's own token.

use crate::commands::AppState;
use crate::groups::{self, Group};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

pub const HOSTED_URL: Option<&str> = option_env!("DAILY_DOSE_HOSTED_URL");

/// Is this group one that Daily Dose hosts?
pub fn is_hosted(server: &str) -> bool {
    HOSTED_URL.is_some_and(|u| !u.is_empty() && server.trim_end_matches('/') == u.trim_end_matches('/'))
}

#[derive(Deserialize)]
struct Named {
    name: String,
}
#[derive(Deserialize)]
struct Calendar {
    url: String,
    prefix: String,
    user: String,
}
/// What the gateway answers when a group is hosted or joined.
#[derive(Deserialize)]
struct Setup {
    server: String,
    token: String,
    group: Named,
    calendar: Calendar,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: String,
    pub name: String,
    pub role: String,
    #[serde(default)]
    pub joined_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostedGroup {
    pub me: Person,
    pub people: Vec<Person>,
}

async fn call(base: &str, method: reqwest::Method, path: &str, token: Option<&str>, body: Option<Value>) -> Result<Value, String> {
    let mut req = reqwest::Client::new()
        .request(method, format!("{}{path}", base.trim_end_matches('/')))
        .timeout(std::time::Duration::from_secs(30));
    if let Some(t) = token {
        req = req.header("Authorization", t);
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let res = req.send().await.map_err(|_| "Can't reach Daily Dose. Check your internet connection and try again.".to_string())?;
    let ok = res.status().is_success();
    let value: Value = res.json().await.unwrap_or(Value::Null);
    if ok {
        return Ok(value);
    }
    // The gateway writes its errors for people to read.
    Err(value.get("error").and_then(Value::as_str).unwrap_or("Something went wrong. Try again in a few minutes.").to_string())
}

/// The group to save for a gateway answer. The token only ever goes to the
/// gateway this app was built for, whatever address the answer gives.
fn to_group(s: &Setup, base: &str, existing: &[Group]) -> Result<Group, String> {
    let base = base.trim_end_matches('/');
    if s.server.trim_end_matches('/') != base || !s.calendar.url.starts_with(&format!("{base}/cal/")) {
        return Err("Daily Dose sent an unexpected address, so nothing was saved.".into());
    }
    // Joining again (a new invite after losing a login) updates the group instead of adding a copy.
    let id = existing.iter().find(|g| g.calendar_url.as_deref() == Some(s.calendar.url.as_str())).map(|g| g.id.clone());
    Ok(Group {
        id: id.unwrap_or_default(),
        name: s.group.name.clone(),
        server: base.to_string(),
        customer_id: None,
        calendar_url: Some(s.calendar.url.clone()),
        calendar_user: Some(s.calendar.user.clone()),
        calendar_prefix: Some(s.calendar.prefix.clone()),
    })
}

async fn start(state: &AppState, path: &str, body: Value) -> Result<Group, String> {
    let base = HOSTED_URL.filter(|u| !u.is_empty()).ok_or("This version of Daily Dose can't host groups.")?;
    let answer = call(base, reqwest::Method::POST, path, None, Some(body)).await?;
    let setup: Setup = serde_json::from_value(answer).map_err(|_| "Daily Dose sent an answer this version can't read. Update the app.".to_string())?;
    let group = state.store.save(to_group(&setup, base, &state.store.list())?)?;
    groups::set_api_key(&group.id, &setup.token)?;
    groups::set_calendar_password(&group.id, &setup.token)?;
    Ok(group)
}

fn login(state: &AppState, group_id: &str) -> Result<(String, String), String> {
    let g = state.store.get(group_id)?;
    if !is_hosted(&g.server) {
        return Err("This group isn't hosted by Daily Dose.".into());
    }
    Ok((g.server, groups::get_api_key(group_id)?))
}

/// The gateway's address, or nothing when this build has no hosted groups.
#[tauri::command]
pub fn hosted_url() -> Option<String> {
    HOSTED_URL.map(|u| u.trim_end_matches('/').to_string()).filter(|u| !u.is_empty())
}

#[tauri::command]
pub async fn hosted_host(state: State<'_, AppState>, code: String, group_name: String, name: String, email: String) -> Result<Group, String> {
    start(&state, "/v1/groups", json!({ "code": code, "groupName": group_name, "name": name, "email": email })).await
}

#[tauri::command]
pub async fn hosted_join(state: State<'_, AppState>, code: String, name: String) -> Result<Group, String> {
    start(&state, "/v1/join", json!({ "code": code, "name": name })).await
}

#[tauri::command]
pub async fn hosted_group(state: State<'_, AppState>, group_id: String) -> Result<HostedGroup, String> {
    let (base, token) = login(&state, &group_id)?;
    let me = call(&base, reqwest::Method::GET, "/v1/me", Some(&token), None).await?;
    let people = call(&base, reqwest::Method::GET, "/v1/people", Some(&token), None).await?;
    let bad = |_| "Daily Dose sent an answer this version can't read. Update the app.".to_string();
    Ok(HostedGroup {
        me: serde_json::from_value(me.get("person").cloned().unwrap_or(Value::Null)).map_err(bad)?,
        people: serde_json::from_value(people).map_err(bad)?,
    })
}

/// A one-time code for one person to join with.
#[tauri::command]
pub async fn hosted_invite(state: State<'_, AppState>, group_id: String) -> Result<String, String> {
    let (base, token) = login(&state, &group_id)?;
    let v = call(&base, reqwest::Method::POST, "/v1/invites", Some(&token), Some(json!({}))).await?;
    v.get("code").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "No invite came back. Try again.".into())
}

#[tauri::command]
pub async fn hosted_remove_person(state: State<'_, AppState>, group_id: String, person_id: String) -> Result<(), String> {
    let id = uuid::Uuid::parse_str(&person_id).map_err(|_| "Unknown person".to_string())?;
    let (base, token) = login(&state, &group_id)?;
    call(&base, reqwest::Method::DELETE, &format!("/v1/people/{id}"), Some(&token), None).await.map(|_| ())
}

/// The web page where the owner signs in to an account, to open in their browser.
#[tauri::command]
pub async fn hosted_connect(state: State<'_, AppState>, group_id: String, platform: String) -> Result<String, String> {
    let (base, token) = login(&state, &group_id)?;
    let v = call(&base, reqwest::Method::POST, "/v1/connect", Some(&token), Some(json!({ "platform": platform }))).await?;
    let url = v.get("url").and_then(Value::as_str).unwrap_or_default();
    if url.starts_with("https://") || crate::postiz::is_local(url) {
        return Ok(url.to_string());
    }
    Err("No sign-in page came back. Try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "https://api.example";
    fn setup(server: &str, cal: &str) -> Setup {
        serde_json::from_value(json!({
            "server": server, "token": "dd_x", "group": { "id": "g", "name": "Acme" },
            "person": { "id": "p", "name": "Sam", "role": "owner" },
            "calendar": { "url": cal, "prefix": "acme", "user": "p" }
        }))
        .unwrap()
    }

    #[test]
    fn saves_a_hosted_group_and_updates_it_on_rejoining() {
        let g = to_group(&setup(BASE, "https://api.example/cal/g"), "https://api.example/", &[]).unwrap();
        assert_eq!((g.id.as_str(), g.server.as_str(), g.name.as_str()), ("", BASE, "Acme"));
        assert_eq!(crate::caldav::collection_url(&g, "todo").unwrap(), "https://api.example/cal/g/acme-todo/");
        let saved = Group { id: "local".into(), ..g };
        assert_eq!(to_group(&setup(BASE, "https://api.example/cal/g"), BASE, &[saved.clone()]).unwrap().id, "local");
        assert_eq!(to_group(&setup(BASE, "https://api.example/cal/other"), BASE, &[saved]).unwrap().id, "");
    }

    #[test]
    fn the_token_never_goes_to_another_address() {
        assert!(to_group(&setup("https://evil.example", "https://api.example/cal/g"), BASE, &[]).is_err());
        assert!(to_group(&setup(BASE, "https://evil.example/cal/g"), BASE, &[]).is_err());
        assert!(to_group(&setup(BASE, "https://api.example.evil/cal/g"), BASE, &[]).is_err());
    }

    #[tokio::test]
    async fn shows_the_gateways_own_words_when_it_refuses() {
        let mut server = mockito::Server::new_async().await;
        server.mock("POST", "/v1/join").with_status(403).with_body(r#"{"error":"That invite isn't valid."}"#).create_async().await;
        server.mock("GET", "/v1/me").match_header("authorization", "dd_x").with_status(502).with_body("<html>").create_async().await;
        assert_eq!(call(&server.url(), reqwest::Method::POST, "/v1/join", None, Some(json!({}))).await.unwrap_err(), "That invite isn't valid.");
        assert!(call(&server.url(), reqwest::Method::GET, "/v1/me", Some("dd_x"), None).await.unwrap_err().starts_with("Something went wrong"));
    }

    /// Against a real gateway: DD_TEST_GATEWAY=<address> DD_TEST_CODE=<host code> cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn live_host_then_sync_and_read_posts() {
        let base = std::env::var("DD_TEST_GATEWAY").unwrap();
        let body = json!({ "code": std::env::var("DD_TEST_CODE").unwrap(), "groupName": "Live Test", "name": "Sam", "email": "sam@example.com" });
        let s: Setup = serde_json::from_value(call(&base, reqwest::Method::POST, "/v1/groups", None, Some(body)).await.unwrap()).unwrap();
        let mut g = to_group(&s, &base, &[]).unwrap();
        g.id = "live".into();
        let client = crate::postiz::PostizClient::new(&g.server, &s.token);
        assert!(client.is_connected().await.unwrap());
        assert!(client.integrations(None).await.unwrap().is_empty());
        let dir = tempfile::tempdir().unwrap();
        let store = groups::GroupStore::new(dir.path().into());
        let dav = crate::caldav::CalDav::new(g.calendar_user.as_deref().unwrap(), &s.token);
        let todo = crate::caldav::collection_url(&g, "todo").unwrap();
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VTODO\r\nUID:1\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:Hello\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        dav.list(&todo, "VTODO", "To-Do").await.unwrap();
        crate::caldav::sync_team(&dav, &store, &g).await.unwrap();
        dav.put(&format!("{todo}1.ics"), ics.into()).await.unwrap();
        let listed = dav.list(&todo, "VTODO", "To-Do").await.unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].0.starts_with("/cal/"), "links come back through the gateway: {}", listed[0].0);
        dav.delete(&format!("{todo}1.ics")).await.unwrap();
        assert!(dav.list(&todo, "VTODO", "To-Do").await.unwrap().is_empty());
    }
}
