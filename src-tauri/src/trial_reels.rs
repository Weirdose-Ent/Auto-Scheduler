//! Which Instagram accounts may post trial reels.
//!
//! Instagram only accepts a trial reel from a professional account with 200 or
//! more followers (professional accounts are the only kind Postiz can connect).
//! Below that the post fails when it goes out, so the app blocks the option first.
//!
//! Postiz has no follower total, only new follows per day. The total comes from
//! Meta with the group's Meta token. Without one, the person says whether the
//! account has enough followers, once per account on each computer. A number
//! from Meta always wins over that answer.

use crate::commands::AppState;
use crate::groups::{self, GroupStore};
use crate::postiz::Integration;
use crate::retention::{get, GRAPH};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

pub const MIN_FOLLOWERS: u64 = 200;
const FILE: &str = "trial-reels.json";
/// How long a follower count is trusted, so reaching 200 unlocks the option the same day.
const FRESH_MINUTES: i64 = 60;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    checked_at: Option<DateTime<Utc>>,
    /// Instagram accounts connected at that check.
    checked: BTreeSet<String>,
    /// Account id -> followers, from Meta.
    followers: BTreeMap<String, u64>,
    /// Accounts someone said have enough followers.
    confirmed: BTreeSet<String>,
}

/// What New post shows for one Instagram account.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrialAccess {
    pub account_id: String,
    /// null when it can't be read.
    pub followers: Option<u64>,
    /// null when nobody knows yet: no number from Meta and no answer from the person.
    pub allowed: Option<bool>,
}

fn is_instagram(a: &Integration) -> bool {
    a.identifier.starts_with("instagram")
}

fn access(saved: &Saved, account_id: &str) -> TrialAccess {
    let followers = saved.followers.get(account_id).copied();
    let allowed = match followers {
        Some(n) => Some(n >= MIN_FOLLOWERS),
        None => saved.confirmed.contains(account_id).then_some(true),
    };
    TrialAccess { account_id: account_id.into(), followers, allowed }
}

/// Why these accounts can't get a trial reel, or None if they all can.
fn refusal(saved: &Saved, targets: &[Integration]) -> Option<String> {
    targets.iter().filter(|a| is_instagram(a)).find_map(|a| match access(saved, &a.id).allowed {
        Some(true) => None,
        Some(false) => Some(format!("{} has under {MIN_FOLLOWERS} followers, so Instagram won't take a trial reel from it", a.name)),
        None => Some(format!("Trial reels need {MIN_FOLLOWERS} or more followers. Confirm that {} has them first", a.name)),
    })
}

pub fn check(store: &GroupStore, group_id: &str, targets: &[Integration]) -> Result<(), String> {
    refusal(&store.read_cache(group_id, FILE).unwrap_or_default(), targets).map_or(Ok(()), Err)
}

fn username(s: &str) -> String {
    s.trim().trim_start_matches('@').to_lowercase()
}

/// {username: followers} from Meta's list of Pages and their Instagram accounts.
fn parse_followers(reply: &Value) -> BTreeMap<String, u64> {
    reply
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|page| page.get("instagram_business_account"))
        .filter_map(|ig| Some((username(ig.get("username")?.as_str()?), ig.get("followers_count")?.as_u64()?)))
        .collect()
}

/// Puts Meta's counts on the group's accounts. An account Meta didn't return
/// loses its old count rather than being judged on it for ever.
fn apply(saved: &mut Saved, accounts: &[Integration], counts: &BTreeMap<String, u64>, now: DateTime<Utc>) {
    saved.followers = accounts
        .iter()
        .filter(|a| is_instagram(a))
        .filter_map(|a| Some((a.id.clone(), *counts.get(&username(a.profile.as_deref()?))?)))
        .collect();
    saved.checked = accounts.iter().filter(|a| is_instagram(a)).map(|a| a.id.clone()).collect();
    saved.checked_at = Some(now);
}

/// Time to ask Meta again? Also straight away when an account was just added.
fn is_stale(saved: &Saved, ids: &[String], now: DateTime<Utc>) -> bool {
    saved.checked_at.is_none_or(|t| now - t > Duration::minutes(FRESH_MINUTES)) || ids.iter().any(|id| !saved.checked.contains(id))
}

