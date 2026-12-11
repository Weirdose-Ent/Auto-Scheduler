//! Requirement 12: every team member accepts the Privacy Policy and Terms before
//! first use. The record (who, which version, when) is kept on this computer.
//! Bump POLICY_VERSION whenever either page changes, and everyone is asked again.

use crate::commands::AppState;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::State;

pub const POLICY_VERSION: &str = "2026-12-08";
pub const PRIVACY_URL: &str = "https://weirdose.co.uk/privacy-policy/";
pub const TERMS_URL: &str = "https://weirdose.co.uk/terms/";
const FILE: &str = "policy-acceptance.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Acceptance {
    pub name: String,
    pub version: String,
    pub accepted_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyStatus {
    pub version: String,
    pub privacy_url: String,
    pub terms_url: String,
    /// True when the latest acceptance on this computer matches the current version.
    pub accepted: bool,
    pub last: Option<Acceptance>,
    /// Every acceptance on this computer, newest first (shown in the profile menu).
    pub history: Vec<Acceptance>,
}

/// Every acceptance ever made on this computer, oldest first.
fn history(state: &AppState) -> Vec<Acceptance> {
    std::fs::read(state.store.app_file(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn status_from(history: &[Acceptance]) -> PolicyStatus {
    let last = history.last().cloned();
    PolicyStatus {
        version: POLICY_VERSION.into(),
        privacy_url: PRIVACY_URL.into(),
        terms_url: TERMS_URL.into(),
        accepted: last.as_ref().is_some_and(|a| a.version == POLICY_VERSION),
        last,
        history: history.iter().rev().cloned().collect(),
    }
}

#[tauri::command(async)]
pub fn policy_status(state: State<AppState>) -> PolicyStatus {
    status_from(&history(&state))
}

#[tauri::command(async)]
pub fn accept_policy(state: State<AppState>, name: String, version: String) -> Result<PolicyStatus, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Please type your name.".into());
    }
    if version != POLICY_VERSION {
        return Err("The policy changed while this screen was open. Please read it again.".into());
    }
    let mut all = history(&state);
    all.push(Acceptance { name, version, accepted_at: Utc::now() });
    let path = state.store.app_file(FILE);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, serde_json::to_vec_pretty(&all).unwrap()).map_err(|e| e.to_string())?;
    Ok(status_from(&all))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acc(v: &str) -> Acceptance {
        Acceptance { name: "Leon".into(), version: v.into(), accepted_at: Utc::now() }
    }

    #[test]
    fn nothing_accepted_yet() {
        let s = status_from(&[]);
        assert!(!s.accepted);
        assert!(s.last.is_none());
    }

    #[test]
    fn current_version_accepted() {
        assert!(status_from(&[acc(POLICY_VERSION)]).accepted);
    }

    #[test]
    fn history_is_newest_first() {
        let s = status_from(&[acc("2020-01-01"), acc(POLICY_VERSION)]);
        assert_eq!(s.history.len(), 2);
        assert_eq!(s.history[0].version, POLICY_VERSION);
    }

    #[test]
    fn old_version_asks_again() {
        let s = status_from(&[acc(POLICY_VERSION), acc("2020-01-01")]);
        assert!(!s.accepted);
        let s = status_from(&[acc("2020-01-01")]);
        assert!(!s.accepted);
    }
}
