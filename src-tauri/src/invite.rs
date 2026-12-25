//! Group invites: Leon presses "Invite" on a group and gets a code plus a
//! separate passcode. A teammate pastes both and the group is set up for them
//! (Postiz address and key, the shared calendar, its calendar names), with no
//! technical steps.
//!
//! The code is the group's settings encrypted with AES-256-GCM under a key
//! derived from the passcode (PBKDF2-SHA256, 600k rounds, random salt). The
//! passcode is 12 random characters (about 60 bits), sent by a different route
//! than the code, so a code seen on its own is useless.

use crate::commands::AppState;
use crate::groups::{self, Group};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::{Rng, RngCore};
use serde::{Deserialize, Serialize};
use tauri::State;

const PREFIX: &str = "AS1-";
const ROUNDS: u32 = 600_000;
/// No 0/O or 1/I/L, so a passcode read out loud or retyped can't be mistaken.
const ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    pub v: u8,
    pub name: String,
    pub server: String,
    pub customer_id: Option<String>,
    pub calendar_url: Option<String>,
    pub calendar_prefix: Option<String>,
    pub calendar_user: Option<String>,
    pub calendar_password: Option<String>,
    pub api_key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    pub code: String,
    pub passcode: String,
}

fn key(passcode: &str, salt: &[u8]) -> [u8; 32] {
    let clean: String = passcode.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase();
    let mut k = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(clean.as_bytes(), salt, ROUNDS, &mut k);
    k
}

pub fn new_passcode() -> String {
    let mut rng = rand::thread_rng();
    let chars: Vec<char> = (0..12).map(|_| ALPHABET[rng.gen_range(0..ALPHABET.len())] as char).collect();
    chars.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

pub fn seal(p: &Payload, passcode: &str) -> Result<String, String> {
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce);
    let cipher = Aes256Gcm::new_from_slice(&key(passcode, &salt)).map_err(|e| e.to_string())?;
    let plain = serde_json::to_vec(p).map_err(|e| e.to_string())?;
    let sealed = cipher.encrypt(Nonce::from_slice(&nonce), plain.as_ref()).map_err(|_| "Couldn't make the invite.".to_string())?;
    let mut out = salt.to_vec();
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Ok(format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(out)))
}

pub fn open(code: &str, passcode: &str) -> Result<Payload, String> {
    let bad = || "That invite code doesn't look right. Copy the whole code again.".to_string();
    let body: String = code.trim().strip_prefix(PREFIX).ok_or_else(bad)?.split_whitespace().collect();
    let bytes = URL_SAFE_NO_PAD.decode(body).map_err(|_| bad())?;
    if bytes.len() < 16 + 12 + 16 {
        return Err(bad());
    }
    let (salt, rest) = bytes.split_at(16);
    let (nonce, sealed) = rest.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(&key(passcode, salt)).map_err(|e| e.to_string())?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce), sealed)
        .map_err(|_| "The passcode doesn't match this invite. Check it and try again.".to_string())?;
    serde_json::from_slice(&plain).map_err(|_| bad())
}

/// Makes an invite for a group. `calendar_user`/`calendar_password` are the
/// teammate's own shared-calendar login, if one has been made for them.
#[tauri::command(async)]
pub fn create_invite(
    state: State<AppState>,
    group_id: String,
    calendar_user: Option<String>,
    calendar_password: Option<String>,
) -> Result<Invite, String> {
    let g = state.store.get(&group_id)?;
    // That key would be this person's own login: hosted groups invite with a one-time code instead.
    if crate::hosted::is_hosted(&g.server) {
        return Err("Invite people to this group from its People list.".into());
    }
    let api_key = groups::get_api_key(&group_id)?;
    let clean = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let payload = Payload {
        v: 1,
        name: g.name,
        server: g.server,
        customer_id: g.customer_id,
        calendar_url: g.calendar_url,
        calendar_prefix: g.calendar_prefix,
        calendar_user: clean(calendar_user),
        calendar_password: clean(calendar_password),
        api_key,
    };
    let passcode = new_passcode();
    Ok(Invite { code: seal(&payload, &passcode)?, passcode })
}

/// Sets up the group from an invite on this computer and returns it.
#[tauri::command(async)]
pub fn accept_invite(state: State<AppState>, code: String, passcode: String) -> Result<Group, String> {
    let p = open(&code, &passcode)?;
    if p.v != 1 {
        return Err("This invite is from a newer version of Daily Dose. Update the app first.".into());
    }
    // Joining the same group twice updates it instead of adding a copy.
    let existing = state.store.list().into_iter().find(|g| g.server == p.server && g.calendar_prefix == p.calendar_prefix && g.name == p.name);
    let group = state.store.save(Group {
        id: existing.map(|g| g.id).unwrap_or_default(),
        name: p.name,
        server: p.server,
        customer_id: p.customer_id,
        calendar_url: if p.calendar_user.is_some() { p.calendar_url } else { None },
        calendar_user: p.calendar_user,
        calendar_prefix: p.calendar_prefix,
    })?;
    groups::set_api_key(&group.id, &p.api_key)?;
    if let Some(pw) = p.calendar_password {
        groups::set_calendar_password(&group.id, &pw)?;
    }
    Ok(group)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> Payload {
        Payload {
            v: 1,
            name: "Weirdose".into(),
            server: "https://postiz.weirdose.com".into(),
            customer_id: None,
            calendar_url: Some("https://cal.weirdose.com/team".into()),
            calendar_prefix: Some("weirdose".into()),
            calendar_user: Some("JemW".into()),
            calendar_password: Some("pw".into()),
            api_key: "secret-key".into(),
        }
    }

    #[test]
    fn round_trip_and_wrong_passcode() {
        let pass = new_passcode();
        assert_eq!(pass.len(), 14);
        let code = seal(&payload(), &pass).unwrap();
        assert!(code.starts_with(PREFIX));
        assert!(!code.contains("secret-key"));
        // typed in lower case, with spaces instead of dashes, and the code wrapped over lines
        let typed = pass.to_lowercase().replace('-', " ");
        let wrapped = format!("{}\n{}", &code[..30], &code[30..]);
        assert_eq!(open(&wrapped, &typed).unwrap(), payload());
        assert!(open(&code, "AAAA-AAAA-AAAA").unwrap_err().contains("passcode"));
        assert!(open("nonsense", &pass).unwrap_err().contains("code"));
    }
}
