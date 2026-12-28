//! Thin client for the Postiz Public API (self-hosted).
//!
//! Base URL for a self-hosted instance is `https://<domain>/api/public/v1`.
//! Auth is the raw API key in the `Authorization` header (no "Bearer").
//! Docs: https://docs.postiz.com/public-api

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum PostizError {
    #[error("Can't reach Postiz ({0}). Is the PC on and the tunnel up?")]
    Unreachable(String),
    #[error("Postiz rejected the API key. Check it in Settings.")]
    Unauthorized,
    #[error("Postiz hourly limit reached. Try again later.")]
    RateLimited,
    #[error("Postiz error {status}: {body}")]
    Api { status: u16, body: String },
    #[error("Can't read the file: {0}")]
    File(String),
    #[error("Unexpected reply from Postiz: {0}")]
    Decode(String),
}

/// A connected social account ("channel" in the Postiz UI).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Integration {
    pub id: String,
    pub name: String,
    pub identifier: String,
    #[serde(default)]
    pub picture: Option<String>,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub profile: Option<String>,
    /// Postiz sets this when the platform sign-in has expired.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub refresh_needed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PostIntegration {
    pub id: String,
    #[serde(default)]
    pub provider_identifier: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub picture: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: String,
    #[serde(default)]
    pub content: String,
    pub publish_date: String,
    #[serde(default, rename = "releaseURL")]
    pub release_url: Option<String>,
    /// QUEUE | PUBLISHED | ERROR | DRAFT
    pub state: String,
    #[serde(default)]
    pub error: Option<String>,
    pub integration: PostIntegration,
    /// Platform settings as stored in Postiz (shape depends on the platform).
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub settings: Value,
    /// Attached media; Postiz may send this as an array or a JSON string.
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub image: Value,
}

impl Post {
    /// Media attached to the post, whatever form Postiz returned it in.
    pub fn media(&self) -> Vec<Media> {
        let v = match &self.image {
            Value::String(s) => serde_json::from_str(s).unwrap_or(Value::Null),
            other => other.clone(),
        };
        serde_json::from_value(v).unwrap_or_default()
    }
}

#[derive(Debug, Deserialize)]
struct PostsResponse {
    posts: Vec<Post>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub id: String,
    pub path: String,
    /// Cover frame for a video, in ms (Instagram and TikTok).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_timestamp: Option<u64>,
}

/// Per-platform choices from the "New post" form. Anything left out uses the
/// team default. TikTok goes as an inbox draft unless "Post directly" is picked
/// (team decision: inbox by default). Direct posts follow TikTok's Content
/// Sharing Guidelines, see docs/platform-audits.md.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PlatformOptions {
    /// public | unlisted | private
    pub youtube_privacy: Option<String>,
    pub youtube_made_for_kids: bool,
    pub youtube_tags: Vec<String>,
    pub youtube_thumbnail: Option<Media>,
    /// PUBLIC_TO_EVERYONE | MUTUAL_FOLLOW_FRIENDS | FOLLOWER_OF_CREATOR | SELF_ONLY
    pub tiktok_privacy: Option<String>,
    pub tiktok_allow_comments: Option<bool>,
    pub tiktok_allow_duet: bool,
    pub tiktok_allow_stitch: bool,
    /// Post straight to TikTok (DIRECT_POST) instead of sending an inbox draft.
    pub tiktok_direct_post: bool,
    /// "Disclose commercial content" switch (TikTok direct posts).
    pub tiktok_commercial: bool,
    /// Promotes the creator's own business: labelled "Promotional content".
    pub tiktok_your_brand: bool,
    /// Paid partnership with a third party: labelled "Paid partnership".
    pub tiktok_branded_content: bool,
    /// post | story (a video "post" goes out as a Reel)
    pub instagram_post_type: Option<String>,
    pub instagram_collaborators: Vec<String>,
    /// Post a Reel as an Instagram trial reel (shown to non-followers first).
    pub instagram_trial: bool,
    /// SS_PERFORMANCE (share to followers if it does well) | MANUAL (decide in Instagram)
    pub instagram_graduation: Option<String>,
    /// Cover frame for the video, in seconds from the start.
    pub cover_seconds: Option<f64>,
}