#[tauri::command]
pub async fn trial_reel_access(state: State<'_, AppState>, group_id: String) -> Result<Vec<TrialAccess>, String> {
    state.store.get(&group_id)?;
    let accounts: Vec<Integration> = state.store.read_cache(&group_id, "accounts.json").unwrap_or_default();
    let saved: Saved = state.store.read_cache(&group_id, FILE).unwrap_or_default();
    let ids: Vec<String> = accounts.iter().filter(|a| is_instagram(a)).map(|a| a.id.clone()).collect();
    let answer = |s: &Saved| ids.iter().map(|id| access(s, id)).collect();
    if ids.is_empty() || !is_stale(&saved, &ids, Utc::now()) {
        return Ok(answer(&saved));
    }
    let Some(token) = groups::get_meta_token(&group_id) else { return Ok(answer(&saved)) };
    let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let fields = [("fields", "instagram_business_account{username,followers_count}"), ("limit", "100")];
    // If Meta can't be reached, the last counts still stand.
    let Ok(reply) = get(&http, &format!("{GRAPH}/me/accounts"), &token, &fields).await else { return Ok(answer(&saved)) };
    // Read again: someone may have confirmed an account while Meta was answering.
    let mut saved: Saved = state.store.read_cache(&group_id, FILE).unwrap_or_default();
    apply(&mut saved, &accounts, &parse_followers(&reply), Utc::now());
    state.store.write_cache(&group_id, FILE, &saved)?;
    Ok(answer(&saved))
}

/// The person says this account has enough followers.
#[tauri::command(async)]
pub fn confirm_trial_reels(state: State<AppState>, group_id: String, account_id: String) -> Result<TrialAccess, String> {
    state.store.get(&group_id)?;
    let accounts: Vec<Integration> = state.store.read_cache(&group_id, "accounts.json").unwrap_or_default();
    groups::owned_integrations(std::slice::from_ref(&account_id), &accounts)?;
    let mut saved: Saved = state.store.read_cache(&group_id, FILE).unwrap_or_default();
    saved.confirmed.insert(account_id.clone());
    state.store.write_cache(&group_id, FILE, &saved)?;
    Ok(access(&saved, &account_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn account(id: &str, identifier: &str, profile: &str) -> Integration {
        serde_json::from_value(json!({ "id": id, "name": id, "identifier": identifier, "profile": profile })).unwrap()
    }

    fn checked(followers: u64) -> Saved {
        let mut s = Saved::default();
        apply(&mut s, &[account("ig", "instagram", "@Weirdose")], &BTreeMap::from([("weirdose".to_string(), followers)]), Utc::now());
        s
    }

    #[test]
    fn two_hundred_followers_is_the_line() {
        let ig = [account("ig", "instagram", "weirdose")];
        assert_eq!(access(&checked(199), "ig").allowed, Some(false));
        assert!(refusal(&checked(199), &ig).unwrap().contains("under 200"));
        assert_eq!(access(&checked(200), "ig").allowed, Some(true));
        assert_eq!(refusal(&checked(200), &ig), None);
    }

    #[test]
    fn unknown_until_confirmed_and_metas_number_wins() {
        let ig = [account("ig", "instagram-standalone", "weirdose")];
        let mut s = Saved::default();
        assert_eq!(access(&s, "ig").allowed, None);
        assert!(refusal(&s, &ig).unwrap().contains("Confirm"));
        s.confirmed.insert("ig".into());
        assert_eq!(refusal(&s, &ig), None);
        let mut low = checked(50);
        low.confirmed.insert("ig".into());
        assert_eq!(access(&low, "ig").allowed, Some(false));
    }

    #[test]
    fn one_small_account_blocks_the_post_but_other_platforms_dont() {
        let mut s = checked(500);
        s.followers.insert("small".into(), 12);
        let targets = [account("ig", "instagram", "a"), account("tt", "tiktok", "b"), account("small", "instagram", "c")];
        assert!(refusal(&s, &targets).unwrap().starts_with("small has under 200"));
        assert_eq!(refusal(&s, &targets[..2]), None);
    }

    #[test]
    fn reads_metas_reply() {
        let counts = parse_followers(&json!({ "data": [
            { "id": "1", "instagram_business_account": { "id": "9", "username": "Weirdose", "followers_count": 340 } },
            { "id": "2" },
            { "id": "3", "instagram_business_account": { "id": "8", "username": "hidden" } }
        ]}));
        assert_eq!(counts, BTreeMap::from([("weirdose".to_string(), 340)]));
    }

    #[test]
    fn checks_again_after_an_hour_or_for_a_new_account() {
        let s = checked(150);
        let now = Utc::now();
        assert!(is_stale(&Saved::default(), &["ig".into()], now));
        assert!(!is_stale(&s, &["ig".into()], now));
        assert!(is_stale(&s, &["ig".into(), "new".into()], now));
        assert!(is_stale(&s, &["ig".into()], now + Duration::minutes(61)));
    }
}
