//! Desktop notifications: To-Dos due today or overdue (P5 `reminders`) and
//! accounts whose sign-in runs out soon (requirement 11: 7 days before and on
//! the day). Each reminder is shown at most once a day, and the list of what was
//! shown is kept per group so groups never mix.

use crate::groups::{Group, GroupStore};
use crate::planner::Todo;
use crate::postiz::Integration;
use crate::reauth;
use crate::team::Team;
use chrono::{DateTime, Local, NaiveDate, Utc};
use std::collections::{BTreeMap, BTreeSet};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

const SHOWN: &str = "reminders-shown.json";

#[derive(Debug, PartialEq)]
pub struct Reminder {
    pub key: String,
    pub title: String,
    pub body: String,
}

/// Is this To-Do for the person using this computer? Unassigned ones are for everyone.
fn for_me(todo: &Todo, me: Option<&str>, team: &Team) -> bool {
    match (todo.assignee.as_deref().map(str::trim).filter(|a| !a.is_empty()), me) {
        (Some(a), Some(me)) => a.eq_ignore_ascii_case(me.trim()) || team.person(a).is_some_and(|p| p.is(me)),
        _ => true,
    }
}

pub fn todo_reminders(group: &Group, todos: &[Todo], team: &Team, today: NaiveDate) -> Vec<Reminder> {
    let me = group.calendar_user.as_deref();
    let mut due_today = vec![];
    let mut overdue = vec![];
    for t in todos.iter().filter(|t| !t.done && for_me(t, me, team)) {
        let Some(d) = t.due.as_deref().and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) else { continue };
        if d == today {
            due_today.push(t.title.clone());
        } else if d < today {
            overdue.push(t.title.clone());
        }
    }
    let mut out = vec![];
    let list = |v: &[String]| {
        let mut s = v.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
        if v.len() > 3 {
            s.push_str(&format!(" and {} more", v.len() - 3));
        }
        s
    };
    if !due_today.is_empty() {
        out.push(Reminder {
            key: format!("todo-today:{today}"),
            title: format!("{}: {} To-Do{} due today", group.name, due_today.len(), if due_today.len() == 1 { "" } else { "s" }),
            body: list(&due_today),
        });
    }
    if !overdue.is_empty() {
        out.push(Reminder {
            key: format!("todo-overdue:{today}"),
            title: format!("{}: {} overdue To-Do{}", group.name, overdue.len(), if overdue.len() == 1 { "" } else { "s" }),
            body: list(&overdue),
        });
    }
    out
}

pub fn reauth_reminders(group: &Group, accounts: &[Integration], seen: &BTreeMap<String, DateTime<Utc>>, now: DateTime<Utc>) -> Vec<Reminder> {
    let today = now.date_naive();
    reauth::assess(accounts, seen, now)
        .into_iter()
        .filter_map(|i| {
            let platform = &i.platform;
            match (i.status.as_str(), i.days_left) {
                ("expired", _) => Some(Reminder {
                    key: format!("reauth-expired:{}:{today}", i.account_id),
                    title: format!("{}: reconnect {}", group.name, i.name),
                    body: format!("The {platform} sign-in has run out. Statistics are paused until it's reconnected in Postiz."),
                }),
                ("soon", Some(d)) if d == reauth::WARN_DAYS || d == 0 => Some(Reminder {
                    key: format!("reauth-{d}:{}:{}", i.account_id, i.due.clone().unwrap_or_default()),
                    title: format!("{}: {} needs reconnecting {}", group.name, i.name, if d == 0 { "today".into() } else { format!("in {d} days") }),
                    body: format!("Reconnect the {platform} account in Postiz, then press \"Reconnected\" in the app."),
                }),
                _ => None,
            }
        })
        .collect()
}

/// Works out what to show for one group and drops anything already shown.
fn pending(store: &GroupStore, group: &Group, now: DateTime<Utc>) -> Vec<Reminder> {
    let todos: Vec<Todo> = store.read_cache(&group.id, "todos.json").unwrap_or_default();
    let accounts: Vec<Integration> = store.read_cache(&group.id, "accounts.json").unwrap_or_default();
    let seen: BTreeMap<String, DateTime<Utc>> = store.read_cache(&group.id, reauth::SEEN).unwrap_or_default();
    let shown: BTreeSet<String> = store.read_cache(&group.id, SHOWN).unwrap_or_default();
    let team: Team = store.read_cache(&group.id, crate::team::TEAM).unwrap_or_default();
    let mut all = todo_reminders(group, &todos, &team, now.with_timezone(&Local).date_naive());
    all.extend(reauth_reminders(group, &accounts, &seen, now));
    all.into_iter().filter(|r| !shown.contains(&r.key)).collect()
}