fn pick<'a>(value: &'a Option<String>, allowed: &[&'a str], default: &'a str) -> Result<&'a str, String> {
    match value.as_deref() {
        None | Some("") => Ok(default),
        Some(v) if allowed.contains(&v) => Ok(v),
        Some(v) => Err(format!("\"{v}\" isn't a valid choice")),
    }
}

impl PlatformOptions {
    pub fn validate(&self) -> Result<(), String> {
        pick(&self.youtube_privacy, &["public", "unlisted", "private"], "public")?;
        pick(&self.tiktok_privacy, &TIKTOK_PRIVACY, "PUBLIC_TO_EVERYONE")?;
        pick(&self.instagram_post_type, &["post", "story"], "post")?;
        pick(&self.instagram_graduation, &GRADUATION, "SS_PERFORMANCE")?;
        if self.instagram_trial && self.instagram_post_type.as_deref() == Some("story") {
            return Err("A story can't be a trial reel".into());
        }
        self.validate_tiktok()?;
        if let Some(c) = self.cover_seconds {
            if !(0.0..=3600.0).contains(&c) {
                return Err("Cover frame must be within the video".into());
            }
        }
        Ok(())
    }
}

impl PlatformOptions {
    /// TikTok's rules for direct posts (Content Sharing Guidelines): the person
    /// picks who can view (no default), a commercial disclosure names what it
    /// promotes, and branded content can't be private.
    fn validate_tiktok(&self) -> Result<(), String> {
        if !self.tiktok_direct_post {
            return Ok(());
        }
        let privacy = self.tiktok_privacy.as_deref().filter(|p| !p.is_empty());
        let Some(privacy) = privacy else {
            return Err("Choose who can view the TikTok post".into());
        };
        if self.tiktok_commercial && !self.tiktok_your_brand && !self.tiktok_branded_content {
            return Err("You need to indicate if your content promotes yourself, a third party, or both.".into());
        }
        if self.tiktok_commercial && self.tiktok_branded_content && privacy == "SELF_ONLY" {
            return Err("Branded content visibility cannot be set to private.".into());
        }
        Ok(())
    }
}

const GRADUATION: [&str; 2] = ["SS_PERFORMANCE", "MANUAL"];

const TIKTOK_PRIVACY: [&str; 4] = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreatedPost {
    pub post_id: String,
    pub integration: String,
}

/// What the app's "New post" form sends.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewPost {
    pub integration_ids: Vec<String>,
    pub content: String,
    /// "schedule" | "draft" | "now"
    pub mode: String,
    pub date: DateTime<Utc>,
    #[serde(default)]
    pub media: Vec<Media>,
    /// Used for YouTube (required there) and as the TikTok title.
    #[serde(default)]
    pub title: Option<String>,
    /// Captions that differ from `content`, by platform (e.g. "youtube").
    #[serde(default)]
    pub captions: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub options: PlatformOptions,
}

impl NewPost {
    /// The caption for one platform: its own if it has one, otherwise the shared one.
    pub fn caption_for(&self, identifier: &str) -> &str {
        self.captions.get(identifier).map(String::as_str).unwrap_or(&self.content)
    }
}

