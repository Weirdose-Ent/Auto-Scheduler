//! Notifications on people's phones (Web Push), for the phone site.
//!
//! Someone turns notifications on at view.weirdose.com; the site's worker checks
//! who they are and saves their phone's push address in KV (`push/sub/<hash>`).
//! This app, on the computer that publishes the phone site, works out each
//! person's news (their To-Dos, failed posts) and sends it, encrypted so only
//! that phone can read it (RFC 8291), signed with our own key (VAPID, RFC 8292).
//! Someone taken out of a group's team stops getting that group's news.

use crate::commands::{AppState, RETRIED};
use crate::planner::{Todo, TODOS};
use crate::postiz::Post;
use crate::publish::Kv;
use crate::reminders::{failed_reminders, for_me, todo_reminders_for, Reminder};
use crate::snapshot::site_id;
use crate::team::{self, Team};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use chrono::{DateTime, Local, NaiveDate, Timelike, Utc};
use hkdf::Hkdf;
use p256::ecdsa::signature::Signer;
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{ecdsa, PublicKey, SecretKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;
use std::collections::BTreeMap;

const SUBS: &str = "push/sub/";
/// What each phone has already been told. Never served by the worker.
const STATE: &str = "push/state/";
/// Our signing key. Never served by the worker; only the public half is (push/key.json).
const VAPID: &str = "push/vapid.json";
const PUBLIC_KEY: &str = "push/key.json";
/// Nobody's phone buzzes outside these hours (this computer's time).
const AWAKE: std::ops::Range<u32> = 8..22;
/// The push services browsers use. The worker checks this too.
const HOSTS: [&str; 4] = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

#[derive(Debug, Clone, Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

#[derive(Debug, Clone, Deserialize)]
struct Subscription {
    email: String,
    endpoint: String,
    keys: Keys,
    #[serde(default = "yes")]
    todos: bool,
    #[serde(default = "yes")]
    posts: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Message {
    #[serde(skip)]
    pub key: String,
    pub title: String,
    pub body: String,
    /// The phone site screen it opens.
    pub url: String,
}

/// key -> the day it was sent
type SentLog = BTreeMap<String, NaiveDate>;

pub fn allowed_endpoint(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.port().is_none()
            && u.host_str().is_some_and(|h| HOSTS.iter().any(|a| h == *a || h.strip_suffix(a).is_some_and(|rest| rest.ends_with('.'))))
    })
}

/// Everything about one group that a phone could be told.
pub struct GroupNews<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub team: &'a Team,
    pub todos: &'a [Todo],
    pub posts: &'a [Post],
    pub retried: &'a [String],
    pub only_group: bool,
}

/// What `email` should be told about a group, already sent or not. The same
/// rule as the phone site itself decides whether they may see the group.
fn news_for(g: &GroupNews, email: &str, todos: bool, posts: bool, now: DateTime<Utc>, today: NaiveDate) -> Vec<Message> {
    let viewers = team::viewer_emails(g.team);
    let me = g.team.people.iter().find(|p| p.email.as_deref().is_some_and(|e| e.eq_ignore_ascii_case(email)));
    if me.is_none() && !(viewers.is_empty() && g.only_group) {
        return vec![];
    }
    let me = me.map(|p| p.id.as_str());
    let url = |tab: &str| format!("#/g/{}/{tab}", site_id(g.id));
    let message = |r: Reminder, tab: &str| Message { key: format!("{}:{}", g.id, r.key), title: r.title, body: r.body, url: url(tab) };
    let mut out = vec![];
    if todos {
        for t in g.todos.iter().filter(|t| !t.done && t.assignee.as_deref().is_some_and(|a| !a.trim().is_empty()) && for_me(t, me, g.team)) {
            let who = t.assignee.as_deref().unwrap_or_default().trim();
            let who = g.team.person(who).map_or(who, |p| p.id.as_str());
            out.push(Message {
                key: format!("{}:new:{}:{who}", g.id, t.id),
                title: if me.is_some() { format!("{}: new To-Do for you", g.name) } else { format!("{}: new To-Do", g.name) },
                body: match &t.due {
                    Some(d) => format!("{} (due {})", t.title, NaiveDate::parse_from_str(d, "%Y-%m-%d").map_or(d.clone(), |d| d.format("%-d %b").to_string())),
                    None => t.title.clone(),
                },
                url: url("todo"),
            });
        }
        out.extend(todo_reminders_for(g.name, me, g.todos, g.team, today).into_iter().map(|r| message(r, "todo")));
    }
    if posts {
        out.extend(failed_reminders(g.name, g.posts, g.retried, now).into_iter().map(|r| message(r, "schedule")));
    }
    out
}

