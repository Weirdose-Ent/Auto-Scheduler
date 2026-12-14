//! Shared To-Do list and Timeline through Radicale (CalDAV), decision `dec-sync`.
//! Each group has two calendars on the server, e.g. `team/weirdose-todo/`
//! (VTODO) and `team/weirdose-timeline/` (VEVENT), so groups never share data.
//! The app keeps working from its own copy and syncs when the server is reachable.
//! Apple Calendar / Reminders can open the same calendars.

use crate::commands::AppState;
use crate::groups::{self, Group, GroupStore};
use crate::planner::{TimelineItem, Todo, TodoStep};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

// ---------- iCalendar text ----------

pub(crate) fn esc(s: &str) -> String {
    s.replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace('\r', "").replace('\n', "\\n")
}

fn unesc(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars();
    while let Some(c) = it.next() {
        if c == '\\' {
            match it.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some(o) => out.push(o),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Folds a content line at 74 bytes, as iCalendar requires.
pub(crate) fn fold(line: &str) -> String {
    let mut out = String::new();
    let mut n = 0;
    for c in line.chars() {
        if n + c.len_utf8() > 74 {
            out.push_str("\r\n ");
            n = 1;
        }
        out.push(c);
        n += c.len_utf8();
    }
    out + "\r\n"
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Component {
    pub kind: String,
    /// (NAME, params, value) in order
    pub props: Vec<(String, String, String)>,
}

impl Component {
    pub(crate) fn get(&self, name: &str) -> Option<&str> {
        self.props.iter().find(|p| p.0 == name).map(|p| p.2.as_str())
    }
    pub(crate) fn get_with_params(&self, name: &str) -> Option<(&str, &str)> {
        self.props.iter().find(|p| p.0 == name).map(|p| (p.1.as_str(), p.2.as_str()))
    }
}

/// Reads the VTODO / VEVENT components out of iCalendar text.
pub fn parse(text: &str) -> Vec<Component> {
    let mut lines: Vec<String> = vec![];
    for raw in text.split('\n') {
        let raw = raw.trim_end_matches('\r');
        if (raw.starts_with(' ') || raw.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().unwrap().push_str(&raw[1..]);
        } else {
            lines.push(raw.to_string());
        }
    }
    let mut out = vec![];
    let mut cur: Option<Component> = None;
    let mut depth = 0;
    for l in lines {
        let Some((head, value)) = l.split_once(':') else { continue };
        let (name, params) = head.split_once(';').unwrap_or((head, ""));
        let name = name.to_ascii_uppercase();
        if name == "BEGIN" {
            let v = value.to_ascii_uppercase();
            if cur.is_none() && (v == "VTODO" || v == "VEVENT") {
                cur = Some(Component { kind: v, props: vec![] });
                depth = 0;
            } else if cur.is_some() {
                depth += 1; // e.g. VALARM inside a task: skip its lines
            }
        } else if name == "END" {
            if depth > 0 {
                depth -= 1;
            } else if let Some(c) = cur.take() {
                out.push(c);
            }
        } else if let (Some(c), 0) = (cur.as_mut(), depth) {
            c.props.push((name, params.to_string(), value.to_string()));
        }
    }
    out
}

fn ics_date(d: &str) -> Option<NaiveDate> {
    let digits: String = d.chars().take(8).collect();
    NaiveDate::parse_from_str(&digits, "%Y%m%d").ok()
}

pub(crate) fn ics_stamp(t: DateTime<Utc>) -> String {
    t.format("%Y%m%dT%H%M%SZ").to_string()
}

fn parse_stamp(s: &str) -> Option<DateTime<Utc>> {
    chrono::NaiveDateTime::parse_from_str(s.trim_end_matches('Z'), "%Y%m%dT%H%M%S").ok().map(|n| n.and_utc())
}

fn wrap(body: String) -> String {
    format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Weirdose//Daily Dose//EN\r\n{body}END:VCALENDAR\r\n")
}

const STEPS_MARK: &str = "\n\nSteps:\n";

pub fn todo_to_ics(t: &Todo) -> String {
    let updated = t.updated_at.unwrap_or_else(Utc::now);
    let mut b = String::new();
    let mut add = |l: String| b.push_str(&fold(&l));
    add("BEGIN:VTODO".into());
    add(format!("UID:{}", t.id));
    add(format!("DTSTAMP:{}", ics_stamp(updated)));
    add(format!("LAST-MODIFIED:{}", ics_stamp(updated)));
    add(format!("SUMMARY:{}", esc(&t.title)));
    if let Some(d) = t.due.as_deref().and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()) {
        add(format!("DUE;VALUE=DATE:{}", d.format("%Y%m%d")));
    }
    add(format!("STATUS:{}", if t.done { "COMPLETED" } else { "NEEDS-ACTION" }));
    // Notes plus a readable checklist, so Apple Reminders shows the steps too.
    let mut desc = t.notes.clone().unwrap_or_default();
    if !t.steps.is_empty() {
        desc.push_str(STEPS_MARK);
        desc.push_str(&t.steps.iter().map(|s| format!("{} {}", if s.done { "☑" } else { "☐" }, s.title)).collect::<Vec<_>>().join("\n"));
    }
    if !desc.is_empty() {
        add(format!("DESCRIPTION:{}", esc(&desc)));
    }
    if let Some(a) = &t.assignee {
        add(format!("X-AUTOSCHEDULER-ASSIGNEE:{}", esc(a)));
    }
    if !t.steps.is_empty() {
        add(format!("X-AUTOSCHEDULER-STEPS:{}", esc(&serde_json::to_string(&t.steps).unwrap_or_default())));
    }
    if let Some(p) = &t.timeline_id {
        add(format!("RELATED-TO:{}", esc(p)));
    }
    link_lines(&mut add, &t.post_id, &t.post_at);
    if let Some(p) = &t.project {
        add(format!("X-AUTOSCHEDULER-PROJECT:{}", esc(p)));
    }
    add("END:VTODO".into());
    wrap(b)
}

pub fn todo_from(c: &Component) -> Option<Todo> {
    let id = c.get("UID")?.to_string();
    let desc = c.get("DESCRIPTION").map(unesc).unwrap_or_default();
    let notes = desc.split(STEPS_MARK).next().unwrap_or("").trim().to_string();
    let steps: Vec<TodoStep> = c.get("X-AUTOSCHEDULER-STEPS").and_then(|s| serde_json::from_str(&unesc(s)).ok()).unwrap_or_default();
    Some(Todo {
        id,
        title: c.get("SUMMARY").map(unesc).unwrap_or_default(),
        done: c.get("STATUS").is_some_and(|s| s.eq_ignore_ascii_case("COMPLETED")) || c.get("COMPLETED").is_some(),
        due: c.get("DUE").and_then(ics_date).map(|d| d.format("%Y-%m-%d").to_string()),
        assignee: c.get("X-AUTOSCHEDULER-ASSIGNEE").map(unesc),
        notes: Some(notes).filter(|n| !n.is_empty()),
        steps,
        timeline_id: c.get("RELATED-TO").map(unesc),
        post_id: c.get("X-AUTOSCHEDULER-POST").map(unesc),
        post_at: c.get("X-AUTOSCHEDULER-POST-AT").map(unesc),
        project: c.get("X-AUTOSCHEDULER-PROJECT").map(unesc),
        updated_at: c.get("LAST-MODIFIED").or(c.get("DTSTAMP")).and_then(parse_stamp),
    })
}

/// The linked post, so every install knows a To-Do or Timeline item is already scheduled.
fn link_lines(add: &mut impl FnMut(String), post_id: &Option<String>, post_at: &Option<String>) {
    if let Some(p) = post_id {
        add(format!("X-AUTOSCHEDULER-POST:{}", esc(p)));
    }
    if let Some(a) = post_at {
        add(format!("X-AUTOSCHEDULER-POST-AT:{}", esc(a)));
    }
}

pub fn item_to_ics(i: &TimelineItem) -> String {
    let updated = i.updated_at.unwrap_or_else(Utc::now);
    let start = NaiveDate::parse_from_str(&i.start, "%Y-%m-%d").unwrap_or_default();
    let end = i.end.as_deref().and_then(|e| NaiveDate::parse_from_str(e, "%Y-%m-%d").ok()).unwrap_or(start);
    let mut b = String::new();
    let mut add = |l: String| b.push_str(&fold(&l));
    add("BEGIN:VEVENT".into());
    add(format!("UID:{}", i.id));
    add(format!("DTSTAMP:{}", ics_stamp(updated)));
    add(format!("LAST-MODIFIED:{}", ics_stamp(updated)));
    add(format!("SUMMARY:{}", esc(&i.title)));
    add(format!("DTSTART;VALUE=DATE:{}", start.format("%Y%m%d")));
    // all-day events end the day after (exclusive)
    add(format!("DTEND;VALUE=DATE:{}", (end + Duration::days(1)).format("%Y%m%d")));
    add(format!("CATEGORIES:{}", match i.kind.as_str() { "campaign" => "Campaign", "date" => "Important date", _ => "Event" }));
    add(format!("X-AUTOSCHEDULER-KIND:{}", i.kind));
    if let Some(n) = &i.notes {
        add(format!("DESCRIPTION:{}", esc(n)));
    }
    link_lines(&mut add, &i.post_id, &i.post_at);
    if let Some(p) = &i.project {
        add(format!("X-AUTOSCHEDULER-PROJECT:{}", esc(p)));
    }
    add("TRANSP:TRANSPARENT".into());
    add("END:VEVENT".into());
    wrap(b)
}

pub fn item_from(c: &Component) -> Option<TimelineItem> {
    let id = c.get("UID")?.to_string();
    let (_, start_raw) = c.get_with_params("DTSTART")?;
    let start = ics_date(start_raw)?;
    let end = c
        .get_with_params("DTEND")
        .and_then(|(p, v)| {
            let d = ics_date(v)?;
            // all-day DTEND is exclusive
            Some(if p.to_ascii_uppercase().contains("VALUE=DATE") || v.len() == 8 { d - Duration::days(1) } else { d })
        })
        .filter(|e| *e > start);
    let kind = c.get("X-AUTOSCHEDULER-KIND").map(str::to_string).filter(|k| ["event", "campaign", "date"].contains(&k.as_str()));
    Some(TimelineItem {
        id,
        title: c.get("SUMMARY").map(unesc).unwrap_or_default(),
        kind: kind.unwrap_or_else(|| if end.is_some() { "campaign".into() } else { "event".into() }),
        start: start.format("%Y-%m-%d").to_string(),
        end: end.map(|e| e.format("%Y-%m-%d").to_string()),
        notes: c.get("DESCRIPTION").map(unesc).filter(|n| !n.is_empty()),
        post_id: c.get("X-AUTOSCHEDULER-POST").map(unesc),
        post_at: c.get("X-AUTOSCHEDULER-POST-AT").map(unesc),
        project: c.get("X-AUTOSCHEDULER-PROJECT").map(unesc),
        updated_at: c.get("LAST-MODIFIED").or(c.get("DTSTAMP")).and_then(parse_stamp),
    })
}

// ---------- sync plan (pure, tested) ----------

#[derive(Debug, Clone, PartialEq)]
pub enum Action<T> {
    /// send our copy to the server
    Push(T),
    /// take the server's copy
    Pull(T),
    /// remove from the server (deleted here)
    DeleteRemote(String),
    /// remove here (deleted on the server)
    DeleteLocal(String),
}

pub trait Synced: Clone {
    fn uid(&self) -> &str;
    fn updated(&self) -> Option<DateTime<Utc>>;
}
impl Synced for Todo {
    fn uid(&self) -> &str { &self.id }
    fn updated(&self) -> Option<DateTime<Utc>> { self.updated_at }
}
impl Synced for TimelineItem {
    fn uid(&self) -> &str { &self.id }
    fn updated(&self) -> Option<DateTime<Utc>> { self.updated_at }
}

/// Works out what to do so both sides match. Newest edit wins.
/// `deleted_here` = ids deleted in the app since the last sync,
/// `known` = ids that were on the server at the last sync.
pub fn plan<T: Synced>(local: &[T], remote: &[T], deleted_here: &BTreeSet<String>, known: &BTreeSet<String>) -> Vec<Action<T>> {
    let l: BTreeMap<&str, &T> = local.iter().map(|x| (x.uid(), x)).collect();
    let r: BTreeMap<&str, &T> = remote.iter().map(|x| (x.uid(), x)).collect();
    let ids: BTreeSet<&str> = l.keys().chain(r.keys()).copied().collect();
    let mut out = vec![];
    for id in ids {
        match (l.get(id), r.get(id)) {
            (Some(a), Some(b)) => match (a.updated(), b.updated()) {
                (Some(x), Some(y)) if x > y => out.push(Action::Push((*a).clone())),
                (Some(x), Some(y)) if y > x => out.push(Action::Pull((*b).clone())),
                (Some(_), None) => out.push(Action::Push((*a).clone())),
                (None, Some(_)) => out.push(Action::Pull((*b).clone())),
                _ => {}
            },
            (Some(a), None) => {
                if known.contains(id) {
                    out.push(Action::DeleteLocal(id.to_string()));
                } else {
                    out.push(Action::Push((*a).clone()));
                }
            }
            (None, Some(b)) => {
                if deleted_here.contains(id) {
                    out.push(Action::DeleteRemote(id.to_string()));
                } else {
                    out.push(Action::Pull((*b).clone()));
                }
            }
            (None, None) => {}
        }
    }
    out
}

// ---------- server ----------

fn unxml(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&#13;", "\r").replace("&amp;", "&")
}

fn xml_text(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Our own calendar property that carries the group's team (people and projects) as JSON.
const TEAM_NS: &str = "https://weirdose.com/ns/autoscheduler";

/// The team JSON from a PROPFIND reply, if the calendar has one.
pub fn team_prop(xml: &str) -> Option<String> {
    our_prop(xml, "team")
}

/// The text of one of our own properties (e.g. `team`, `research`) in a PROPFIND reply.
pub fn our_prop(xml: &str, name: &str) -> Option<String> {
    let i = xml.find(&format!(":{name}>")).or_else(|| xml.find(&format!("<{name}>")))?;
    let open_end = i + xml[i..].find('>')? + 1;
    let close = open_end + xml[open_end..].find("</")?;
    Some(unxml(xml[open_end..close].trim())).filter(|v| !v.is_empty())
}

/// Pulls (href, calendar data) pairs out of a CalDAV REPORT reply.
pub fn multistatus(xml: &str) -> Vec<(String, String)> {
    let inner = |block: &str, tag: &str| -> Option<String> {
        let start = block.find(&format!("{tag}>")).or_else(|| block.find(&format!("{tag} ")))?;
        let open_end = start + block[start..].find('>')? + 1;
        let close = open_end + block[open_end..].find("</")?;
        Some(unxml(block[open_end..close].trim()))
    };
    xml.split("response>")
        .filter_map(|block| {
            let href = inner(block, "href")?;
            let data = inner(block, "calendar-data")?;
            Some((href, data))
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SyncState {
    /// uid -> href on the server
    hrefs: BTreeMap<String, String>,
    deleted_here: BTreeSet<String>,
    last_sync: Option<DateTime<Utc>>,
    last_error: Option<String>,
}

pub struct CalDav {
    http: reqwest::Client,
    user: String,
    pass: String,
}

impl CalDav {
    pub fn new(user: &str, pass: &str) -> Self {
        let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build().expect("http");
        Self { http, user: user.into(), pass: pass.into() }
    }

    fn req(&self, method: &str, url: &str) -> reqwest::RequestBuilder {
        self.http
            .request(reqwest::Method::from_bytes(method.as_bytes()).expect("method"), url)
            .basic_auth(&self.user, Some(&self.pass))
    }

    async fn check(res: Result<reqwest::Response, reqwest::Error>) -> Result<(u16, String), String> {
        let res = res.map_err(|e| format!("Can't reach the calendar server ({})", e.without_url()))?;
        let status = res.status().as_u16();
        if status == 401 {
            return Err("The calendar server rejected the username or password".into());
        }
        if status == 403 {
            // Radicale's rights file only lets a group's own people open its calendars.
            return Err("This calendar login isn't allowed to open this group's shared lists. Ask whoever runs the calendar server to add you to the group.".into());
        }
        Ok((status, res.text().await.unwrap_or_default()))
    }

    /// Lists items in a calendar, creating the calendar if it doesn't exist yet.
    pub async fn list(&self, url: &str, component: &str, name: &str) -> Result<Vec<(String, String)>, String> {
        let body = format!(
            r#"<?xml version="1.0" encoding="utf-8"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="{component}"/></C:comp-filter></C:filter></C:calendar-query>"#
        );
        let (status, text) = Self::check(self.req("REPORT", url).header("Depth", "1").header("Content-Type", "application/xml").body(body.clone()).send().await).await?;
        if status == 404 {
            let mk = format!(
                r#"<?xml version="1.0" encoding="utf-8"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/"><D:set><D:prop><D:displayname>{}</D:displayname><C:supported-calendar-component-set><C:comp name="{component}"/></C:supported-calendar-component-set></D:prop></D:set></C:mkcalendar>"#,
                name.replace('&', "&amp;").replace('<', "&lt;")
            );
            let (mut s, mut t) = Self::check(self.req("MKCALENDAR", url).header("Content-Type", "application/xml").body(mk.clone()).send().await).await?;
            if s == 409 {
                // 409 means the folder it lives in (e.g. /team/) doesn't exist yet: make it, then try again.
                let parent = parent_url(url);
                let (ps, pt) = Self::check(self.req("MKCOL", &parent).send().await).await?;
                if !(200..300).contains(&ps) && ps != 405 {
                    return Err(format!("Couldn't create the shared calendar folder ({ps}): {}", pt.chars().take(200).collect::<String>()));
                }
                (s, t) = Self::check(self.req("MKCALENDAR", url).header("Content-Type", "application/xml").body(mk).send().await).await?;
            }
            if !(200..300).contains(&s) {
                return Err(format!("Couldn't create the calendar ({s}): {}", t.chars().take(200).collect::<String>()));
            }
            return Ok(vec![]);
        }
        if !(200..300).contains(&status) {
            return Err(format!("Calendar server error {status}"));
        }
        Ok(multistatus(&text))
    }

    pub async fn put(&self, url: &str, body: String) -> Result<(), String> {
        let (s, t) = Self::check(self.req("PUT", url).header("Content-Type", "text/calendar; charset=utf-8").body(body).send().await).await?;
        if (200..300).contains(&s) { Ok(()) } else { Err(format!("Couldn't save to the calendar ({s}): {}", t.chars().take(200).collect::<String>())) }
    }

    /// Reads the team property on a calendar (None if it has none yet).
    pub async fn get_team(&self, url: &str) -> Result<Option<String>, String> {
        self.get_prop(url, "team").await
    }

    /// Reads one of our own properties on a calendar (None if it isn't there).
    pub async fn get_prop(&self, url: &str, name: &str) -> Result<Option<String>, String> {
        let body = format!(r#"<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:" xmlns:A="{TEAM_NS}"><D:prop><A:{name}/></D:prop></D:propfind>"#);
        let (s, t) = Self::check(self.req("PROPFIND", url).header("Depth", "0").header("Content-Type", "application/xml").body(body).send().await).await?;
        if s == 404 {
            return Ok(None);
        }
        if !(200..300).contains(&s) {
            return Err(format!("Calendar server error {s}"));
        }
        Ok(our_prop(&t, name))
    }

    /// Saves the team property on a calendar.
    pub async fn set_team(&self, url: &str, json: &str) -> Result<(), String> {
        let body = format!(
            r#"<?xml version="1.0" encoding="utf-8"?><D:propertyupdate xmlns:D="DAV:" xmlns:A="{TEAM_NS}"><D:set><D:prop><A:team>{}</A:team></D:prop></D:set></D:propertyupdate>"#,
            xml_text(json)
        );
        let (s, t) = Self::check(self.req("PROPPATCH", url).header("Content-Type", "application/xml").body(body).send().await).await?;
        if (200..300).contains(&s) && (s != 207 || t.contains(" 200 ")) {
            Ok(())
        } else {
            Err(format!("Couldn't save the team to the calendar ({s})"))
        }
    }

    pub async fn delete(&self, url: &str) -> Result<(), String> {
        let (s, _) = Self::check(self.req("DELETE", url).send().await).await?;
        if (200..300).contains(&s) || s == 404 { Ok(()) } else { Err(format!("Couldn't delete from the calendar ({s})")) }
    }
}

/// The collection one level up, with a trailing slash.
fn parent_url(url: &str) -> String {
    let t = url.trim_end_matches('/');
    match t.rfind('/') {
        Some(i) => format!("{}/", &t[..i]),
        None => url.to_string(),
    }
}

/// Absolute URL for an href the server returned.
fn absolute(base: &str, href: &str) -> String {
    if href.starts_with("http") {
        return href.to_string();
    }
    match reqwest::Url::parse(base).and_then(|b| b.join(href)) {
        Ok(u) => u.to_string(),
        Err(_) => href.to_string(),
    }
}

pub fn collection_url(group: &Group, suffix: &str) -> Option<String> {
    let base = group.calendar_url.as_deref()?.trim_end_matches('/');
    let prefix = group.calendar_prefix.as_deref()?;
    Some(format!("{base}/{prefix}-{suffix}/"))
}

async fn sync_one<T, F, G>(
    dav: &CalDav,
    store: &GroupStore,
    group: &Group,
    suffix: &str,
    component: &str,
    local_file: &str,
    to_ics: F,
    from: G,
) -> Result<(), String>
where
    T: Synced + Serialize + for<'de> Deserialize<'de>,
    F: Fn(&T) -> String,
    G: Fn(&Component) -> Option<T>,
{
    let url = collection_url(group, suffix).ok_or("No shared calendar set for this group")?;
    let state_file = format!("sync-{suffix}.json");
    let mut st: SyncState = store.read_cache(&group.id, &state_file).unwrap_or_default();
    let listed = dav.list(&url, component, &format!("{} {}", group.name, if suffix == "todo" { "To-Do" } else { "Timeline" })).await?;
    let mut remote = vec![];
    let mut hrefs = BTreeMap::new();
    for (href, data) in listed {
        for c in parse(&data) {
            if let Some(x) = from(&c) {
                hrefs.insert(x.uid().to_string(), absolute(&url, &href));
                remote.push(x);
            }
        }
    }
    let mut local: Vec<T> = store.read_cache(&group.id, local_file).unwrap_or_default();
    let known: BTreeSet<String> = st.hrefs.keys().cloned().collect();
    for action in plan(&local, &remote, &st.deleted_here, &known) {
        match action {
            Action::Push(x) => {
                let target = hrefs.get(x.uid()).cloned().unwrap_or_else(|| format!("{url}{}.ics", x.uid()));
                dav.put(&target, to_ics(&x)).await?;
                hrefs.insert(x.uid().to_string(), target);
            }
            Action::Pull(x) => {
                local.retain(|l| l.uid() != x.uid());
                local.push(x);
            }
            Action::DeleteRemote(id) => {
                if let Some(h) = hrefs.remove(&id) {
                    dav.delete(&h).await?;
                }
            }
            Action::DeleteLocal(id) => local.retain(|l| l.uid() != id),
        }
    }
    store.write_cache(&group.id, local_file, &local)?;
    st.hrefs = hrefs;
    st.deleted_here.clear();
    st.last_sync = Some(Utc::now());
    st.last_error = None;
    store.write_cache(&group.id, &state_file, &st)
}

/// Remembers a deletion so the next sync removes it from the server too.
pub fn note_deleted(store: &GroupStore, group_id: &str, suffix: &str, id: &str) {
    let file = format!("sync-{suffix}.json");
    let mut st: SyncState = store.read_cache(group_id, &file).unwrap_or_default();
    st.deleted_here.insert(id.to_string());
    let _ = store.write_cache(group_id, &file, &st);
}

/// Shares the group's people and projects through its To-Do calendar; the newer copy wins.
pub async fn sync_team(dav: &CalDav, store: &GroupStore, group: &Group) -> Result<(), String> {
    let url = collection_url(group, "todo").ok_or("No shared calendar set for this group")?;
    let local = crate::team::read(store, &group.id);
    let remote = dav.get_team(&url).await?.and_then(|j| serde_json::from_str::<crate::team::Team>(&j).ok());
    let (keep, push) = crate::team::newer(local.clone(), remote);
    if push {
        let json = serde_json::to_string(&keep).map_err(|e| e.to_string())?;
        dav.set_team(&url, &json).await.map_err(|e| format!("People and projects didn't sync: {e}"))?;
    }
    if keep != local {
        crate::team::write(store, &group.id, &keep)?;
    }
    Ok(())
}

pub async fn sync_group(store: &GroupStore, group: &Group) -> Result<(), String> {
    let user = group.calendar_user.clone().ok_or("No calendar username set for this group")?;
    let pass = groups::get_calendar_password(&group.id)?;
    let dav = CalDav::new(&user, &pass);
    let r1 = sync_one(&dav, store, group, "todo", "VTODO", "todos.json", todo_to_ics, todo_from).await;
    let r2 = sync_one(&dav, store, group, "timeline", "VEVENT", "timeline.json", item_to_ics, item_from).await;
    // The To-Do calendar exists once its own sync worked, so the team rides on it.
    let r3 = if r1.is_ok() { sync_team(&dav, store, group).await } else { Ok(()) };
    let res = r1.and(r2).and(r3);
    if let Err(e) = &res {
        for suffix in ["todo", "timeline"] {
            let file = format!("sync-{suffix}.json");
            let mut st: SyncState = store.read_cache(&group.id, &file).unwrap_or_default();
            st.last_error = Some(e.clone());
            let _ = store.write_cache(&group.id, &file, &st);
        }
    }
    res
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub enabled: bool,
    pub last_sync: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn sync_planner(state: State<'_, AppState>, group_id: String) -> Result<SyncStatus, String> {
    let group = state.store.get(&group_id)?;
    if collection_url(&group, "todo").is_none() {
        return Ok(SyncStatus { enabled: false, last_sync: None, error: None });
    }
    let res = sync_group(&state.store, &group).await;
    let st: SyncState = state.store.read_cache(&group_id, "sync-todo.json").unwrap_or_default();
    Ok(SyncStatus { enabled: true, last_sync: st.last_sync.map(|t| t.to_rfc3339()), error: res.err() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo(id: &str, mins: i64) -> Todo {
        Todo {
            id: id.into(),
            title: format!("Task {id}; with, commas\nand lines"),
            done: false,
            due: Some("2026-12-24".into()),
            assignee: Some("Leon".into()),
            notes: Some("Note".into()),
            steps: vec![TodoStep { title: "Upload".into(), done: true, action: Some("new-post".into()) }],
            timeline_id: Some("c1".into()),
            post_id: Some("p1".into()),
            post_at: Some("2026-12-24T12:00:00.000Z".into()), project: Some("winter-drop".into()),
            updated_at: Some("2026-12-10T12:00:00Z".parse::<DateTime<Utc>>().unwrap() + Duration::minutes(mins)),
        }
    }

    #[test]
    fn todo_round_trips() {
        let t = todo("t1", 0);
        let ics = todo_to_ics(&t);
        assert!(ics.lines().all(|l| l.len() <= 76));
        let back = todo_from(&parse(&ics)[0]).unwrap();
        assert_eq!(back, t);
    }

    #[test]
    fn timeline_round_trips_with_exclusive_end() {
        let i = TimelineItem {
            id: "c1".into(), title: "Winter drop".into(), kind: "campaign".into(),
            start: "2026-12-01".into(), end: Some("2026-12-14".into()), notes: Some("big one".into()),
            post_id: None, post_at: None, project: None,
            updated_at: Some("2026-12-10T12:00:00Z".parse().unwrap()),
        };
        let ics = item_to_ics(&i);
        assert!(ics.contains("DTEND;VALUE=DATE:20261215"));
        assert_eq!(item_from(&parse(&ics)[0]).unwrap(), i);
    }

    #[test]
    fn reads_apple_reminders_style_tasks() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:ABC-1\r\nSUMMARY:Buy tape\r\nDUE;TZID=Europe/London:20261212T090000\r\nSTATUS:COMPLETED\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nSUMMARY:Alarm\r\nEND:VALARM\r\nLAST-MODIFIED:20261210T100000Z\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        let t = todo_from(&parse(ics)[0]).unwrap();
        assert_eq!(t.title, "Buy tape");
        assert_eq!(t.due.as_deref(), Some("2026-12-12"));
        assert!(t.done);
        assert!(t.updated_at.is_some());
    }

    #[test]
    fn plan_newest_wins_and_deletions_carry() {
        let none = BTreeSet::new();
        // edited here later -> push; edited there later -> pull
        assert!(matches!(plan(&[todo("a", 5)], &[todo("a", 1)], &none, &none)[0], Action::Push(_)));
        assert!(matches!(plan(&[todo("a", 1)], &[todo("a", 5)], &none, &none)[0], Action::Pull(_)));
        assert!(plan(&[todo("a", 1)], &[todo("a", 1)], &none, &none).is_empty());
        // new here -> push; new there -> pull
        assert!(matches!(plan(&[todo("n", 0)], &[], &none, &none)[0], Action::Push(_)));
        assert!(matches!(plan::<Todo>(&[], &[todo("n", 0)], &none, &none)[0], Action::Pull(_)));
        // deleted on the server since last sync -> delete here
        let known = BTreeSet::from(["k".to_string()]);
        assert_eq!(plan(&[todo("k", 0)], &[], &none, &known), vec![Action::DeleteLocal("k".into())]);
        // deleted here -> delete there
        let del = BTreeSet::from(["d".to_string()]);
        assert_eq!(plan::<Todo>(&[], &[todo("d", 0)], &del, &none), vec![Action::DeleteRemote("d".into())]);
    }

    #[test]
    fn reads_multistatus() {
        let xml = r#"<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response><href>/team/w-todo/a.ics</href><propstat><prop><getetag>"1"</getetag><C:calendar-data>BEGIN:VCALENDAR&#13;
BEGIN:VTODO&#13;
UID:a&#13;
SUMMARY:x &amp; y&#13;
END:VTODO&#13;
END:VCALENDAR&#13;
</C:calendar-data></prop></propstat></response></multistatus>"#;
        let m = multistatus(xml);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].0, "/team/w-todo/a.ics");
        assert_eq!(todo_from(&parse(&m[0].1)[0]).unwrap().title, "x & y");
        assert_eq!(absolute("https://cal.weirdose.com/team/w-todo/", &m[0].0), "https://cal.weirdose.com/team/w-todo/a.ics");
    }

    #[test]
    fn reads_the_team_property() {
        let x = r#"<multistatus xmlns="DAV:" xmlns:ns1="https://weirdose.com/ns/autoscheduler"><response><href>/team/w-todo/</href><propstat><prop><ns1:team>{"people":[{"id":"jem","name":"Jem &amp; co","color":"pink"}]}</ns1:team></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"#;
        let j = team_prop(x).unwrap();
        let t: crate::team::Team = serde_json::from_str(&j).unwrap();
        assert_eq!(t.people[0].name, "Jem & co");
        let none = r#"<multistatus xmlns="DAV:" xmlns:ns1="https://weirdose.com/ns/autoscheduler"><response><propstat><prop><ns1:team /></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>"#;
        assert_eq!(team_prop(none), None);
    }

    #[tokio::test]
    async fn team_goes_up_when_the_server_has_none() {
        let mut server = mockito::Server::new_async().await;
        let find = server.mock("PROPFIND", "/team/w-todo/").with_status(207)
            .with_body(r#"<multistatus xmlns="DAV:" xmlns:ns1="https://weirdose.com/ns/autoscheduler"><response><propstat><prop><ns1:team /></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>"#)
            .create_async().await;
        let patch = server.mock("PROPPATCH", "/team/w-todo/").match_body(mockito::Matcher::Regex("Leon".into())).with_status(207)
            .with_body(r#"<multistatus xmlns="DAV:"><response><propstat><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"#)
            .create_async().await;
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let g = store
            .save(Group { id: String::new(), name: "W".into(), server: "https://p.example".into(), customer_id: None,
                calendar_url: Some(format!("{}/team", server.url())), calendar_user: Some("leon".into()), calendar_prefix: Some("w".into()) })
            .unwrap();
        sync_team(&CalDav::new("leon", "pw"), &store, &g).await.unwrap();
        find.assert_async().await;
        patch.assert_async().await;
    }

    #[tokio::test]
    async fn syncs_against_a_server() {
        let mut server = mockito::Server::new_async().await;
        let list = server.mock("REPORT", "/team/w-todo/").with_status(207).with_body(r#"<multistatus xmlns="DAV:"></multistatus>"#).create_async().await;
        let put = server.mock("PUT", "/team/w-todo/t1.ics").match_header("authorization", mockito::Matcher::Regex("^Basic ".into())).with_status(201).create_async().await;
        let mk = server.mock("REPORT", "/team/w-timeline/").with_status(404).create_async().await;
        let mkcal_missing = server.mock("MKCALENDAR", "/team/w-timeline/").with_status(409).expect(1).create_async().await;
        let mkcol = server.mock("MKCOL", "/team/").with_status(201).create_async().await;
        let mkcal = server.mock("MKCALENDAR", "/team/w-timeline/").with_status(201).create_async().await;
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let g = store
            .save(Group { id: String::new(), name: "W".into(), server: "https://p.example".into(), customer_id: None,
                calendar_url: Some(format!("{}/team", server.url())), calendar_user: Some("leon".into()), calendar_prefix: Some("w".into()) })
            .unwrap();
        store.write_cache(&g.id, "todos.json", &vec![todo("t1", 0)]).unwrap();
        let dav = CalDav::new("leon", "pw");
        sync_one(&dav, &store, &g, "todo", "VTODO", "todos.json", todo_to_ics, todo_from).await.unwrap();
        // First MKCALENDAR fails with 409 because /team/ is missing; the parent is made and the retry works.
        sync_one(&dav, &store, &g, "timeline", "VEVENT", "timeline.json", item_to_ics, item_from).await.unwrap();
        list.assert_async().await;
        put.assert_async().await;
        mk.assert_async().await;
        mkcal_missing.assert_async().await;
        mkcol.assert_async().await;
        mkcal.assert_async().await;
        let st: SyncState = store.read_cache(&g.id, "sync-todo.json").unwrap();
        assert!(st.hrefs.contains_key("t1"));
    }
}