/// Per-platform settings for short-form video. TikTok goes as an inbox draft
/// (UPLOAD, team default) unless the form picked "Post directly".
/// Call `PlatformOptions::validate` first; invalid choices fall back to defaults here.
pub fn platform_settings(identifier: &str, title: Option<&str>, content: &str, o: &PlatformOptions) -> Value {
    let fallback_title: String = content.lines().next().unwrap_or("").chars().take(100).collect();
    let title = title.filter(|t| !t.trim().is_empty()).map(str::to_string).unwrap_or(fallback_title);
    match identifier {
        "instagram" | "instagram-standalone" => {
            let mut v = json!({
                "__type": identifier,
                "post_type": pick(&o.instagram_post_type, &["post", "story"], "post").unwrap_or("post"),
            });
            let collabs: Vec<Value> = o
                .instagram_collaborators
                .iter()
                .map(|c| c.trim().trim_start_matches('@'))
                .filter(|c| !c.is_empty())
                .map(|c| json!({ "label": c }))
                .collect();
            if !collabs.is_empty() {
                v["collaborators"] = Value::Array(collabs);
            }
            if o.instagram_trial && v["post_type"] == "post" {
                v["is_trial_reel"] = json!(true);
                v["graduation_strategy"] = json!(pick(&o.instagram_graduation, &GRADUATION, "SS_PERFORMANCE").unwrap_or("SS_PERFORMANCE"));
            }
            v
        }
        "facebook" => json!({ "__type": "facebook" }),
        "youtube" => {
            let mut t: String = title.chars().take(100).collect();
            if t.chars().count() < 2 {
                t = "Short".into();
            }
            let mut v = json!({
                "__type": "youtube",
                "title": t,
                "type": pick(&o.youtube_privacy, &["public", "unlisted", "private"], "public").unwrap_or("public"),
                "selfDeclaredMadeForKids": if o.youtube_made_for_kids { "yes" } else { "no" },
            });
            let tags: Vec<Value> = o
                .youtube_tags
                .iter()
                .map(|t| t.trim())
                .filter(|t| !t.is_empty())
                .map(|t| json!({ "value": t, "label": t }))
                .collect();
            if !tags.is_empty() {
                v["tags"] = Value::Array(tags);
            }
            if let Some(th) = &o.youtube_thumbnail {
                v["thumbnail"] = json!({ "id": th.id, "path": th.path });
            }
            v
        }
        "tiktok" => {
            let commercial = o.tiktok_direct_post && o.tiktok_commercial;
            json!({
                "__type": "tiktok",
                "title": title.chars().take(90).collect::<String>(),
                // Inbox drafts ignore this (the owner picks it in TikTok); direct posts must carry the person's own choice.
                "privacy_level": pick(&o.tiktok_privacy, &TIKTOK_PRIVACY, "SELF_ONLY").unwrap_or("SELF_ONLY"),
                "duet": o.tiktok_allow_duet,
                "stitch": o.tiktok_allow_stitch,
                "comment": o.tiktok_allow_comments.unwrap_or(false),
                "autoAddMusic": "no",
                "brand_organic_toggle": commercial && o.tiktok_your_brand,
                "brand_content_toggle": commercial && o.tiktok_branded_content,
                "content_posting_method": if o.tiktok_direct_post { "DIRECT_POST" } else { "UPLOAD" }
            })
        }
        other => json!({ "__type": other }),
    }
}

/// Defaults only (used by tests and when retrying a post with no stored settings).
pub fn default_settings(identifier: &str, title: Option<&str>, content: &str) -> Value {
    platform_settings(identifier, title, content, &PlatformOptions::default())
}

/// Builds the POST /posts body. `integrations` must already be checked to
/// belong to the active group.
pub fn build_create_body(new_post: &NewPost, integrations: &[Integration]) -> Value {
    let cover_ms = new_post.options.cover_seconds.map(|s| (s * 1000.0).round() as u64);
    let media: Vec<Media> = new_post
        .media
        .iter()
        .cloned()
        .map(|mut m| {
            if cover_ms.is_some() {
                m.thumbnail_timestamp = cover_ms;
            }
            m
        })
        .collect();
    let posts: Vec<Value> = integrations
        .iter()
        .map(|i| {
            let content = new_post.caption_for(&i.identifier);
            json!({
                "integration": { "id": i.id },
                "value": [{ "content": content, "image": media }],
                "settings": platform_settings(&i.identifier, new_post.title.as_deref(), content, &new_post.options),
            })
        })
        .collect();
    json!({
        "type": new_post.mode,
        "date": new_post.date.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "shortLink": false,
        "tags": [],
        "posts": posts,
    })
}