fn is_new_todo(key: &str) -> bool {
    key.split(':').nth(1) == Some("new")
}

/// Picks what still needs sending and updates the log. A phone that has only
/// just signed up isn't sent every To-Do that already existed, and several new
/// To-Dos arrive as one notification.
fn unsent(all: Vec<Message>, log: Option<SentLog>, today: NaiveDate) -> (Vec<Message>, SentLog) {
    let first_time = log.is_none();
    let mut log = log.unwrap_or_default();
    let fresh: Vec<Message> = all.iter().filter(|m| !log.contains_key(&m.key)).cloned().collect();
    // Today's date for everything still current, so only finished news ages out.
    for m in &all {
        log.insert(m.key.clone(), today);
    }
    log.retain(|_, d| *d > today - chrono::Duration::days(14));
    let (new_todos, mut send): (Vec<_>, Vec<_>) = fresh.into_iter().partition(|m| is_new_todo(&m.key));
    if !first_time {
        let mut by_group: BTreeMap<String, Vec<Message>> = BTreeMap::new();
        for m in new_todos {
            by_group.entry(m.url.clone()).or_default().push(m);
        }
        for mut group in by_group.into_values() {
            if group.len() > 1 {
                let first = &group[0];
                let title = first.title.replacen(": new To-Do", &format!(": {} new To-Dos", group.len()), 1);
                let mut body = group.iter().take(3).map(|m| m.body.clone()).collect::<Vec<_>>().join(", ");
                if group.len() > 3 {
                    body.push_str(&format!(" and {} more", group.len() - 3));
                }
                group = vec![Message { key: first.key.clone(), title, body, url: first.url.clone() }];
            }
            send.extend(group);
        }
    }
    (send, log)
}

/// Encrypts a message for one phone (RFC 8291, aes128gcm).
fn encrypt(plain: &[u8], p256dh: &str, auth: &str, sender: &SecretKey, salt: [u8; 16]) -> Result<Vec<u8>, String> {
    let bad = |_| "That phone's push keys can't be read".to_string();
    let theirs = B64.decode(p256dh.trim_end_matches('=')).map_err(|_| bad(()))?;
    let auth = B64.decode(auth.trim_end_matches('=')).map_err(|_| bad(()))?;
    let their_key = PublicKey::from_sec1_bytes(&theirs).map_err(|_| bad(()))?;
    let ours = sender.public_key().to_encoded_point(false);
    let shared = p256::ecdh::diffie_hellman(sender.to_nonzero_scalar(), their_key.as_affine());
    let expand = |hk: &Hkdf<Sha256>, info: &[u8], out: &mut [u8]| hk.expand(info, out).map_err(|e| e.to_string());

    let mut info = b"WebPush: info\0".to_vec();
    info.extend(&theirs);
    info.extend(ours.as_bytes());
    let mut ikm = [0u8; 32];
    expand(&Hkdf::new(Some(&auth), shared.raw_secret_bytes()), &info, &mut ikm)?;
    let hk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let (mut key, mut nonce) = ([0u8; 16], [0u8; 12]);
    expand(&hk, b"Content-Encoding: aes128gcm\0", &mut key)?;
    expand(&hk, b"Content-Encoding: nonce\0", &mut nonce)?;

    let mut record = plain.to_vec();
    record.push(2); // last record
    let sealed = Aes128Gcm::new(&key.into()).encrypt(Nonce::from_slice(&nonce), record.as_slice()).map_err(|e| e.to_string())?;
    let mut out = salt.to_vec();
    out.extend(4096u32.to_be_bytes());
    out.push(ours.len() as u8);
    out.extend(ours.as_bytes());
    out.extend(sealed);
    Ok(out)
}

