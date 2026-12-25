//! Desktop notifications. They come from the app in the tray, with or without a window:
//! To-Dos due tomorrow, today or overdue (P5 `reminders`), To-Dos teammates finished, an
//! hour before the day's best time to post, new things on What's working, accounts whose
//! sign-in runs out soon (requirement 11: 7 days before and on the day), and posts that
//! failed to go out. Everything is on unless switched off in Settings → Notifications.
//! Each reminder is shown at most once a day, and the list of what was shown is kept per
//! group so groups never mix.

use crate::best_times;
use crate::commands::AppState;
use crate::groups::{Group, GroupStore};
use crate::planner::Todo;
use crate::postiz::{Integration, Post};
use crate::reauth;
use crate::team::Team;
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

const SHOWN: &str = "reminders-shown.json";
/// Ids of the finished To-Dos already known about, so only new ones are announced.
const DONE: &str = "todos-done-seen.json";
/// `updated` of the newest What's working someone here has seen or been told about.
const RESEARCH: &str = "research-told.json";
const SETTINGS: &str = "notifications.json";
/// Only a failed post is worth a noise outside these hours (this computer's time).
const AWAKE: std::ops::Range<u32> = 8..22;
/// "Due tomorrow" waits for the afternoon, so mornings are about today.
const TOMORROW_FROM: u32 = 16;

/// Which notifications this computer shows (Settings → Notifications). All on to start with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationSettings {
    /// The switch for all of them.
    pub on: bool,
    pub research: bool,
    pub todo_done: bool,
    pub todo_due: bool,
    pub best_time: bool,
    pub failed_posts: bool,
    pub accounts: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self { on: true, research: true, todo_done: true, todo_due: true, best_time: true, failed_posts: true, accounts: true }
    }
}

fn settings(store: &GroupStore) -> NotificationSettings {
    store.read_app_file(SETTINGS).unwrap_or_default()
}

#[tauri::command(async)]
pub fn notification_settings(state: State<AppState>) -> NotificationSettings {
    settings(&state.store)
}

#[tauri::command(async)]
pub fn save_notification_settings(state: State<AppState>, settings: NotificationSettings) -> Result<(), String> {
    state.store.write_app_file(SETTINGS, &settings)
}

/// Shows one now, so people can check their computer lets them through.
#[tauri::command(async)]
pub fn test_notification(app: AppHandle) -> Result<(), String> {
    let r = Reminder { key: String::new(), title: "Notifications are working".into(), body: "You'll get these even when the window is closed.".into() };
    show(&app, &r, "settings:notifications", None)
}

/// Clicking it opens `to` (see `background::open_at`).
fn show(app: &AppHandle, r: &Reminder, to: &str, group_id: Option<&str>) -> Result<(), String> {
    let mut n = app.notification().builder().title(&r.title).body(&r.body).extra("to", to);
    if let Some(g) = group_id {
        n = n.extra("group", g);
    }
    n.show().map_err(|e| e.to_string())
}

#[derive(Debug, PartialEq)]
pub struct Reminder {
    pub key: String,
    pub title: String,
    pub body: String,
}

/// Is this To-Do for the person using this computer? Unassigned ones are for everyone.
pub fn for_me(todo: &Todo, me: Option<&str>, team: &Team) -> bool {
    match (todo.assignee.as_deref().map(str::trim).filter(|a| !a.is_empty()), me) {
        (Some(a), Some(me)) => a.eq_ignore_ascii_case(me.trim()) || team.person(a).is_some_and(|p| p.is(me)),
        _ => true,
    }
}

/// "a, b, c and 2 more"
fn list(v: &[String]) -> String {
    let mut s = v.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
    if v.len() > 3 {
        s.push_str(&format!(" and {} more", v.len() - 3));
    }
    s
}

pub fn todo_reminders(group: &Group, todos: &[Todo], team: &Team, today: NaiveDate) -> Vec<Reminder> {
    todo_reminders_for(&group.name, group.calendar_user.as_deref(), todos, team, today)
}