/// A post's platform settings as stored in Postiz (sent as an object or as JSON
/// text), on top of the defaults.
pub fn settings_of(post: &Post, account: &Integration) -> Value {
    let mut settings = default_settings(&account.identifier, None, &post.content);
    let stored = match &post.settings {
        Value::String(s) => serde_json::from_str(s).unwrap_or(Value::Null),
        other => other.clone(),
    };
    if let (Value::Object(base), Value::Object(stored)) = (&mut settings, stored) {
        base.extend(stored);
    }
    settings
}

/// Body for re-sending a failed post: same account, caption and settings, with
/// `media`, published now or at `when`.
pub fn build_retry_body(post: &Post, account: &Integration, media: &[Media], when: Option<DateTime<Utc>>) -> Value {
    let settings = settings_of(post, account);
    let (kind, date) = match when {
        Some(d) => ("schedule", d),
        None => ("now", Utc::now()),
    };
    json!({
        "type": kind,
        "date": date.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "shortLink": false,
        "tags": [],
        "posts": [{
            "integration": { "id": account.id },
            "value": [{ "content": post.content, "image": media }],
            "settings": settings,
        }],
    })
}

/// One connection pool for the whole app, so calls reuse the open HTTPS
/// connection instead of a new handshake through Cloudflare each time.
fn shared_http() -> reqwest::Client {
    static HTTP: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    HTTP.get_or_init(|| reqwest::Client::builder().timeout(Duration::from_secs(30)).build().expect("http client"))
        .clone()
}

/// When Postiz last said "too many requests": (server, unix time it lifts).
/// Until then calls fail straight away, so screens fall back to the saved copy
/// instead of waiting on a request that will be refused.
static LIMITED_UNTIL: std::sync::Mutex<Option<(String, i64)>> = std::sync::Mutex::new(None);

fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

const UPLOAD_TIMEOUT: Duration = Duration::from_secs(45 * 60);
/// Cloudflare refuses requests over 100 MB on our plan, whatever Postiz allows.
/// A little is kept back for the rest of the request.
pub const TUNNEL_LIMIT: u64 = 99_000_000;

/// Is this address on this computer, so nothing sits in between?
pub fn is_local(server: &str) -> bool {
    ["http://localhost", "http://127.0.0.1"]
        .iter()
        .any(|p| server.strip_prefix(p).is_some_and(|rest| rest.is_empty() || rest.starts_with([':', '/'])))
}

/// Where to upload a file of `size` bytes: the group's Postiz, or for a big
/// file the Postiz running on this very computer, if an address for it is set.
pub fn upload_server<'a>(server: &'a str, local: Option<&'a str>, size: u64) -> Result<&'a str, String> {
    if size <= TUNNEL_LIMIT || is_local(server) {
        return Ok(server);
    }
    match local.map(str::trim).filter(|l| !l.is_empty()) {
        Some(l) if is_local(l) => Ok(l),
        Some(_) => Err("The big uploads address in Settings must start with http://localhost or http://127.0.0.1".into()),
        None => Err(format!(
            "This file is {} MB. Files over 99 MB can't go through the internet link to Postiz. Export it smaller (a lower bitrate), or upload it from the computer Postiz runs on, with its address filled in under Settings → Groups → Advanced.",
            size.div_ceil(1_000_000)
        )),
    }
}

pub struct PostizClient {
    base: String,
    api_key: String,
    http: reqwest::Client,
}