/// The Authorization header that proves the message is from us.
fn vapid_header(endpoint: &str, key: &SecretKey, now: DateTime<Utc>) -> Result<String, String> {
    let origin = reqwest::Url::parse(endpoint).map_err(|e| e.to_string())?.origin().ascii_serialization();
    let part = |v: serde_json::Value| B64.encode(v.to_string());
    let signed = format!(
        "{}.{}",
        part(json!({ "typ": "JWT", "alg": "ES256" })),
        part(json!({ "aud": origin, "exp": now.timestamp() + 12 * 3600, "sub": crate::publish::SITE_URL }))
    );
    let sig: ecdsa::Signature = ecdsa::SigningKey::from(key).sign(signed.as_bytes());
    Ok(format!("vapid t={signed}.{}, k={}", B64.encode(sig.to_bytes()), public_b64(key)))
}

fn public_b64(key: &SecretKey) -> String {
    B64.encode(key.public_key().to_encoded_point(false).as_bytes())
}

/// Our signing key, shared through KV by every computer that publishes. Made the first time.
async fn signing_key(kv: &Kv) -> Result<SecretKey, String> {
    #[derive(Serialize, Deserialize)]
    struct Saved {
        private: String,
    }
    if let Some(text) = kv.get(VAPID).await? {
        let saved: Saved = serde_json::from_str(&text).map_err(|e| format!("The push signing key can't be read: {e}"))?;
        let bytes = B64.decode(saved.private).map_err(|e| e.to_string())?;
        return SecretKey::from_slice(&bytes).map_err(|e| e.to_string());
    }
    let key = SecretKey::random(&mut rand::rngs::OsRng);
    kv.put(VAPID, json!({ "private": B64.encode(key.to_bytes()) }).to_string()).await?;
    kv.put(PUBLIC_KEY, json!({ "publicKey": public_b64(&key) }).to_string()).await?;
    Ok(key)
}

enum Outcome {
    Sent,
    /// The phone turned notifications off or removed the app.
    Gone,
    Failed(String),
}

async fn send(http: &reqwest::Client, sub: &Subscription, m: &Message, key: &SecretKey, now: DateTime<Utc>) -> Outcome {
    let made = (|| {
        let mut salt = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut salt);
        let text = serde_json::to_vec(m).map_err(|e| e.to_string())?;
        let body = encrypt(&text, &sub.keys.p256dh, &sub.keys.auth, &SecretKey::random(&mut rand::rngs::OsRng), salt)?;
        Ok::<_, String>((body, vapid_header(&sub.endpoint, key, now)?))
    })();
    let (body, auth) = match made {
        Ok(x) => x,
        Err(e) => return Outcome::Failed(e),
    };
    let res = http
        .post(&sub.endpoint)
        .timeout(std::time::Duration::from_secs(20))
        .header("Authorization", auth)
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("TTL", "43200")
        .body(body)
        .send()
        .await;
    match res {
        Ok(r) if r.status().is_success() => Outcome::Sent,
        Ok(r) if [404, 410].contains(&r.status().as_u16()) => Outcome::Gone,
        Ok(r) => Outcome::Failed(format!("the push service said {}", r.status())),
        Err(e) => Outcome::Failed(e.without_url().to_string()),
    }
}

