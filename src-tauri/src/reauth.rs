//! Requirement 11: remind the team 7 days before an account's sign-in runs out.
//! YouTube sign-ins for our app must be renewed every 30 days. Postiz doesn't
//! say when an account was connected, so the app counts from the first time it
//! saw the account (or from when someone marks it as reconnected).

use crate::commands::AppState;
use crate::groups;
use crate::postiz::{Integration, PostizClient};
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::State;

pub const SEEN: &str = "accounts-connected.json";
pub const WARN_DAYS: i64 = 7;

/// Days a platform's sign-in lasts before it has to be renewed, if it expires on a fixed clock.
pub fn lifetime_days(platform: &str) -> Option<i64> {
    match platform {
        "youtube" => Some(30),
        _ => None,
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReauthItem {
    pub account_id: String,
    pub name: String,
    pub platform: String,
    /// "expired" (Postiz says reconnect now) | "soon" | "ok"
    pub status: String,
    pub connected_since: Option<String>,
    pub due: Option<String>,
    pub days_left: Option<i64>,
}

pub fn assess(accounts: &[Integration], seen: &BTreeMap<String, DateTime<Utc>>, now: DateTime<Utc>) -> Vec<ReauthItem> {
    accounts
        .iter()
        .filter(|a| !a.disabled)
        .map(|a| {
            let since = seen.get(&a.id).copied();
            let due = match (since, lifetime_days(&a.identifier)) {
                (Some(s), Some(d)) => Some(s + Duration::days(d)),
                _ => None,
            };
            let days_left = due.map(|d| (d - now).num_days());
            let status = if a.refresh_needed || days_left.is_some_and(|d| d < 0) {
                "expired"
            } else if days_left.is_some_and(|d| d <= WARN_DAYS) {
                "soon"
            } else {
                "ok"
            };
            ReauthItem {
                account_id: a.id.clone(),
                name: a.name.clone(),
                platform: a.identifier.clone(),
                status: status.into(),
                connected_since: since.map(|s| s.format("%Y-%m-%d").to_string()),
                due: due.map(|d| d.format("%Y-%m-%d").to_string()),
                days_left,
            }
        })
        .collect()
}

#[tauri::command]
pub async fn reauth_status(state: State<'_, AppState>, group_id: String) -> Result<Vec<ReauthItem>, String> {
    let group = state.store.get(&group_id)?;
    let key = groups::get_api_key(&group_id)?;
    let client = PostizClient::new(&group.server, &key);
    let accounts = match client.integrations(group.customer_id.as_deref()).await {
        Ok(a) => {
            state.store.write_cache(&group_id, "accounts.json", &a)?;
            a
        }
        Err(_) => state.store.read_cache(&group_id, "accounts.json").unwrap_or_default(),
    };
    let now = Utc::now();
    let mut seen: BTreeMap<String, DateTime<Utc>> = state.store.read_cache(&group_id, SEEN).unwrap_or_default();
    let before = seen.len();
    for a in &accounts {
        seen.entry(a.id.clone()).or_insert(now);
    }
    if seen.len() != before {
        state.store.write_cache(&group_id, SEEN, &seen)?;
    }
    Ok(assess(&accounts, &seen, now))
}

/// Someone reconnected the account in Postiz: restart its clock.
#[tauri::command(async)]
pub fn mark_reconnected(state: State<AppState>, group_id: String, account_id: String) -> Result<(), String> {
    state.store.get(&group_id)?;
    let mut seen: BTreeMap<String, DateTime<Utc>> = state.store.read_cache(&group_id, SEEN).unwrap_or_default();
    seen.insert(account_id, Utc::now());
    state.store.write_cache(&group_id, SEEN, &seen)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acct(id: &str, platform: &str, refresh: bool) -> Integration {
        Integration { id: id.into(), name: id.into(), identifier: platform.into(), picture: None, disabled: false, profile: None, refresh_needed: refresh }
    }

    #[test]
    fn youtube_warns_in_last_week_and_expires_after_30_days() {
        let now: DateTime<Utc> = "2026-12-31T12:00:00Z".parse().unwrap();
        let seen = BTreeMap::from([
            ("fresh".to_string(), now - Duration::days(5)),
            ("soon".to_string(), now - Duration::days(24)),
            ("late".to_string(), now - Duration::days(31)),
            ("ig".to_string(), now - Duration::days(300)),
        ]);
        let r = assess(
            &[acct("fresh", "youtube", false), acct("soon", "youtube", false), acct("late", "youtube", false), acct("ig", "instagram", false), acct("flag", "facebook", true)],
            &seen,
            now,
        );
        let st: Vec<&str> = r.iter().map(|i| i.status.as_str()).collect();
        assert_eq!(st, vec!["ok", "soon", "expired", "ok", "expired"]);
        assert_eq!(r[1].days_left, Some(6));
    }
}

/// Accounts whose sign-in has lapsed: statistics must not be pulled for them
/// until someone reconnects (YouTube's 30-day rule, requirement 11).
pub fn lapsed_ids(accounts: &[Integration], seen: &BTreeMap<String, DateTime<Utc>>, now: DateTime<Utc>) -> Vec<String> {
    assess(accounts, seen, now).into_iter().filter(|i| i.status == "expired").map(|i| i.account_id).collect()
}