impl PostizClient {
    /// `server` is the instance root, e.g. `https://postiz.weirdose.com`.
    pub fn new(server: &str, api_key: &str) -> Self {
        let base = format!("{}/api/public/v1", server.trim_end_matches('/'));
        Self { base, api_key: api_key.to_string(), http: shared_http() }
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<Value, PostizError> {
        if let Some((server, until)) = LIMITED_UNTIL.lock().unwrap().clone() {
            if server == self.base && now_unix() < until {
                return Err(PostizError::RateLimited);
            }
        }
        let res = req
            .header("Authorization", &self.api_key)
            .send()
            .await
            .map_err(|e| PostizError::Unreachable(e.without_url().to_string()))?;
        let status = res.status().as_u16();
        if status == 429 {
            // Postiz sends when the hourly window resets; assume 10 minutes if it doesn't.
            let reset = res
                .headers()
                .get("x-ratelimit-reset")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<i64>().ok())
                .map(|t| if t > 10_000_000_000 { t / 1000 } else { t })
                .filter(|t| *t > now_unix())
                .unwrap_or(now_unix() + 600);
            *LIMITED_UNTIL.lock().unwrap() = Some((self.base.clone(), reset));
        }
        let body = res.text().await.map_err(|e| PostizError::Decode(e.to_string()))?;
        match status {
            200..=299 => serde_json::from_str(if body.is_empty() { "null" } else { &body })
                .map_err(|e| PostizError::Decode(e.to_string())),
            401 => Err(PostizError::Unauthorized),
            429 => Err(PostizError::RateLimited),
            // The tunnel answering for a Postiz that is off or still starting (Cloudflare's own
            // error page), not Postiz itself.
            502..=504 | 520..=530 => Err(PostizError::Unreachable(format!("the link to it answered {status}"))),
            413 => Err(PostizError::Api { status, body: "that file is too big to send".into() }),
            _ => Err(PostizError::Api { status, body: body.chars().take(500).collect() }),
        }
    }

    fn parse<T: serde::de::DeserializeOwned>(v: Value) -> Result<T, PostizError> {
        serde_json::from_value(v).map_err(|e| PostizError::Decode(e.to_string()))
    }

    /// GET /integrations, optionally limited to one Postiz customer.
    pub async fn integrations(&self, customer: Option<&str>) -> Result<Vec<Integration>, PostizError> {
        let mut req = self.http.get(format!("{}/integrations", self.base));
        if let Some(c) = customer {
            req = req.query(&[("group", c)]);
        }
        Self::parse(self.send(req).await?)
    }

    /// GET /posts for a date range, optionally limited to one Postiz customer.
    pub async fn posts(
        &self,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        customer: Option<&str>,
    ) -> Result<Vec<Post>, PostizError> {
        let fmt = |d: DateTime<Utc>| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut q = vec![("startDate", fmt(start)), ("endDate", fmt(end))];
        if let Some(c) = customer {
            q.push(("customer", c.to_string()));
        }
        let req = self.http.get(format!("{}/posts", self.base)).query(&q);
        Ok(Self::parse::<PostsResponse>(self.send(req).await?)?.posts)
    }

    pub async fn create_post(&self, body: &Value) -> Result<Vec<CreatedPost>, PostizError> {
        let req = self.http.post(format!("{}/posts", self.base)).json(body);
        Self::parse(self.send(req).await?)
    }

