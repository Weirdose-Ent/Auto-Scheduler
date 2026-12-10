//! Read-only copy of one Group's data for the phone site (requirement 9).
//! The site reads /g/<groupId>/snapshot.json, so each Group gets its own file
//! and a snapshot never holds another Group's data (requirement 10).
//! Keep in step with mobile/src/snapshot.ts.

use crate::groups::Group;
use crate::postiz::{Integration, Post};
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
    // To-Do, Timeline and Analytics are filled in once those features exist in
    // the desktop app. Until then the site shows "nothing yet".
    pub todos: Vec<serde_json::Value>,
    pub timeline: Vec<serde_json::Value>,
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
    pub refreshed_at: Option<DateTime<Utc>>,
    pub accounts: Vec<serde_json::Value>,
    pub shorts: Vec<serde_json::Value>,
}

/// Builds the snapshot. Only accounts in `accounts` (the Group's own) are
/// included, and posts for any other account are dropped.
pub fn build(group: &Group, accounts: &[Integration], posts: &[Post], fresh: bool, now: DateTime<Utc>) -> Snapshot {
    let accounts: Vec<&Integration> = accounts.iter().filter(|a| !a.disabled).collect();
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
        todos: vec![],
        timeline: vec![],
        analytics: Analytics::default(),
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

/// Writes <out>/groups.json: the group names the site's start page lists.
pub fn write_index(out: &Path, groups: &[GroupRef]) -> Result<(), String> {
    fs::create_dir_all(out).map_err(|e| e.to_string())?;
    let list: Vec<GroupRef> = groups.iter().map(|g| GroupRef { id: site_id(&g.id), name: g.name.clone() }).collect();
    let json = serde_json::to_string(&list).map_err(|e| e.to_string())?;
    fs::write(out.join("groups.json"), json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::postiz::PostIntegration;

    fn integ(id: &str) -> Integration {
        Integration { id: id.into(), name: id.into(), identifier: "instagram".into(), picture: None, disabled: false, profile: None }
    }
    fn post(id: &str, acct: &str) -> Post {
        Post {
            id: id.into(), content: "hi".into(), publish_date: "2026-12-10T18:00:00Z".into(), release_url: None,
            state: "QUEUE".into(), error: None,
            integration: PostIntegration { id: acct.into(), provider_identifier: None, name: None, picture: None },
        }
    }
    fn group(id: &str) -> Group {
        Group { id: id.into(), name: format!("Group {id}"), server: "https://p.example".into(), customer_id: None }
    }

    #[test]
    fn snapshot_only_holds_the_groups_own_posts() {
        let snap = build(&group("g1"), &[integ("a")], &[post("1", "a"), post("2", "other")], true, Utc::now());
        assert_eq!(snap.posts.len(), 1);
        assert_eq!(snap.posts[0].account_id, "a");
        assert_eq!(snap.accounts.len(), 1);
    }

    #[test]
    fn each_group_gets_its_own_file() {
        let tmp = tempfile::tempdir().unwrap();
        let s1 = build(&group("g-1"), &[integ("a")], &[post("1", "a")], true, Utc::now());
        let s2 = build(&group("g-2"), &[integ("b")], &[post("2", "b")], false, Utc::now());
        write(tmp.path(), &s1).unwrap();
        write(tmp.path(), &s2).unwrap();
        let f1 = fs::read_to_string(tmp.path().join("g/g-1/snapshot.json")).unwrap();
        let f2 = fs::read_to_string(tmp.path().join("g/g-2/snapshot.json")).unwrap();
        assert!(f1.contains("\"accountId\":\"a\"") && !f1.contains("\"accountId\":\"b\""));
        assert!(f2.contains("\"accountId\":\"b\"") && !f2.contains("\"accountId\":\"a\""));
        assert!(f1.contains("\"scheduleFresh\":true") && f1.contains("\"generatedAt\""));
    }

    #[test]
    fn group_ids_cannot_escape_the_folder() {
        assert_eq!(site_id("../../etc"), "etc");
    }
}