/// The same for anyone in the team (`me`: their id, name or login; None for every To-Do).
pub fn todo_reminders_for(group_name: &str, me: Option<&str>, todos: &[Todo], team: &Team, today: NaiveDate) -> Vec<Reminder> {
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
    if !due_today.is_empty() {
        out.push(Reminder {
            key: format!("todo-today:{today}"),
            title: format!("{}: {} To-Do{} due today", group_name, due_today.len(), if due_today.len() == 1 { "" } else { "s" }),
            body: list(&due_today),
        });
    }
    if !overdue.is_empty() {
        out.push(Reminder {
            key: format!("todo-overdue:{today}"),
            title: format!("{}: {} overdue To-Do{}", group_name, overdue.len(), if overdue.len() == 1 { "" } else { "s" }),
            body: list(&overdue),
        });
    }
    out
}

/// The heads-up the afternoon before.
fn tomorrow_reminder(group: &Group, todos: &[Todo], team: &Team, today: NaiveDate) -> Option<Reminder> {
    let tomorrow = (today + Duration::days(1)).to_string();
    let me = group.calendar_user.as_deref();
    let due: Vec<String> =
        todos.iter().filter(|t| !t.done && t.due.as_deref() == Some(&tomorrow) && for_me(t, me, team)).map(|t| t.title.clone()).collect();
    (!due.is_empty()).then(|| Reminder {
        key: format!("todo-tomorrow:{today}"),
        title: format!("{}: {} To-Do{} due tomorrow", group.name, due.len(), if due.len() == 1 { "" } else { "s" }),
        body: list(&due),
    })
}

/// Guards the list of finished To-Dos, which the screens and the background check both change.
static DONE_LOCK: Mutex<()> = Mutex::new(());

/// Someone ticked this To-Do on this computer: they know, so don't tell them.
pub fn ticked_here(store: &GroupStore, group_id: &str, todo_id: &str) {
    let _lock = DONE_LOCK.lock();
    // No list yet means the first check will take everything as known anyway.
    if let Some(mut seen) = store.read_cache::<BTreeSet<String>>(group_id, DONE) {
        if seen.insert(todo_id.to_string()) {
            let _ = store.write_cache(group_id, DONE, &seen);
        }
    }
}

/// To-Dos finished since the last look (by a teammate, or because their post went live), as
/// one notification. The first look ever only takes note.
fn done_reminder(store: &GroupStore, group: &Group, team: &Team, now: DateTime<Utc>) -> Option<Reminder> {
    let _lock = DONE_LOCK.lock();
    let todos: Vec<Todo> = store.read_cache(&group.id, "todos.json")?;
    let seen: Option<BTreeSet<String>> = store.read_cache(&group.id, DONE);
    let done: BTreeSet<String> = todos.iter().filter(|t| t.done).map(|t| t.id.clone()).collect();
    if seen.as_ref() == Some(&done) {
        return None;
    }
    store.write_cache(&group.id, DONE, &done).ok()?; // couldn't note it: say nothing rather than repeat it
    let seen = seen?;
    let new: Vec<String> = todos
        .iter()
        .filter(|t| t.done && !seen.contains(&t.id))
        // A list that has only just arrived on this computer can hold months of finished ones.
        .filter(|t| t.updated_at.is_none_or(|at| at > now - Duration::days(7)))
        .map(|t| match t.assignee.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
            Some(a) => format!("{} ({})", t.title, team.person(a).map_or(a, |p| p.name.as_str())),
            None => t.title.clone(),
        })
        .collect();
    (!new.is_empty()).then(|| Reminder {
        key: String::new(),
        title: format!("{}: {} To-Do{} done", group.name, new.len(), if new.len() == 1 { "" } else { "s" }),
        body: list(&new),
    })
}