    pub async fn delete_post(&self, id: &str) -> Result<(), PostizError> {
        let req = self.http.delete(format!("{}/posts/{}", self.base, id));
        match self.send(req).await {
            Ok(_) | Err(PostizError::Api { status: 404, .. }) => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// POST /upload (multipart). Returns the media id + public path for posts.
    /// The file is streamed from disk, and gets far longer than other calls: a
    /// video on a slow connection takes minutes.
    pub async fn upload(&self, path: &std::path::Path) -> Result<Media, PostizError> {
        let part = reqwest::multipart::Part::file(path).await.map_err(|e| PostizError::File(e.to_string()))?;
        let form = reqwest::multipart::Form::new().part("file", part);
        let req = self.http.post(format!("{}/upload", self.base)).timeout(UPLOAD_TIMEOUT).multipart(form);
        Self::parse(self.send(req).await?)
    }

    /// GET /analytics/{integration}?date=<days>
    pub async fn account_analytics(&self, integration_id: &str, days: u32) -> Result<Value, PostizError> {
        let req = self
            .http
            .get(format!("{}/analytics/{}", self.base, integration_id))
            .query(&[("date", days.to_string())]);
        self.send(req).await
    }

    /// GET /analytics/post/{postId}?date=<days>
    pub async fn post_analytics(&self, post_id: &str, days: u32) -> Result<Value, PostizError> {
        let req = self
            .http
            .get(format!("{}/analytics/post/{}", self.base, post_id))
            .query(&[("date", days.to_string())]);
        self.send(req).await
    }

    pub async fn is_connected(&self) -> Result<bool, PostizError> {
        let v = self.send(self.http.get(format!("{}/is-connected", self.base))).await?;
        Ok(v.get("connected").and_then(Value::as_bool).unwrap_or(false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn integ(id: &str, identifier: &str) -> Integration {
        Integration { id: id.into(), name: id.into(), identifier: identifier.into(), picture: None, disabled: false, profile: None, refresh_needed: false }
    }

    #[test]
    fn tiktok_defaults_to_inbox_draft() {
        let s = default_settings("tiktok", None, "Hook line\nmore");
        assert_eq!(s["content_posting_method"], "UPLOAD");
        assert_eq!(s["title"], "Hook line");
    }

    #[test]
    fn tiktok_direct_post_follows_tiktok_rules() {
        let mut o = PlatformOptions { tiktok_direct_post: true, ..Default::default() };
        assert!(o.validate().is_err(), "who can view has no default");
        o.tiktok_privacy = Some("PUBLIC_TO_EVERYONE".into());
        assert!(o.validate().is_ok());
        o.tiktok_commercial = true;
        assert!(o.validate().is_err(), "commercial needs Your brand or Branded content");
        o.tiktok_branded_content = true;
        assert!(o.validate().is_ok());
        o.tiktok_privacy = Some("SELF_ONLY".into());
        assert!(o.validate().is_err(), "branded content can't be private");
        o.tiktok_branded_content = false;
        o.tiktok_your_brand = true;
        assert!(o.validate().is_ok(), "your brand alone may be private");
        o.tiktok_privacy = Some("FOLLOWER_OF_CREATOR".into());
        let s = platform_settings("tiktok", None, "cap", &o);
        assert_eq!(s["content_posting_method"], "DIRECT_POST");
        assert_eq!(s["brand_organic_toggle"], true);
        assert_eq!(s["brand_content_toggle"], false);
        assert_eq!(s["comment"], false, "interactions are off unless ticked");
    }

    #[test]
    fn tiktok_inbox_draft_never_sends_labels() {
        let o = PlatformOptions { tiktok_commercial: true, tiktok_branded_content: true, ..Default::default() };
        assert!(o.validate().is_ok());
        let s = platform_settings("tiktok", None, "cap", &o);
        assert_eq!(s["content_posting_method"], "UPLOAD");
        assert_eq!(s["brand_content_toggle"], false);
    }

    #[test]
    fn youtube_gets_a_valid_title() {
        let long = "x".repeat(150);
        assert_eq!(default_settings("youtube", None, &long)["title"].as_str().unwrap().len(), 100);
        assert_eq!(default_settings("youtube", None, "")["title"], "Short");
        assert_eq!(default_settings("youtube", Some("My title"), "c")["title"], "My title");
    }

    #[test]
    fn create_body_has_one_entry_per_account() {
        let np = NewPost {
            integration_ids: vec!["a".into(), "b".into()],
            content: "Hello".into(),
            mode: "schedule".into(),
            date: "2026-12-14T10:00:00Z".parse().unwrap(),
            media: vec![Media { id: "m1".into(), path: "https://media.weirdose.com/x.mp4".into(), thumbnail_timestamp: None }],
            title: None,
            captions: Default::default(),
            options: PlatformOptions::default(),
        };
        let body = build_create_body(&np, &[integ("a", "instagram"), integ("b", "facebook")]);
        assert_eq!(body["type"], "schedule");
        assert_eq!(body["date"], "2026-12-14T10:00:00.000Z");
        assert_eq!(body["posts"].as_array().unwrap().len(), 2);
        assert_eq!(body["posts"][0]["settings"]["post_type"], "post");
        assert_eq!(body["posts"][1]["value"][0]["image"][0]["id"], "m1");
    }

    #[test]
    fn options_flow_into_settings() {
        let o = PlatformOptions {
            youtube_privacy: Some("unlisted".into()),
            youtube_tags: vec!["shorts".into(), " ".into()],
            youtube_thumbnail: Some(Media { id: "t".into(), path: "https://m/t.jpg".into(), thumbnail_timestamp: None }),
            tiktok_privacy: Some("SELF_ONLY".into()),
            tiktok_allow_comments: Some(false),
            instagram_post_type: Some("story".into()),
            instagram_collaborators: vec!["@friend".into()],
            cover_seconds: Some(2.5),
            ..Default::default()
        };
        assert!(o.validate().is_ok());
        let yt = platform_settings("youtube", Some("T1"), "", &o);
        assert_eq!(yt["type"], "unlisted");
        assert_eq!(yt["tags"].as_array().unwrap().len(), 1);
        assert_eq!(yt["thumbnail"]["id"], "t");
        let tt = platform_settings("tiktok", None, "cap", &o);
        assert_eq!(tt["privacy_level"], "SELF_ONLY");
        assert_eq!(tt["comment"], false);
        assert_eq!(tt["content_posting_method"], "UPLOAD");
        let ig = platform_settings("instagram", None, "cap", &o);
        assert_eq!(ig["post_type"], "story");
        assert!(ig.get("is_trial_reel").is_none(), "stories are never trial reels");
        assert_eq!(ig["collaborators"][0]["label"], "friend");

        let np = NewPost {
            integration_ids: vec!["a".into()], content: "c".into(), mode: "draft".into(),
            date: Utc::now(), media: vec![Media { id: "m".into(), path: "p".into(), thumbnail_timestamp: None }],
            title: None, captions: Default::default(), options: o,
        };
        let body = build_create_body(&np, &[integ("a", "instagram")]);
        assert_eq!(body["posts"][0]["value"][0]["image"][0]["thumbnailTimestamp"], 2500);
    }

    #[test]
    fn bad_choices_are_rejected() {
        let o = PlatformOptions { youtube_privacy: Some("everyone".into()), ..Default::default() };
        assert!(o.validate().is_err());
        let o = PlatformOptions { cover_seconds: Some(-1.0), ..Default::default() };
        assert!(o.validate().is_err());
    }

    #[test]
    fn trial_reels_go_to_postiz() {
        let o = PlatformOptions { instagram_trial: true, instagram_graduation: Some("MANUAL".into()), ..Default::default() };
        o.validate().unwrap();
        let ig = platform_settings("instagram", None, "cap", &o);
        assert_eq!(ig["is_trial_reel"], true);
        assert_eq!(ig["graduation_strategy"], "MANUAL");
        let plain = platform_settings("instagram", None, "cap", &PlatformOptions::default());
        assert!(plain.get("is_trial_reel").is_none());
        let story = PlatformOptions { instagram_trial: true, instagram_post_type: Some("story".into()), ..Default::default() };
        assert!(story.validate().is_err());
        let bad = PlatformOptions { instagram_graduation: Some("SOON".into()), ..Default::default() };
        assert!(bad.validate().is_err());
    }

    #[test]
    fn retry_keeps_settings_and_media() {
        let post: Post = serde_json::from_value(json!({
            "id": "p1", "content": "cap", "publishDate": "2026-12-10T10:00:00.000Z", "state": "ERROR",
            "error": "boom", "integration": { "id": "a" },
            "settings": { "__type": "youtube", "title": "Kept", "type": "private" },
            "image": "[{\"id\":\"m1\",\"path\":\"https://m/v.mp4\"}]"
        })).unwrap();
        let body = build_retry_body(&post, &integ("a", "youtube"), &post.media(), None);
        assert_eq!(body["type"], "now");
        let p = &body["posts"][0];
        assert_eq!(p["settings"]["title"], "Kept");
        assert_eq!(p["settings"]["type"], "private");
        assert_eq!(p["settings"]["selfDeclaredMadeForKids"], "no");
        assert_eq!(p["value"][0]["image"][0]["id"], "m1");
    }

    #[test]
    fn each_platform_can_have_its_own_caption() {
        let np = NewPost {
            integration_ids: vec![], content: "Shared".into(), mode: "schedule".into(), date: Utc::now(), media: vec![], title: None,
            captions: [("youtube".to_string(), "For YouTube".to_string())].into(),
            options: PlatformOptions::default(),
        };
        let b = build_create_body(&np, &[integ("a", "instagram"), integ("b", "youtube")]);
        assert_eq!(b["posts"][0]["value"][0]["content"], "Shared");
        assert_eq!(b["posts"][1]["value"][0]["content"], "For YouTube");
        assert_eq!(b["posts"][1]["settings"]["title"], "For YouTube");
    }

    #[test]
    fn big_files_only_go_to_a_postiz_on_this_computer() {
        let web = "https://postiz.weirdose.com";
        assert_eq!(upload_server(web, None, 50_000_000).unwrap(), web);
        assert!(upload_server(web, None, 200_000_000).unwrap_err().contains("200 MB"));
        assert_eq!(upload_server(web, Some("http://localhost:4007"), 200_000_000).unwrap(), "http://localhost:4007");
        assert_eq!(upload_server(web, Some("http://localhost:4007"), 5).unwrap(), web);
        assert!(upload_server(web, Some("http://localhost.evil.com"), 200_000_000).is_err(), "the key never goes elsewhere");
        assert_eq!(upload_server("http://localhost:4007", None, 200_000_000).unwrap(), "http://localhost:4007");
    }

    #[tokio::test]
    async fn uploads_a_file_from_disk() {
        let mut server = mockito::Server::new_async().await;
        let m = server
            .mock("POST", "/api/public/v1/upload")
            .match_body(mockito::Matcher::Regex("filename=\"clip.mp4\"[\\s\\S]*VIDEO".into()))
            .with_body(r#"{"id":"m","path":"https://m/clip.mp4"}"#)
            .create_async()
            .await;
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("clip.mp4");
        std::fs::write(&f, "VIDEO").unwrap();
        assert_eq!(PostizClient::new(&server.url(), "k").upload(&f).await.unwrap().id, "m");
        m.assert_async().await;
    }

    #[tokio::test]
    async fn sends_raw_key_and_customer_filter() {
        let mut server = mockito::Server::new_async().await;
        let m = server
            .mock("GET", "/api/public/v1/posts")
            .match_header("authorization", "KEY123")
            .match_query(mockito::Matcher::UrlEncoded("customer".into(), "cust1".into()))
            .with_body(r#"{"posts":[{"id":"p1","content":"hi","publishDate":"2026-12-14T10:00:00.000Z","releaseURL":null,"state":"QUEUE","error":null,"integration":{"id":"a","providerIdentifier":"instagram","name":"IG","picture":""}}]}"#)
            .create_async()
            .await;
        let c = PostizClient::new(&server.url(), "KEY123");
        let posts = c.posts(Utc::now(), Utc::now(), Some("cust1")).await.unwrap();
        m.assert_async().await;
        assert_eq!(posts[0].state, "QUEUE");
    }

    #[tokio::test]
    async fn tunnel_error_pages_mean_unreachable() {
        for status in [502, 503, 504, 521, 530] {
            let mut server = mockito::Server::new_async().await;
            server.mock("GET", "/api/public/v1/integrations").with_status(status).with_body("<html>Bad gateway</html>").create_async().await;
            let err = PostizClient::new(&server.url(), "k").integrations(None).await.unwrap_err();
            assert!(matches!(err, PostizError::Unreachable(_)), "{status}: {err}");
            // The Analytics screen looks for this wording to decide whether to keep trying.
            assert!(err.to_string().starts_with("Can't reach Postiz"));
            assert!(!err.to_string().contains("<html>"));
        }
    }

    #[tokio::test]
    async fn maps_401_and_ignores_404_on_delete() {
        let mut server = mockito::Server::new_async().await;
        server.mock("GET", "/api/public/v1/integrations").with_status(401).create_async().await;
        server.mock("DELETE", "/api/public/v1/posts/gone").with_status(404).create_async().await;
        let c = PostizClient::new(&server.url(), "bad");
        assert!(matches!(c.integrations(None).await, Err(PostizError::Unauthorized)));
        assert!(c.delete_post("gone").await.is_ok());
    }
}
