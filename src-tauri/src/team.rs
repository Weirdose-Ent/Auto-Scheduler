//! A group's people (each with a colour) and projects. Kept as readable JSON in
//! the group's folder (`team.json`) and shared with everyone in the group as a
//! property on the group's To-Do calendar, newest copy wins.

use crate::commands::AppState;
use crate::groups::GroupStore;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

pub const TEAM: &str = "team.json";

/// Colours a person can have. The app turns each into its light and dark shade.
pub const COLOURS: [&str; 9] = ["blue", "pink", "red", "orange", "amber", "green", "teal", "purple", "grey"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub color: String,
    /// Their shared-calendar username, so reminders know which To-Dos are theirs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login: Option<String>,
    /// The email they sign in to the phone site with. Only people listed here
    /// can open this group on view.weirdose.com (see `viewer_emails`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

impl Person {
    /// Is this the person signed in with `login`?
    pub fn is(&self, login: &str) -> bool {
        let l = login.trim();
        self.login.as_deref().is_some_and(|x| x.trim().eq_ignore_ascii_case(l)) || self.name.eq_ignore_ascii_case(l) || self.id.eq_ignore_ascii_case(l)
    }
}

impl Team {
    /// The person a To-Do's "who" points at: their id, or a name typed before people had colours.
    pub fn person(&self, who: &str) -> Option<&Person> {
        let w = who.trim();
        self.people.iter().find(|p| p.id == w || p.name.eq_ignore_ascii_case(w))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// Finished projects drop out of the pickers but keep their posts and To-Dos.
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    #[serde(default)]
    pub people: Vec<Person>,
    #[serde(default)]
    pub projects: Vec<Project>,
    /// Postiz post id -> project id, for posts that aren't made from a To-Do or Timeline item.
    #[serde(default)]
    pub post_projects: BTreeMap<String, String>,
    /// Secret part of the group's "Add to my calendar" link (see feed.rs). None until someone makes the link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed_token: Option<String>,
    #[serde(default)]
    pub updated_at: Option<DateTime<Utc>>,
}

/// The starting team (Leon blue, Jem pink, James red). Fixed ids, so two
/// computers that start at the same time agree.
pub fn starter() -> Team {
    let p = |id: &str, name: &str, color: &str, login: &str| Person { id: id.into(), name: name.into(), color: color.into(), login: Some(login.into()), email: None };
    Team {
        people: vec![p("leon", "Leon", "blue", "Leon"), p("jem", "Jem", "pink", "JemW"), p("james", "James", "red", "JamesSkip")],
        ..Default::default()
    }
}

fn slug(name: &str, taken: &BTreeSet<String>) -> String {
    let base: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let base = if base.is_empty() { "item".to_string() } else { base };
    let mut id = base.clone();
    let mut n = 2;
    while taken.contains(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

pub fn validate(mut t: Team) -> Result<Team, String> {
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    t.people.retain(|p| !p.name.trim().is_empty());
    for p in &mut t.people {
        p.name = p.name.trim().to_string();
        if !names.insert(p.name.to_lowercase()) {
            return Err(format!("There are two people called {}", p.name));
        }
        if !COLOURS.contains(&p.color.as_str()) {
            return Err(format!("\"{}\" isn't one of the colours", p.color));
        }
        p.id = p.id.trim().to_string();
        if p.id.is_empty() || ids.contains(&p.id) {
            p.id = slug(&p.name, &ids);
        }
        ids.insert(p.id.clone());
        p.login = p.login.take().map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
        p.email = p.email.take().map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty());
        if let Some(e) = &p.email {
            if !looks_like_email(e) {
                return Err(format!("\"{e}\" doesn't look like an email address"));
            }
        }
    }
    let mut pids = BTreeSet::new();
    let mut pnames = BTreeSet::new();
    t.projects.retain(|p| !p.name.trim().is_empty());
    for p in &mut t.projects {
        p.name = p.name.trim().to_string();
        if !pnames.insert(p.name.to_lowercase()) {
            return Err(format!("There are two projects called {}", p.name));
        }
        p.id = p.id.trim().to_string();
        if p.id.is_empty() || pids.contains(&p.id) {
            p.id = slug(&p.name, &pids);
        }
        pids.insert(p.id.clone());
    }
    t.post_projects.retain(|_, v| pids.contains(v));
    Ok(t)
}

/// A plain check: one @, something before it, a dot after it, no spaces.
pub fn looks_like_email(e: &str) -> bool {
    let mut parts = e.split('@');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(user), Some(domain), None) => {
            !user.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.') && !e.chars().any(char::is_whitespace)
        }
        _ => false,
    }
}

/// Everyone in the team who may open this group on the phone site, in lower case.
pub fn viewer_emails(team: &Team) -> Vec<String> {
    let mut out: Vec<String> = team.people.iter().filter_map(|p| p.email.clone()).filter(|e| looks_like_email(e)).map(|e| e.to_lowercase()).collect();
    out.sort();
    out.dedup();
    out
}

/// Writes the team file as indented JSON, so it can be read and edited by hand.
pub fn write(store: &GroupStore, group_id: &str, team: &Team) -> Result<(), String> {
    let dir = store.group_dir(group_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(team).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(TEAM), json).map_err(|e| e.to_string())
}

/// The group's team. A first look writes the starter team. A file edited by
/// hand since the app last saved it counts as the newest copy.
pub fn read(store: &GroupStore, group_id: &str) -> Team {
    let path = store.group_dir(group_id).join(TEAM);
    match store.read_cache::<Team>(group_id, TEAM) {
        Some(mut t) => {
            let modified: Option<DateTime<Utc>> = std::fs::metadata(&path).and_then(|m| m.modified()).ok().map(Into::into);
            if let (Some(m), Some(u)) = (modified, t.updated_at) {
                if m > u + chrono::Duration::seconds(2) {
                    t.updated_at = Some(m);
                }
            }
            t
        }
        None => {
            let t = starter();
            let _ = write(store, group_id, &t);
            t
        }
    }
}

/// Which copy to keep when syncing: the newer one; ours if neither has a date.
pub fn newer(local: Team, remote: Option<Team>) -> (Team, bool) {
    match remote {
        Some(r) if r.updated_at > local.updated_at => (r, false),
        Some(r) if r == local => (local, false),
        _ => (local, true),
    }
}

#[tauri::command(async)]
pub fn get_team(state: State<AppState>, group_id: String) -> Result<Team, String> {
    state.store.get(&group_id)?;
    Ok(read(&state.store, &group_id))
}

#[tauri::command(async)]
pub fn save_team(state: State<AppState>, group_id: String, team: Team) -> Result<Team, String> {
    state.store.get(&group_id)?;
    let mut team = validate(team)?;
    team.updated_at = Some(Utc::now());
    write(&state.store, &group_id, &team)?;
    Ok(team)
}

/// Keeps a post's project when an edit or retry gives it a new id.
pub fn move_post_project(store: &GroupStore, group_id: &str, from: &str, to: &str) -> Result<(), String> {
    let mut team = read(store, group_id);
    let Some(project) = team.post_projects.remove(from) else { return Ok(()) };
    team.post_projects.insert(to.to_string(), project);
    team.updated_at = Some(Utc::now());
    write(store, group_id, &team)
}

/// Puts a post in a project (or takes it out with None).
#[tauri::command(async)]
pub fn set_post_project(state: State<AppState>, group_id: String, post_ids: Vec<String>, project_id: Option<String>) -> Result<Team, String> {
    state.store.get(&group_id)?;
    let mut team = read(&state.store, &group_id);
    if let Some(p) = &project_id {
        if !team.projects.iter().any(|x| &x.id == p) {
            return Err("That project isn't in this group".into());
        }
    }
    for id in post_ids {
        match &project_id {
            Some(p) => team.post_projects.insert(id, p.clone()),
            None => team.post_projects.remove(&id),
        };
    }
    team.updated_at = Some(Utc::now());
    write(&state.store, &group_id, &team)?;
    Ok(team)
}

/// The group's "Add to my calendar" link, made the first time it's asked for.
/// `reset` swaps in a new secret, so the old link stops working at the next publish.
#[tauri::command(async)]
pub fn calendar_link(state: State<AppState>, group_id: String, reset: bool) -> Result<String, String> {
    state.store.get(&group_id)?;
    let mut team = read(&state.store, &group_id);
    if reset || team.feed_token.as_deref().and_then(crate::feed::feed_key).is_none() {
        team.feed_token = Some(crate::feed::new_token());
        team.updated_at = Some(Utc::now());
        write(&state.store, &group_id, &team)?;
    }
    let key = team.feed_token.as_deref().and_then(crate::feed::feed_key).ok_or("Couldn't make the link")?;
    Ok(format!("{}/{key}", crate::publish::SITE_URL))
}

/// Where the team file lives, for "Show the team file".
#[tauri::command(async)]
pub fn team_file(state: State<AppState>, group_id: String) -> Result<String, String> {
    state.store.get(&group_id)?;
    read(&state.store, &group_id);
    Ok(state.store.group_dir(&group_id).join(TEAM).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_team_has_the_agreed_colours() {
        let t = starter();
        let c: Vec<(&str, &str)> = t.people.iter().map(|p| (p.name.as_str(), p.color.as_str())).collect();
        assert_eq!(c, [("Leon", "blue"), ("Jem", "pink"), ("James", "red")]);
        assert!(validate(t).is_ok());
    }

    #[test]
    fn validate_fills_ids_and_rejects_bad_input() {
        let t = Team {
            people: vec![Person { id: "".into(), name: " Abel ".into(), color: "green".into(), login: None, email: None }, Person { id: "".into(), name: "  ".into(), color: "x".into(), login: None, email: None }],
            projects: vec![Project { id: "".into(), name: "Winter Drop!".into(), archived: false }],
            post_projects: [("p1".to_string(), "winter-drop".to_string()), ("p2".to_string(), "gone".to_string())].into(),
            feed_token: None,
            updated_at: None,
        };
        let t = validate(t).unwrap();
        assert_eq!(t.people.len(), 1);
        assert_eq!(t.people[0].id, "abel");
        assert_eq!(t.people[0].name, "Abel");
        assert_eq!(t.projects[0].id, "winter-drop");
        assert_eq!(t.post_projects.len(), 1, "links to projects that don't exist are dropped");

        let twice = Team { people: vec![Person { id: "a".into(), name: "Jo".into(), color: "red".into(), login: None, email: None }, Person { id: "b".into(), name: "jo".into(), color: "blue".into(), login: None, email: None }], ..Default::default() };
        assert!(validate(twice).is_err());
        let colour = Team { people: vec![Person { id: "a".into(), name: "Jo".into(), color: "#ff0000".into(), login: None, email: None }], ..Default::default() };
        assert!(validate(colour).is_err());
    }

    #[test]
    fn emails_are_checked_and_listed_for_the_phone_site() {
        let person = |name: &str, email: Option<&str>| Person { id: "".into(), name: name.into(), color: "red".into(), login: None, email: email.map(Into::into) };
        let t = validate(Team { people: vec![person("Jo", Some(" Jo@Example.COM ")), person("Sam", None), person("Al", Some(""))], ..Default::default() }).unwrap();
        assert_eq!(t.people[0].email.as_deref(), Some("jo@example.com"));
        assert_eq!(t.people[2].email, None);
        assert_eq!(viewer_emails(&t), vec!["jo@example.com".to_string()]);
        for bad in ["jo", "jo@", "@x.com", "jo@x", "a@b@c.com", "jo bloggs@x.com"] {
            assert!(validate(Team { people: vec![person("Jo", Some(bad))], ..Default::default() }).is_err(), "{bad}");
        }
        // Someone with an email but nothing else still counts; an old team file without emails gives nobody.
        assert!(viewer_emails(&starter()).is_empty());
    }

    #[test]
    fn newest_copy_wins() {
        let mut old = starter();
        old.updated_at = Some(Utc::now() - chrono::Duration::hours(1));
        let mut new = starter();
        new.people[1].color = "purple".into();
        new.updated_at = Some(Utc::now());
        let (kept, push) = newer(old.clone(), Some(new.clone()));
        assert_eq!(kept, new);
        assert!(!push);
        let (kept, push) = newer(new.clone(), Some(old));
        assert_eq!(kept, new);
        assert!(push);
        let (_, push) = newer(new.clone(), None);
        assert!(push, "nothing on the server yet: send ours");
        let (_, push) = newer(new.clone(), Some(new));
        assert!(!push, "same copy: nothing to send");
    }
}
