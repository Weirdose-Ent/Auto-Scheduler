//! "Add to my calendar": a read-only calendar of a group's posts, Timeline and
//! To-Dos that Apple Calendar, Google Calendar and Outlook can subscribe to.
//! The app builds it with each phone-site publish and the site serves it at a
//! secret link (`/feed/<token>.ics`), so it keeps working while the PC is off.

use crate::caldav::{esc, fold, ics_stamp};
use crate::snapshot::Snapshot;
use crate::team::Team;
use chrono::{DateTime, Duration, NaiveDate, Utc};

/// The KV key (and site path, without the leading slash) of a group's feed.
pub fn feed_key(token: &str) -> Option<String> {
    let ok = token.len() >= 24 && token.chars().all(|c| c.is_ascii_alphanumeric());
    ok.then(|| format!("feed/{token}.ics"))
}

/// A new secret for the link: 32 random letters and digits.
pub fn new_token() -> String {
    use rand::Rng;
    const CHARS: &[u8] = b"abcdefghijkmnpqrstuvwxyz23456789";
    let mut r = rand::thread_rng();
    (0..32).map(|_| CHARS[r.gen_range(0..CHARS.len())] as char).collect()
}

pub fn plain(html: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in html.replace("</p>", "\n").replace("<br>", "\n").chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&").replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").trim().to_string()
}

fn short(s: &str, n: usize) -> String {
    let line = s.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if line.chars().count() > n {
        format!("{}…", line.chars().take(n).collect::<String>())
    } else {
        line.to_string()
    }
}

fn platform_name(id: &str) -> &str {
    match id {
        "instagram" | "instagram-standalone" => "Instagram",
        "tiktok" => "TikTok",
        "facebook" => "Facebook",
        "youtube" => "YouTube",
        other => other,
    }
}

fn all_day(add: &mut impl FnMut(String), start: &str, end: Option<&str>) -> Option<()> {
    let s = NaiveDate::parse_from_str(start, "%Y-%m-%d").ok()?;
    let e = end.and_then(|e| NaiveDate::parse_from_str(e, "%Y-%m-%d").ok()).filter(|e| *e >= s).unwrap_or(s);
    add(format!("DTSTART;VALUE=DATE:{}", s.format("%Y%m%d")));
    add(format!("DTEND;VALUE=DATE:{}", (e + Duration::days(1)).format("%Y%m%d")));
    Some(())
}