fn mark_shown(store: &GroupStore, group: &Group, keys: &[String], now: DateTime<Utc>) {
    let mut shown: BTreeSet<String> = store.read_cache(&group.id, SHOWN).unwrap_or_default();
    shown.extend(keys.iter().cloned());
    // Forget keys older than two weeks so the file stays small.
    let cutoff = (now - chrono::Duration::days(14)).date_naive().to_string();
    shown.retain(|k| k.rsplit(':').next().map_or(true, |d| d.len() != 10 || d >= cutoff.as_str()));
    let _ = store.write_cache(&group.id, SHOWN, &shown);
}

/// Checks a minute after launch and then every 30 minutes.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        loop {
            let state = app.state::<crate::commands::AppState>();
            let now = Utc::now();
            for g in state.store.list() {
                let due = pending(&state.store, &g, now);
                if due.is_empty() {
                    continue;
                }
                for r in &due {
                    let _ = app.notification().builder().title(&r.title).body(&r.body).show();
                }
                mark_shown(&state.store, &g, &due.iter().map(|r| r.key.clone()).collect::<Vec<_>>(), now);
            }
            tokio::time::sleep(std::time::Duration::from_secs(30 * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(user: Option<&str>) -> Group {
        Group {
            id: "g".into(),
            name: "Tiahana".into(),
            server: "https://postiz.example".into(),
            customer_id: None,
            calendar_url: None,
            calendar_user: user.map(Into::into),
            calendar_prefix: None,
        }
    }

    fn todo(title: &str, due: &str, assignee: Option<&str>, done: bool) -> Todo {
        Todo {
            id: title.into(),
            title: title.into(),
            done,
            due: Some(due.into()),
            assignee: assignee.map(Into::into),
            notes: None,
            steps: vec![],
            timeline_id: None,
            post_id: None,
            post_at: None,
            project: None,
            updated_at: None,
        }
    }

    #[test]
    fn todo_reminders_group_due_and_overdue_for_me_only() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
        let todos = vec![
            todo("Film intro", "2026-12-10", None, false),
            todo("Edit vlog", "2026-12-08", Some("leon"), false),
            todo("Someone else's", "2026-12-08", Some("Sam"), false),
            todo("Done already", "2026-12-01", None, true),
            todo("Later", "2026-12-20", None, false),
        ];
        let none = Team::default();
        let r = todo_reminders(&group(Some("Leon")), &todos, &none, today);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].title, "Tiahana: 1 To-Do due today");
        assert_eq!(r[0].body, "Film intro");
        assert_eq!(r[1].title, "Tiahana: 1 overdue To-Do");
        assert_eq!(r[1].body, "Edit vlog");
        // No login set: everything counts.
        assert_eq!(todo_reminders(&group(None), &todos, &none, today)[1].title, "Tiahana: 2 overdue To-Dos");
        // Picked from the team: "jem" is the person who signs in as JemW.
        let team = crate::team::starter();
        let jems = vec![todo("Jem's edit", "2026-12-10", Some("jem"), false), todo("James's mix", "2026-12-10", Some("james"), false)];
        let r = todo_reminders(&group(Some("JemW")), &jems, &team, today);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].body, "Jem's edit");
    }

    #[test]
    fn reauth_reminders_on_day_seven_and_when_lapsed() {
        let now = Utc::now();
        let mk = |id: &str, refresh: bool| Integration {
            id: id.into(),
            name: id.into(),
            identifier: "youtube".into(),
            picture: None,
            disabled: false,
            profile: None,
            refresh_needed: refresh,
        };
        let accounts = vec![mk("a", false), mk("b", false), mk("c", true)];
        let mut seen = BTreeMap::new();
        seen.insert("a".to_string(), now - chrono::Duration::days(23)); // 7 days left
        seen.insert("b".to_string(), now - chrono::Duration::days(10)); // 20 left
        let r = reauth_reminders(&group(None), &accounts, &seen, now);
        let keys: Vec<_> = r.iter().map(|r| r.key.split(':').next().unwrap().to_string()).collect();
        assert_eq!(keys, vec!["reauth-7", "reauth-expired"]);
    }
}