/// An hour before today's best time to post (never less than a quarter of an hour).
fn best_time_reminder<Tz: TimeZone>(group_name: &str, best: &[(u32, f64); 7], posts: &[Post], now: DateTime<Tz>) -> Option<Reminder> {
    let (hour, score) = best[now.weekday().num_days_from_monday() as usize];
    let slot = now.timezone().from_local_datetime(&now.date_naive().and_hms_opt(hour, 0, 0)?).earliest()?;
    let left = slot.clone() - now;
    if score < best_times::GOOD || left > Duration::minutes(60) || left < Duration::minutes(15) {
        return None;
    }
    let slot_utc = slot.to_utc();
    let planned = posts.iter().any(|p| {
        p.state == "QUEUE" && p.publish_date.parse::<DateTime<Utc>>().is_ok_and(|at| (at - slot_utc).abs() <= Duration::minutes(60))
    });
    let clock = format!("{}{}", (hour + 11) % 12 + 1, if hour < 12 { "am" } else { "pm" });
    Some(Reminder {
        key: format!("best-time:{}", slot.date_naive()),
        title: format!("{group_name}: best time to post today is {clock}"),
        body: if planned { "You already have a post going out around then." } else { "Nothing is scheduled for then yet." }.into(),
    })
}

fn research_updated(feed: &serde_json::Value) -> Option<&str> {
    feed.get("updated").and_then(|u| u.as_str())
}

pub fn research_seen(store: &GroupStore, feed: &serde_json::Value) {
    if let Some(u) = research_updated(feed) {
        let _ = store.write_app_file(RESEARCH, &u);
    }
}