/// The whole calendar for one group.
pub fn build(snap: &Snapshot, team: &Team, now: DateTime<Utc>) -> String {
    let mut b = String::new();
    let mut add = |l: String| b.push_str(&fold(&l));
    let stamp = ics_stamp(now);
    let project = |id: &Option<String>| id.as_deref().and_then(|p| team.projects.iter().find(|x| x.id == p)).map(|p| p.name.clone());
    add("BEGIN:VCALENDAR".into());
    add("VERSION:2.0".into());
    add("PRODID:-//Weirdose//Daily Dose//EN".into());
    add("CALSCALE:GREGORIAN".into());
    add("METHOD:PUBLISH".into());
    add(format!("X-WR-CALNAME:{}", esc(&format!("{} · Daily Dose", snap.group.name))));
    add(format!("X-WR-CALDESC:{}", esc("Posts, Timeline and To-Dos. Read-only: change things in the app.")));
    add("REFRESH-INTERVAL;VALUE=DURATION:PT1H".into());
    add("X-PUBLISHED-TTL:PT1H".into());

    for p in &snap.posts {
        let Ok(at) = DateTime::parse_from_rfc3339(&p.publish_date) else { continue };
        let platform = snap.accounts.iter().find(|a| a.id == p.account_id).map(|a| platform_name(&a.platform).to_string()).unwrap_or_else(|| "Post".into());
        let caption = plain(&p.caption);
        let state = match p.state.as_str() {
            "PUBLISHED" => "Posted",
            "ERROR" => "Failed",
            "DRAFT" => "Draft",
            _ => "Scheduled",
        };
        add("BEGIN:VEVENT".into());
        add(format!("UID:post-{}@autoscheduler", p.id));
        add(format!("DTSTAMP:{stamp}"));
        add(format!("DTSTART:{}", ics_stamp(at.with_timezone(&Utc))));
        add("DURATION:PT15M".into());
        let title = short(&caption, 60);
        add(format!("SUMMARY:{}", esc(&format!("{platform}: {}", if title.is_empty() { "post".into() } else { title }))));
        let mut desc = format!("{state} on {platform}.");
        if !caption.is_empty() {
            desc.push_str(&format!("\n\n{caption}"));
        }
        add(format!("DESCRIPTION:{}", esc(&desc)));
        if let Some(u) = &p.url {
            add(format!("URL:{}", esc(u)));
        }
        if let Some(name) = team.post_projects.get(&p.id).and_then(|id| project(&Some(id.clone()))) {
            add(format!("CATEGORIES:{}", esc(&name)));
        }
        add("TRANSP:TRANSPARENT".into());
        add("END:VEVENT".into());
    }

    for i in &snap.timeline {
        add("BEGIN:VEVENT".into());
        add(format!("UID:timeline-{}@autoscheduler", i.id));
        add(format!("DTSTAMP:{stamp}"));
        if all_day(&mut add, &i.start, i.end.as_deref()).is_none() {
            // a broken date: close the event anyway so the calendar stays valid
            add(format!("DTSTART;VALUE=DATE:{}", now.format("%Y%m%d")));
        }
        let kind = match i.kind.as_str() { "campaign" => "Campaign", "date" => "Important date", _ => "Event" };
        add(format!("SUMMARY:{}", esc(&i.title)));
        let mut desc = kind.to_string();
        if let Some(p) = project(&i.project) {
            desc.push_str(&format!(" · {p}"));
            add(format!("CATEGORIES:{}", esc(&p)));
        }
        if let Some(n) = &i.notes {
            desc.push_str(&format!("\n\n{n}"));
        }
        add(format!("DESCRIPTION:{}", esc(&desc)));
        add("TRANSP:TRANSPARENT".into());
        add("END:VEVENT".into());
    }

    // To-Dos show as all-day events on their due day: Google and Outlook don't show tasks from a subscription.
    for t in snap.todos.iter().filter(|t| t.due.is_some()) {
        let who = t.assignee.as_deref().map(|a| team.person(a).map(|p| p.name.clone()).unwrap_or_else(|| a.to_string()));
        add("BEGIN:VEVENT".into());
        add(format!("UID:todo-{}@autoscheduler", t.id));
        add(format!("DTSTAMP:{stamp}"));
        if all_day(&mut add, t.due.as_deref().unwrap_or_default(), None).is_none() {
            add(format!("DTSTART;VALUE=DATE:{}", now.format("%Y%m%d")));
        }
        let mut title = format!("{} To-Do: {}", if t.done { "✓" } else { "☐" }, t.title);
        if let Some(w) = &who {
            title.push_str(&format!(" ({w})"));
        }
        add(format!("SUMMARY:{}", esc(&title)));
        let mut desc = String::new();
        if let Some(p) = project(&t.project) {
            desc.push_str(&p);
            add(format!("CATEGORIES:{}", esc(&p)));
        }
        if let Some(n) = &t.notes {
            desc.push_str(&format!("\n\n{n}"));
        }
        if !t.steps.is_empty() {
            desc.push_str("\n\n");
            desc.push_str(&t.steps.iter().map(|s| format!("{} {}", if s.done { "☑" } else { "☐" }, s.title)).collect::<Vec<_>>().join("\n"));
        }
        if !desc.trim().is_empty() {
            add(format!("DESCRIPTION:{}", esc(desc.trim())));
        }
        add("TRANSP:TRANSPARENT".into());
        add("END:VEVENT".into());
    }
    add("END:VCALENDAR".into());
    b
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::caldav::parse;

    fn snap() -> Snapshot {
        use crate::planner::{TimelineItem, Todo};
        use crate::snapshot::{Analytics, GroupRef, SnapAccount, SnapPost};
        let todo = |id: &str, title: &str, due: Option<&str>, who: Option<&str>, project: Option<&str>| -> Todo {
            serde_json::from_value(serde_json::json!({ "id": id, "title": title, "done": false, "due": due, "assignee": who,
                "steps": [{ "title": "Shoot", "done": true }], "project": project })).unwrap()
        };
        let item: TimelineItem = serde_json::from_value(serde_json::json!({ "id": "c1", "title": "Winter drop", "kind": "campaign",
            "start": "2026-12-09", "end": "2026-12-14", "project": "winter-drop" })).unwrap();
        Snapshot {
            version: 1,
            group: GroupRef { id: "g1".into(), name: "Weirdose".into() },
            generated_at: "2026-12-11T18:00:00Z".parse().unwrap(),
            schedule_fresh: true,
            accounts: vec![SnapAccount { id: "a1".into(), name: "weirdose".into(), platform: "instagram".into(), picture: None }],
            posts: vec![SnapPost { id: "p1".into(), account_id: "a1".into(), publish_date: "2026-12-12T12:00:00.000Z".into(), state: "QUEUE".into(),
                caption: "<p>Winter drop teaser, link in bio</p><p>#winter</p>".into(), url: None, error: None }],
            todos: vec![todo("t1", "Film studio tour", Some("2026-12-12"), Some("jem"), Some("winter-drop")), todo("t2", "No date", None, None, None)],
            timeline: vec![item],
            projects: vec![],
            analytics: Analytics::default(),
        }
    }

    #[test]
    fn feed_has_posts_timeline_and_dated_todos() {
        let mut team = crate::team::starter();
        team.projects.push(crate::team::Project { id: "winter-drop".into(), name: "Winter drop".into(), archived: false });
        let ics = build(&snap(), &team, "2026-12-11T18:00:00Z".parse().unwrap());
        assert!(ics.starts_with("BEGIN:VCALENDAR\r\n") && ics.ends_with("END:VCALENDAR\r\n"));
        if let Ok(path) = std::env::var("FEED_SAMPLE") {
            std::fs::write(path, &ics).unwrap();
        }
        assert_eq!(ics.matches("BEGIN:VEVENT").count(), 3, "the To-Do with no date is left out");
        let events = parse(&ics);
        let post = events.iter().find(|c| c.get("UID") == Some("post-p1@autoscheduler")).unwrap();
        assert_eq!(post.get("SUMMARY"), Some("Instagram: Winter drop teaser\\, link in bio"));
        assert_eq!(post.get("DTSTART"), Some("20261212T120000Z"));
        let todo = events.iter().find(|c| c.get("UID") == Some("todo-t1@autoscheduler")).unwrap();
        assert_eq!(todo.get("SUMMARY"), Some("☐ To-Do: Film studio tour (Jem)"));
        let camp = events.iter().find(|c| c.get("UID") == Some("timeline-c1@autoscheduler")).unwrap();
        assert_eq!(camp.get_with_params("DTEND").unwrap().1, "20261215", "all-day end is the day after");
        assert_eq!(camp.get("CATEGORIES"), Some("Winter drop"));
    }

    #[test]
    fn tokens_are_long_and_safe() {
        let t = new_token();
        assert_eq!(t.len(), 32);
        assert_eq!(feed_key(&t), Some(format!("feed/{t}.ics")));
        assert_eq!(feed_key("short"), None);
        assert_eq!(feed_key("../../groups.json-aaaaaaaaaaaaaaaaaaa"), None);
        assert_ne!(new_token(), t);
    }
}
