//! Read-only copy of one Group's data for the phone site (requirement 9).
//! The site reads /g/<groupId>/snapshot.json, so each Group gets its own file
//! and a snapshot never holds another Group's data (requirement 10).
//! Keep in step with mobile/src/snapshot.ts.

use crate::groups::Group;
use crate::metrics::PostTable;
use crate::planner::{TimelineItem, Todo};
use crate::postiz::{Integration, Post};
use crate::team::Project;
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: u8,
    pub group: GroupRef,
    pub generated_at: DateTime<Utc>,
    pub schedule_fresh: bool,
    pub accounts: Vec<SnapAccount>,
    pub posts: Vec<SnapPost>,
    pub todos: Vec<Todo>,
    pub timeline: Vec<TimelineItem>,
    pub projects: Vec<Project>,
    pub analytics: Analytics,
}

#[derive(Debug, Serialize, Clone)]
pub struct GroupRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct SnapAccount {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub picture: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapPost {
    pub id: String,
    pub account_id: String,
    pub publish_date: String,
    pub state: String,
    pub caption: String,
    pub url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Analytics {
    pub refreshed_at: Option<String>,
    /// The desktop Overview totals for the last 30 days (followers, views, likes...).
    pub overview: Vec<crate::metrics::OverviewItem>,
    pub shorts: Vec<ShortStats>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortStats {
    pub post_id: String,
    pub account_id: String,
    pub title: String,
    pub published_at: String,
    pub views: Option<f64>,
    pub likes: Option<f64>,
    /// Provisional hook score from the analytics table, when there is enough data.
    pub hook_score: Option<f64>,
    pub url: Option<String>,
}

/// First metric whose Postiz label contains one of `words` (labels differ by platform).
fn pick(metrics: &std::collections::BTreeMap<String, f64>, words: &[&str]) -> Option<f64> {
    words.iter().find_map(|w| {
        metrics.iter().find(|(k, _)| k.to_lowercase().contains(w)).map(|(_, v)| *v)
    })
}

/// The group's saved post analytics, limited to the group's own accounts.
/// Test posts ("... please ignore") stay off the phone.
fn is_test_post(caption: &str) -> bool {
    caption.to_lowercase().contains("please ignore")
}

pub fn analytics_from(table: Option<PostTable>, overview: Vec<crate::metrics::OverviewItem>, accounts: &[Integration]) -> Analytics {
    let Some(t) = table else { return Analytics { overview, ..Default::default() } };
    let shorts = t
        .rows
        .into_iter()
        .filter(|r| accounts.iter().any(|a| a.id == r.account_id) && !is_test_post(&r.caption))
        .map(|r| ShortStats {
            views: pick(&r.metrics, &["view", "impression", "play"]),
            likes: pick(&r.metrics, &["like"]),
            title: r.caption.lines().next().unwrap_or("").chars().take(90).collect(),
            post_id: r.post_id,
            account_id: r.account_id,
            published_at: r.published,
            hook_score: r.metrics.get("Hook score").copied(),
            url: r.url,
        })
        .collect();
    Analytics { refreshed_at: t.refreshed_at, overview, shorts }
}

/// Builds the snapshot. Only accounts in `accounts` (the Group's own) are
/// included, and posts for any other account are dropped.
pub struct Parts {
    pub accounts: Vec<Integration>,
    pub posts: Vec<Post>,
    pub todos: Vec<Todo>,
    pub timeline: Vec<TimelineItem>,
    pub projects: Vec<Project>,
    pub analytics: Analytics,
}

pub fn build(group: &Group, parts: Parts, fresh: bool, now: DateTime<Utc>) -> Snapshot {
    let Parts { accounts, posts, todos, timeline, projects, mut analytics } = parts;
    let accounts: Vec<Integration> = accounts.into_iter().filter(|a| !a.disabled).collect();
    let posts = posts
        .iter()
        .filter(|p| accounts.iter().any(|a| a.id == p.integration.id))
        .map(|p| SnapPost {
            id: p.id.clone(),
            account_id: p.integration.id.clone(),
            publish_date: p.publish_date.clone(),
            state: p.state.clone(),
            caption: p.content.clone(),
            url: p.release_url.clone(),
            error: p.error.clone(),
        })
        .collect();
    analytics.shorts.retain(|s| accounts.iter().any(|a| a.id == s.account_id));
    Snapshot {
        version: 1,
        group: GroupRef { id: group.id.clone(), name: group.name.clone() },
        generated_at: now,
        schedule_fresh: fresh,
        accounts: accounts
            .iter()
            .map(|a| SnapAccount { id: a.id.clone(), name: a.name.clone(), platform: a.identifier.clone(), picture: a.picture.clone() })
            .collect(),
        posts,
        todos,
        timeline,
        projects,
        analytics,
    }
}

/// Folder name used for a group on the site. Same rule as the app's own cache folders.
pub fn site_id(id: &str) -> String {
    id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect()
}

/// Writes <out>/g/<groupId>/snapshot.json.
pub fn write(out: &Path, snap: &Snapshot) -> Result<(), String> {
    let dir = out.join("g").join(site_id(&snap.group.id));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string(snap).map_err(|e| e.to_string())?;
    fs::write(dir.join("snapshot.json"), json).map_err(|e| e.to_string())
}

/// groups.json's contents: the group names (with site-safe ids) for the start page.
pub fn index_json(groups: &[GroupRef]) -> Result<String, String> {
    let list: Vec<GroupRef> = groups.iter().map(|g| GroupRef { id: site_id(&g.id), name: g.name.clone() }).collect();
    serde_json::to_string(&list).map_err(|e| e.to_string())
}

/// Writes <out>/groups.json: the group names the site's start page lists.
pub fn write_index(out: &Path, groups: &[GroupRef]) -> Result<(), String> {
    fs::create_dir_all(out).map_err(|e| e.to_string())?;
    let json = index_json(groups)?;
    fs::write(out.join("groups.json"), json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::postiz::PostIntegration;

    fn integ(id: &str) -> Integration {
        Integration { id: id.into(), name: id.into(), identifier: "instagram".into(), picture: None, disabled: false, profile: None, refresh_needed: false }
    }
    fn post(id: &str, acct: &str) -> Post {
        Post {
            id: id.into(), content: "hi".into(), publish_date: "2026-12-10T18:00:00Z".into(), release_url: None,
            state: "QUEUE".into(), error: None,
            integration: PostIntegration { id: acct.into(), provider_identifier: None, name: None, picture: None },
            settings: serde_json::Value::Null, image: serde_json::Value::Null,
        }
    }
    fn parts(accts: &[&str], posts: Vec<Post>) -> Parts {
        Parts { accounts: accts.iter().map(|a| integ(a)).collect(), posts, todos: vec![], timeline: vec![], projects: vec![], analytics: Analytics::default() }
    }
    fn group(id: &str) -> Group {
        Group { id: id.into(), name: format!("Group {id}"), server: "https://p.example".into(), customer_id: None, calendar_url: None, calendar_user: None, calendar_prefix: None }
    }

    #[test]
    fn snapshot_only_holds_the_groups_own_posts() {
        let snap = build(&group("g1"), parts(&["a"], vec![post("1", "a"), post("2", "other")]), true, Utc::now());
        assert_eq!(snap.posts.len(), 1);
        assert_eq!(snap.posts[0].account_id, "a");
        assert_eq!(snap.accounts.len(), 1);
    }

    #[test]
    fn snapshot_carries_project_names() {
        let mut p = parts(&["a"], vec![]);
        p.projects = vec![Project { id: "client-meetings".into(), name: "Client meetings".into(), archived: false }];
        let json = serde_json::to_value(build(&group("g1"), p, true, Utc::now())).unwrap();
        assert_eq!(json["projects"][0]["name"], "Client meetings");
        assert_eq!(json["projects"][0]["archived"], false);
    }

    #[test]
    fn each_group_gets_its_own_file() {
        let tmp = tempfile::tempdir().unwrap();
        let s1 = build(&group("g-1"), parts(&["a"], vec![post("1", "a")]), true, Utc::now());
        let s2 = build(&group("g-2"), parts(&["b"], vec![post("2", "b")]), false, Utc::now());
        write(tmp.path(), &s1).unwrap();
        write(tmp.path(), &s2).unwrap();
        let f1 = fs::read_to_string(tmp.path().join("g/g-1/snapshot.json")).unwrap();
        let f2 = fs::read_to_string(tmp.path().join("g/g-2/snapshot.json")).unwrap();
        assert!(f1.contains("\"accountId\":\"a\"") && !f1.contains("\"accountId\":\"b\""));
        assert!(f2.contains("\"accountId\":\"b\"") && !f2.contains("\"accountId\":\"a\""));
        assert!(f1.contains("\"scheduleFresh\":true") && f1.contains("\"generatedAt\""));
    }

    #[test]
    fn analytics_keep_only_the_groups_accounts() {
        let row = |id: &str, acct: &str| crate::metrics::PostRow {
            post_id: id.into(), account_id: acct.into(), account_name: None, platform: None,
            published: "2026-12-01T10:00:00Z".into(), caption: "Hook test\nmore".into(), url: None,
            metrics: [("Impressions".to_string(), 120.0), ("Likes".to_string(), 9.0)].into_iter().collect(),
        };
        let mut test_post = row("3", "a");
        test_post.caption = "Auto Scheduler API test - please ignore".into();
        let table = PostTable { refreshed_at: None, labels: vec![], rows: vec![row("1", "a"), row("2", "other"), test_post] };
        let a = analytics_from(Some(table), vec![], &[integ("a")]);
        assert_eq!(a.shorts.len(), 1);
        assert_eq!(a.shorts[0].views, Some(120.0));
        assert_eq!(a.shorts[0].likes, Some(9.0));
        assert_eq!(a.shorts[0].title, "Hook test");
    }

    #[test]
    fn group_ids_cannot_escape_the_folder() {
        assert_eq!(site_id("../../etc"), "etc");
    }
}
