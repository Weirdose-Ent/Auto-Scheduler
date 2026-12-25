//! Groups: each Group is a separate set of accounts (e.g. one owner's brand).
//! Requirement 10: data is never combined across groups. So:
//! - every command takes one group id and only ever touches that group;
//! - each group has its own Postiz API key (OS keychain) and optional Postiz customer id;
//! - each group's offline cache lives in its own folder;
//! - posts/accounts that don't belong to the group are dropped, and a post can
//!   only be created for accounts that belong to the group.

use crate::postiz::{Integration, Post};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const KEYCHAIN_SERVICE: &str = "com.weirdose.autoscheduler";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    /// Postiz instance root, e.g. https://postiz.weirdose.com
    pub server: String,
    /// Postiz "customer" id that holds this group's channels (optional).
    #[serde(default)]
    pub customer_id: Option<String>,
    /// Shared calendar folder on Radicale, e.g. https://cal.weirdose.com/team
    #[serde(default)]
    pub calendar_url: Option<String>,
    /// This person's Radicale login (password is in the keychain).
    #[serde(default)]
    pub calendar_user: Option<String>,
    /// Name the group's calendars start with, e.g. "weirdose" -> weirdose-todo, weirdose-timeline.
    #[serde(default)]
    pub calendar_prefix: Option<String>,
}

/// "Weirdose Ent." -> "weirdose-ent"
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "group".into() } else { out }
}

pub struct GroupStore {
    root: PathBuf,
}

impl GroupStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn index(&self) -> PathBuf {
        self.root.join("groups.json")
    }

    pub fn list(&self) -> Vec<Group> {
        fs::read_to_string(self.index())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn write(&self, groups: &[Group]) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let json = serde_json::to_string_pretty(groups).map_err(|e| e.to_string())?;
        fs::write(self.index(), json).map_err(|e| e.to_string())
    }

    pub fn get(&self, id: &str) -> Result<Group, String> {
        self.list().into_iter().find(|g| g.id == id).ok_or_else(|| "Unknown group".to_string())
    }

    pub fn save(&self, mut group: Group) -> Result<Group, String> {
        if group.name.trim().is_empty() {
            return Err("Give the group a name".into());
        }
        if !group.server.starts_with("https://") && !group.server.starts_with("http://localhost") {
            return Err("The Postiz address must start with https://".into());
        }
        group.server = group.server.trim_end_matches('/').to_string();
        group.customer_id = group.customer_id.filter(|c| !c.trim().is_empty());
        group.calendar_url = group.calendar_url.map(|u| u.trim().trim_end_matches('/').to_string()).filter(|u| !u.is_empty());
        if let Some(u) = &group.calendar_url {
            if !u.starts_with("https://") && !u.starts_with("http://localhost") && !u.starts_with("http://127.0.0.1") {
                return Err("The calendar address must start with https://".into());
            }
        }
        group.calendar_user = group.calendar_user.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
        let prefix = group.calendar_prefix.as_deref().map(slug).filter(|p| p != "group" || group.name.trim().is_empty());
        group.calendar_prefix = Some(prefix.unwrap_or_else(|| slug(&group.name)));
        if group.id.is_empty() {
            group.id = uuid::Uuid::new_v4().to_string();
        }
        let mut groups = self.list();
        match groups.iter_mut().find(|g| g.id == group.id) {
            Some(existing) => *existing = group.clone(),
            None => groups.push(group.clone()),
        }
        self.write(&groups)?;
        Ok(group)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        let groups: Vec<Group> = self.list().into_iter().filter(|g| g.id != id).collect();
        self.write(&groups)?;
        let _ = fs::remove_dir_all(self.group_dir(id));
        let _ = delete_api_key(id);
        let _ = calendar_entry(id).and_then(|e| e.delete_credential().map_err(|e| e.to_string()));
        Ok(())
    }

    /// A file for this computer's own settings (not tied to any group).
    pub fn app_file(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    pub fn write_app_file<T: Serialize>(&self, name: &str, value: &T) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        write_json(&self.app_file(name), value)
    }

    pub fn read_app_file<T: for<'de> Deserialize<'de>>(&self, name: &str) -> Option<T> {
        fs::read_to_string(self.app_file(name)).ok().and_then(|s| serde_json::from_str(&s).ok())
    }

    /// Each group's private folder for cached data.
    pub fn group_dir(&self, id: &str) -> PathBuf {
        // ids are uuids we generated; refuse anything that could escape the folder
        let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
        self.root.join("groups").join(safe)
    }

    pub fn write_cache<T: Serialize>(&self, id: &str, name: &str, value: &T) -> Result<(), String> {
        let dir = self.group_dir(id);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        write_json(&dir.join(name), value)
    }

    pub fn read_cache<T: for<'de> Deserialize<'de>>(&self, id: &str, name: &str) -> Option<T> {
        fs::read_to_string(self.group_dir(id).join(name)).ok().and_then(|s| serde_json::from_str(&s).ok())
    }
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

fn entry(group_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, &format!("group:{group_id}")).map_err(|e| e.to_string())
}

pub fn set_api_key(group_id: &str, key: &str) -> Result<(), String> {
    entry(group_id)?.set_password(key.trim()).map_err(|e| e.to_string())
}

pub fn get_api_key(group_id: &str) -> Result<String, String> {
    entry(group_id)?
        .get_password()
        .map_err(|_| "No Postiz API key saved for this group yet. Add it in Settings.".to_string())
}