/// New on What's working since anyone here last looked. The first look ever only takes note.
fn research_reminder(store: &GroupStore, feed: &serde_json::Value) -> Option<Reminder> {
    let updated = research_updated(feed)?;
    let told: Option<String> = store.read_app_file(RESEARCH);
    if told.as_deref().is_some_and(|t| t >= updated) {
        return None;
    }
    store.write_app_file(RESEARCH, &updated).ok()?;
    told?;
    let headline = feed.get("headline").and_then(|h| h.as_str()).unwrap_or("New trends, tips and hooks are in.");
    Some(Reminder { key: String::new(), title: "What's working has been updated".into(), body: headline.to_string() })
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

fn platform_label(id: Option<&str>) -> &str {
    match id {
        Some("instagram" | "instagram-standalone") => "Instagram",
        Some("facebook") => "Facebook",
        Some("tiktok") => "TikTok",
        Some("youtube") => "YouTube",
        Some(other) => other,
        None => "a platform",
    }
}

/// How far back a failed post is still worth an alert.
pub const FAILED_DAYS: i64 = 2;

/// Posts that failed in the last couple of days and haven't been sent again.
pub fn failed_reminders(group_name: &str, posts: &[Post], retried: &[String], now: DateTime<Utc>) -> Vec<Reminder> {
    posts
        .iter()
        .filter(|p| p.state == "ERROR" && !retried.contains(&p.id))
        .filter_map(|p| {
            let at = p.publish_date.parse::<DateTime<Utc>>().ok()?;
            if at > now || at < now - Duration::days(FAILED_DAYS) {
                return None;
            }
            let text: String = crate::feed::plain(&p.content).chars().take(80).collect();
            Some(Reminder {
                key: format!("failed:{}:{}", p.id, at.date_naive()),
                title: format!("{group_name}: a {} post failed", platform_label(p.integration.provider_identifier.as_deref())),
                body: if text.trim().is_empty() { "Open the Schedule to see why and send it again.".into() } else { text },
            })
        })
        .collect()
}

/// Works out what to show for one group, with the screen each opens, and drops anything already shown.
fn pending(store: &GroupStore, group: &Group, want: &NotificationSettings, now: DateTime<Utc>) -> Vec<(Reminder, &'static str)> {
    let local = now.with_timezone(&Local);
    let awake = AWAKE.contains(&local.hour());
    let posts: Vec<Post> = store.read_cache(&group.id, "posts.json").unwrap_or_default();
    let team: Team = store.read_cache(&group.id, crate::team::TEAM).unwrap_or_default();
    let mut all: Vec<(Reminder, &'static str)> = vec![];
    if want.failed_posts {
        let retried: Vec<String> = store.read_cache(&group.id, crate::commands::RETRIED).unwrap_or_default();
        all.extend(failed_reminders(&group.name, &posts, &retried, now).into_iter().map(|r| (r, "schedule")));
    }
    // An 8 am best time is announced at 7.
    if want.best_time && (AWAKE.start - 1..AWAKE.end).contains(&local.hour()) {
        if let Ok(table) = crate::metrics::post_table(store, &group.id, 90) {
            all.extend(best_time_reminder(&group.name, &best_times::best_hours(&table, &Local), &posts, local).map(|r| (r, "new-post")));
        }
    }
    if awake && want.todo_due {
        let todos: Vec<Todo> = store.read_cache(&group.id, "todos.json").unwrap_or_default();
        all.extend(todo_reminders(group, &todos, &team, local.date_naive()).into_iter().map(|r| (r, "todo")));
        if local.hour() >= TOMORROW_FROM {
            all.extend(tomorrow_reminder(group, &todos, &team, local.date_naive()).map(|r| (r, "todo")));
        }
    }
    if awake && want.accounts {
        let accounts: Vec<Integration> = store.read_cache(&group.id, "accounts.json").unwrap_or_default();
        let seen: BTreeMap<String, DateTime<Utc>> = store.read_cache(&group.id, reauth::SEEN).unwrap_or_default();
        all.extend(reauth_reminders(group, &accounts, &seen, now).into_iter().map(|r| (r, "analytics")));
    }
    let shown: BTreeSet<String> = store.read_cache(&group.id, SHOWN).unwrap_or_default();
    all.retain(|(r, _)| !shown.contains(&r.key));
    if awake {
        // Looked at even when switched off, so switching it on later doesn't announce old news.
        all.extend(done_reminder(store, group, &team, now).filter(|_| want.todo_done).map(|r| (r, "todo")));
    }
    all
}

fn mark_shown(store: &GroupStore, group: &Group, keys: &[String], now: DateTime<Utc>) {
    let mut shown: BTreeSet<String> = store.read_cache(&group.id, SHOWN).unwrap_or_default();
    shown.extend(keys.iter().cloned());
    // Forget keys older than two weeks so the file stays small.
    let cutoff = (now - Duration::days(14)).date_naive().to_string();
    shown.retain(|k| k.rsplit(':').next().map_or(true, |d| d.len() != 10 || d >= cutoff.as_str()));
    let _ = store.write_cache(&group.id, SHOWN, &shown);
}

/// How often to look for failed posts and due To-Dos.
const EVERY_MINUTES: u64 = 10;

/// What's working changes about once a day, so there's no need to ask often.
const RESEARCH_EVERY: std::time::Duration = std::time::Duration::from_secs(3600);

/// Seconds until the clock next reads a multiple of EVERY_MINUTES, so "an hour before" is on the hour.
fn until_next(now: DateTime<Utc>) -> u64 {
    let every = EVERY_MINUTES * 60;
    every - now.timestamp() as u64 % every
}

/// Checks a minute after launch and then every few minutes, and sends the same
/// news to phones that asked for it (push.rs).
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        let mut research_at: Option<std::time::Instant> = None;
        loop {
            let state = app.state::<AppState>();
            let want = settings(&state.store);
            for g in state.store.list() {
                // Ask Postiz how recent posts went, so a failure shows without anyone opening the
                // Schedule, and what's planned for the next day.
                let now = Utc::now();
                let _ = crate::commands::fetch_posts(&state, &g.id, now - Duration::days(FAILED_DAYS), now + Duration::days(1)).await;
                let due = if want.on { pending(&state.store, &g, &want, Utc::now()) } else { vec![] };
                if due.is_empty() {
                    continue;
                }
                for (r, to) in &due {
                    if let Err(e) = show(&app, r, to, Some(&g.id)) {
                        eprintln!("notification: {e}");
                    }
                }
                mark_shown(&state.store, &g, &due.iter().map(|(r, _)| r.key.clone()).filter(|k| !k.is_empty()).collect::<Vec<_>>(), Utc::now());
            }
            if want.on && want.research && AWAKE.contains(&Local::now().hour()) && research_at.is_none_or(|t| t.elapsed() >= RESEARCH_EVERY) {
                research_at = Some(std::time::Instant::now());
                if let Some(r) = crate::research::newest(&state.store).await.and_then(|feed| research_reminder(&state.store, &feed)) {
                    let _ = show(&app, &r, "research", None);
                }
            }
            if let Err(e) = crate::push::run(&state, Utc::now()).await {
                eprintln!("phone notifications: {e}");
            }
            tokio::time::sleep(std::time::Duration::from_secs(until_next(Utc::now()))).await;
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
    fn failed_posts_alert_once_and_not_after_a_retry() {
        let now: DateTime<Utc> = "2026-12-22T12:00:00Z".parse().unwrap();
        let p = |id: &str, state: &str, at: &str| -> Post {
            serde_json::from_value(serde_json::json!({
                "id": id, "content": "<p>Tiahana &amp; friends</p>", "publishDate": at, "state": state,
                "integration": { "id": "a", "providerIdentifier": "tiktok" }
            }))
            .unwrap()
        };
        let posts = vec![
            p("bad", "ERROR", "2026-12-22T10:00:00.000Z"),
            p("resent", "ERROR", "2026-12-22T10:00:00.000Z"),
            p("old", "ERROR", "2026-12-10T10:00:00.000Z"),
            p("fine", "PUBLISHED", "2026-12-22T10:00:00.000Z"),
        ];
        let r = failed_reminders("Weirdose", &posts, &["resent".into()], now);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].key, "failed:bad:2026-12-22");
        assert_eq!(r[0].title, "Weirdose: a TikTok post failed");
        assert_eq!(r[0].body, "Tiahana & friends");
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
        seen.insert("a".to_string(), now - Duration::days(23)); // 7 days left
        seen.insert("b".to_string(), now - Duration::days(10)); // 20 left
        let r = reauth_reminders(&group(None), &accounts, &seen, now);
        let keys: Vec<_> = r.iter().map(|r| r.key.split(':').next().unwrap().to_string()).collect();
        assert_eq!(keys, vec!["reauth-7", "reauth-expired"]);
    }

    fn store() -> (tempfile::TempDir, GroupStore) {
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        (tmp, store)
    }

    #[test]
    fn everything_is_on_until_switched_off() {
        let (_tmp, store) = store();
        assert_eq!(settings(&store), NotificationSettings::default());
        assert!(settings(&store).on && settings(&store).best_time);
        // A kind added in a later version starts on, whatever was saved before.
        store.write_app_file(SETTINGS, &serde_json::json!({ "research": false })).unwrap();
        assert_eq!(settings(&store), NotificationSettings { research: false, ..Default::default() });
    }

    #[test]
    fn finished_todos_are_announced_once_and_not_to_whoever_ticked_them() {
        let (_tmp, store) = store();
        let g = group(None);
        let team = crate::team::starter();
        let now = Utc::now();
        let save = |done: &[&str]| {
            let todos: Vec<Todo> = ["Old", "Film intro", "Edit vlog", "Mine"]
                .iter()
                .map(|t| todo(t, "2026-12-10", (*t == "Film intro").then_some("jem"), done.contains(t)))
                .collect();
            store.write_cache(&g.id, "todos.json", &todos).unwrap();
        };
        assert_eq!(done_reminder(&store, &g, &team, now), None, "no list yet");
        save(&["Old"]);
        assert_eq!(done_reminder(&store, &g, &team, now), None, "already done when first looked at");
        save(&["Old", "Film intro", "Edit vlog"]);
        let r = done_reminder(&store, &g, &team, now).unwrap();
        assert_eq!(r.title, "Tiahana: 2 To-Dos done");
        assert_eq!(r.body, format!("Film intro ({}), Edit vlog", team.person("jem").unwrap().name));
        assert_eq!(done_reminder(&store, &g, &team, now), None, "only once");
        ticked_here(&store, &g.id, "Mine");
        save(&["Old", "Film intro", "Edit vlog", "Mine"]);
        assert_eq!(done_reminder(&store, &g, &team, now), None, "ticked on this computer");
        save(&["Old"]);
        done_reminder(&store, &g, &team, now);
        save(&["Old", "Edit vlog"]);
        assert_eq!(done_reminder(&store, &g, &team, now).unwrap().body, "Edit vlog", "reopened and finished again");
    }

    #[test]
    fn best_time_comes_an_hour_before() {
        let best = [(9, 0.9), (9, 0.9), (9, 0.5), (18, 0.9), (9, 0.9), (9, 0.9), (9, 0.9)];
        let at = |t: &str| t.parse::<DateTime<Utc>>().unwrap();
        // 2026-12-24 is a Thursday, 2026-12-23 a quiet Wednesday.
        assert_eq!(best_time_reminder("W", &best, &[], at("2026-12-24T16:59:00Z")), None);
        let r = best_time_reminder("W", &best, &[], at("2026-12-24T17:00:00Z")).unwrap();
        assert_eq!(r.key, "best-time:2026-12-24");
        assert_eq!(r.title, "W: best time to post today is 6pm");
        assert_eq!(r.body, "Nothing is scheduled for then yet.");
        assert!(best_time_reminder("W", &best, &[], at("2026-12-24T17:50:00Z")).is_none(), "too late to be useful");
        assert_eq!(best_time_reminder("W", &best, &[], at("2026-12-23T08:00:00Z")), None);
        let post: Post = serde_json::from_value(serde_json::json!({
            "id": "p", "content": "", "publishDate": "2026-12-24T18:30:00.000Z", "state": "QUEUE", "integration": { "id": "a" }
        }))
        .unwrap();
        assert!(best_time_reminder("W", &best, &[post], at("2026-12-24T17:00:00Z")).unwrap().body.starts_with("You already have"));
    }

    #[test]
    fn whats_working_is_announced_when_it_changes() {
        let (_tmp, store) = store();
        let feed = |u: &str| serde_json::json!({ "version": 1, "updated": u, "headline": "Hooks are back.", "entries": [] });
        assert_eq!(research_reminder(&store, &feed("2026-12-24T07:00:00Z")), None, "first look");
        assert_eq!(research_reminder(&store, &feed("2026-12-25T07:00:00Z")).unwrap().body, "Hooks are back.");
        assert_eq!(research_reminder(&store, &feed("2026-12-25T07:00:00Z")), None);
        research_seen(&store, &feed("2026-12-26T07:00:00Z"));
        assert_eq!(research_reminder(&store, &feed("2026-12-26T07:00:00Z")), None, "already read in the app");
    }

    #[test]
    fn due_tomorrow_and_the_ten_minute_clock() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        let todos = vec![todo("Film intro", "2026-12-10", None, false), todo("Done", "2026-12-10", None, true), todo("Later", "2026-12-11", None, false)];
        let r = tomorrow_reminder(&group(None), &todos, &Team::default(), today).unwrap();
        assert_eq!((r.title.as_str(), r.body.as_str()), ("Tiahana: 1 To-Do due tomorrow", "Film intro"));
        assert_eq!(until_next("2026-12-24T16:51:30Z".parse().unwrap()), 510);
        assert_eq!(until_next("2026-12-24T17:00:00Z".parse().unwrap()), 600);
    }
}