/// Sends every phone its news. Does nothing on computers that don't publish the phone site.
pub async fn run(state: &AppState, now: DateTime<Utc>) -> Result<(), String> {
    let Some(kv) = Kv::from_settings(state)? else { return Ok(()) };
    let key = signing_key(&kv).await?;
    if !AWAKE.contains(&now.with_timezone(&Local).hour()) {
        return Ok(());
    }
    let names = kv.list(SUBS).await?;
    if names.is_empty() {
        return Ok(());
    }
    let groups = state.store.list();
    let loaded: Vec<(Team, Vec<Todo>, Vec<Post>, Vec<String>)> = groups
        .iter()
        .map(|g| {
            (
                team::read(&state.store, &g.id),
                state.store.read_cache(&g.id, TODOS).unwrap_or_default(),
                state.store.read_cache(&g.id, "posts.json").unwrap_or_default(),
                state.store.read_cache(&g.id, RETRIED).unwrap_or_default(),
            )
        })
        .collect();
    let today = now.with_timezone(&Local).date_naive();
    let http = reqwest::Client::new();
    let mut problem = None;
    for name in names {
        let Some(sub) = kv.get(&name).await?.and_then(|t| serde_json::from_str::<Subscription>(&t).ok()) else { continue };
        if !allowed_endpoint(&sub.endpoint) {
            continue;
        }
        let all: Vec<Message> = groups
            .iter()
            .zip(&loaded)
            .flat_map(|(g, (team, todos, posts, retried))| {
                let news = GroupNews { id: &g.id, name: &g.name, team, todos, posts, retried, only_group: groups.len() == 1 };
                news_for(&news, &sub.email, sub.todos, sub.posts, now, today)
            })
            .collect();
        let state_name = format!("{STATE}{}", &name[SUBS.len()..]);
        let old: Option<SentLog> = kv.get(&state_name).await?.and_then(|t| serde_json::from_str(&t).ok());
        let (to_send, log) = unsent(all, old.clone(), today);
        // Written before sending: if something breaks, a message is missed rather than repeated every few minutes.
        if old.as_ref() != Some(&log) {
            kv.put(&state_name, serde_json::to_string(&log).map_err(|e| e.to_string())?).await?;
        }
        for m in &to_send {
            match send(&http, &sub, m, &key, now).await {
                Outcome::Sent => {}
                Outcome::Gone => {
                    kv.delete(&name).await?;
                    kv.delete(&state_name).await?;
                    break;
                }
                Outcome::Failed(e) => problem = Some(e),
            }
        }
    }
    problem.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn day(d: &str) -> NaiveDate {
        d.parse().unwrap()
    }
    fn team(emails: bool) -> Team {
        let mut t = team::starter();
        if emails {
            t.people[0].email = Some("leon@x.com".into());
            t.people[1].email = Some("jem@x.com".into());
        }
        t
    }
    fn todo(id: &str, who: Option<&str>, due: Option<&str>) -> Todo {
        serde_json::from_value(json!({ "id": id, "title": id, "assignee": who, "due": due })).unwrap()
    }
    fn news(team: &Team, todos: &[Todo], only: bool, email: &str) -> Vec<Message> {
        let posts: Vec<Post> = vec![serde_json::from_value::<Post>(json!({
            "id": "p", "content": "x", "publishDate": "2026-12-22T09:00:00.000Z", "state": "ERROR", "integration": { "id": "a", "providerIdentifier": "youtube" }
        }))
        .unwrap()];
        let g = GroupNews { id: "g-1", name: "Weirdose", team, todos, posts: &posts, retried: &[], only_group: only };
        news_for(&g, email, true, true, "2026-12-22T12:00:00Z".parse().unwrap(), day("2026-12-22"))
    }

    #[test]
    fn people_get_their_own_todos_and_only_their_groups() {
        let todos = [todo("mine", Some("leon"), Some("2026-12-22")), todo("jems", Some("jem"), None), todo("anyone", None, None)];
        let t = team(true);
        let keys: Vec<_> = news(&t, &todos, true, "LEON@x.com").into_iter().map(|m| m.key).collect();
        assert_eq!(keys, ["g-1:new:mine:leon", "g-1:todo-today:2026-12-22", "g-1:failed:p:2026-12-22"]);
        assert!(news(&t, &todos, true, "left@x.com").is_empty(), "not in the team any more");
        assert!(news(&team(false), &todos, false, "leon@x.com").is_empty(), "no emails set and more than one group");
        assert_eq!(news(&team(false), &todos, true, "leon@x.com").len(), 4, "no emails set, only group: same as the site");
    }

    #[test]
    fn each_thing_is_sent_once() {
        let t = team(true);
        let mut todos = vec![todo("a", Some("leon"), None)];
        let today = day("2026-12-22");
        let (send, log) = unsent(news(&t, &todos, true, "leon@x.com"), None, today);
        assert_eq!(send.iter().map(|m| m.url.as_str()).collect::<Vec<_>>(), ["#/g/g-1/schedule"], "existing To-Dos aren't news on day one");
        let (send, log) = unsent(news(&t, &todos, true, "leon@x.com"), Some(log), today);
        assert!(send.is_empty());
        todos.push(todo("b", Some("leon"), Some("2026-12-24")));
        let (send, log) = unsent(news(&t, &todos, true, "leon@x.com"), Some(log), today);
        assert_eq!((send[0].title.as_str(), send[0].body.as_str()), ("Weirdose: new To-Do for you", "b (due 24 Dec)"));
        todos.extend([todo("c", Some("leon"), None), todo("d", Some("Leon"), None)]);
        let (send, log) = unsent(news(&t, &todos, true, "leon@x.com"), Some(log), today);
        assert_eq!((send.len(), send[0].title.as_str(), send[0].body.as_str()), (1, "Weirdose: 2 new To-Dos for you", "c, d"));
        // A To-Do that stays open for months never counts as new again.
        let (send, _) = unsent(news(&t, &todos, true, "leon@x.com"), Some(log), day("2027-01-04"));
        assert!(send.iter().all(|m| !is_new_todo(&m.key)));
    }

    #[test]
    fn only_real_push_services() {
        for ok in ["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/x", "https://db5p.notify.windows.com/x"] {
            assert!(allowed_endpoint(ok), "{ok}");
        }
        for bad in ["http://fcm.googleapis.com/x", "https://evilpush.apple.com.x.com/", "https://notpush.apple.com/x", "https://localhost/x", "https://fcm.googleapis.com:8443/x", "nope"] {
            assert!(!allowed_endpoint(bad), "{bad}");
        }
    }

    /// The worked example in RFC 8291, section 5 and appendix A.
    #[test]
    fn encrypts_like_the_standard_says() {
        let sender = SecretKey::from_slice(&B64.decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw").unwrap()).unwrap();
        let salt: [u8; 16] = B64.decode("DGv6ra1nlYgDCS1FRnbzlw").unwrap().try_into().unwrap();
        let out = encrypt(
            b"When I grow up, I want to be a watermelon",
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            "BTBZMqHH6r4Tts7J_aSIgg",
            &sender,
            salt,
        )
        .unwrap();
        assert_eq!(
            B64.encode(out),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    #[test]
    fn signs_for_the_push_service() {
        use p256::ecdsa::signature::Verifier;
        let key = SecretKey::random(&mut rand::rngs::OsRng);
        let h = vapid_header("https://web.push.apple.com/abc", &key, Utc::now()).unwrap();
        let (t, k) = h.strip_prefix("vapid t=").unwrap().split_once(", k=").unwrap();
        assert_eq!(k, public_b64(&key));
        let (signed, sig) = t.rsplit_once('.').unwrap();
        let sig = ecdsa::Signature::from_slice(&B64.decode(sig).unwrap()).unwrap();
        ecdsa::VerifyingKey::from(ecdsa::SigningKey::from(&key)).verify(signed.as_bytes(), &sig).unwrap();
        let claims: Value = serde_json::from_slice(&B64.decode(signed.split('.').nth(1).unwrap()).unwrap()).unwrap();
        assert_eq!(claims["aud"], "https://web.push.apple.com");
    }
}