fn calendar_entry(group_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, &format!("calendar:{group_id}")).map_err(|e| e.to_string())
}

pub fn set_calendar_password(group_id: &str, pass: &str) -> Result<(), String> {
    calendar_entry(group_id)?.set_password(pass).map_err(|e| e.to_string())
}

pub fn get_calendar_password(group_id: &str) -> Result<String, String> {
    calendar_entry(group_id)?
        .get_password()
        .map_err(|_| "No calendar password saved for this group yet. Add it in Settings.".to_string())
}

fn meta_entry(group_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, &format!("meta:{group_id}")).map_err(|e| e.to_string())
}

/// Meta (Instagram) access token for skip-rate numbers. Optional.
pub fn set_meta_token(group_id: &str, token: &str) -> Result<(), String> {
    meta_entry(group_id)?.set_password(token.trim()).map_err(|e| e.to_string())
}

pub fn get_meta_token(group_id: &str) -> Option<String> {
    meta_entry(group_id).ok()?.get_password().ok()
}

pub fn delete_api_key(group_id: &str) -> Result<(), String> {
    entry(group_id)?.delete_credential().map_err(|e| e.to_string())
}

/// Returns the requested accounts, or an error if any is not part of the group.
pub fn owned_integrations(requested: &[String], group_accounts: &[Integration]) -> Result<Vec<Integration>, String> {
    if requested.is_empty() {
        return Err("Pick at least one account".into());
    }
    requested
        .iter()
        .map(|id| {
            group_accounts
                .iter()
                .find(|i| &i.id == id && !i.disabled)
                .cloned()
                .ok_or_else(|| "That account isn't part of this group".to_string())
        })
        .collect()
}

/// Drops any post whose account isn't in the group (belt and braces on top of
/// the Postiz customer filter).
pub fn posts_for_group(posts: Vec<Post>, group_accounts: &[Integration]) -> Vec<Post> {
    posts
        .into_iter()
        .filter(|p| group_accounts.iter().any(|i| i.id == p.integration.id))
        .collect()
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
            id: id.into(), content: String::new(), publish_date: String::new(), release_url: None,
            state: "QUEUE".into(), error: None,
            integration: PostIntegration { id: acct.into(), provider_identifier: None, name: None, picture: None },
            settings: serde_json::Value::Null, image: serde_json::Value::Null,
        }
    }

    #[test]
    fn cannot_post_to_another_groups_account() {
        let mine = vec![integ("a"), integ("b")];
        assert!(owned_integrations(&["a".into()], &mine).is_ok());
        assert!(owned_integrations(&["a".into(), "zzz".into()], &mine).is_err());
        assert!(owned_integrations(&[], &mine).is_err());
    }

    #[test]
    fn foreign_posts_are_dropped() {
        let kept = posts_for_group(vec![post("1", "a"), post("2", "other")], &[integ("a")]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].id, "1");
    }

    #[test]
    fn caches_are_separate_per_group() {
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let g1 = store.save(Group { id: String::new(), name: "One".into(), server: "https://p.example/".into(), customer_id: None, calendar_url: None, calendar_user: None, calendar_prefix: None }).unwrap();
        let g2 = store.save(Group { id: String::new(), name: "Two".into(), server: "https://p.example".into(), customer_id: Some("c2".into()), calendar_url: None, calendar_user: None, calendar_prefix: None }).unwrap();
        assert_eq!(g1.server, "https://p.example");
        store.write_cache(&g1.id, "posts.json", &vec!["g1 data"]).unwrap();
        assert_eq!(store.read_cache::<Vec<String>>(&g2.id, "posts.json"), None);
        assert_eq!(store.read_cache::<Vec<String>>(&g1.id, "posts.json").unwrap(), vec!["g1 data"]);
        assert_ne!(store.group_dir("../../etc"), tmp.path().join("etc"));
        store.delete(&g1.id).unwrap();
        assert_eq!(store.list().len(), 1);
    }

    #[test]
    fn slugs_and_calendar_prefix() {
        assert_eq!(slug("Weirdose Ent."), "weirdose-ent");
        assert_eq!(slug("  "), "group");
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        let g = store.save(Group { id: String::new(), name: "Weirdose".into(), server: "https://p.example".into(), customer_id: None, calendar_url: Some("https://cal.weirdose.com/team/".into()), calendar_user: Some(" leon ".into()), calendar_prefix: None }).unwrap();
        assert_eq!(g.calendar_prefix.as_deref(), Some("weirdose"));
        assert_eq!(g.calendar_url.as_deref(), Some("https://cal.weirdose.com/team"));
        assert_eq!(g.calendar_user.as_deref(), Some("leon"));
        // renaming the group keeps the same calendars
        let g2 = store.save(Group { name: "Renamed".into(), ..g }).unwrap();
        assert_eq!(g2.calendar_prefix.as_deref(), Some("weirdose"));
        assert!(store.save(Group { id: String::new(), name: "x".into(), server: "https://p".into(), customer_id: None, calendar_url: Some("http://cal".into()), calendar_user: None, calendar_prefix: None }).is_err());
    }

    #[test]
    fn rejects_plain_http() {
        let tmp = tempfile::tempdir().unwrap();
        let store = GroupStore::new(tmp.path().to_path_buf());
        assert!(store.save(Group { id: String::new(), name: "x".into(), server: "http://evil".into(), customer_id: None, calendar_url: None, calendar_user: None, calendar_prefix: None }).is_err());
    }
}
