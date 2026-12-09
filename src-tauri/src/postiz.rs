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
}

#[derive(Debug, Deserialize)]
struct PostsResponse {
    posts: Vec<Post>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Media {
    pub id: String,
    pub path: String,
}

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
}

/// Default per-platform settings for short-form video. TikTok always goes as
/// an inbox draft (UPLOAD) per the team's decision; the owner finishes it in TikTok.
pub fn default_settings(identifier: &str, title: Option<&str>, content: &str) -> Value {
    let fallback_title: String = content.lines().next().unwrap_or("").chars().take(100).collect();
    let title = title.filter(|t| !t.trim().is_empty()).map(str::to_string).unwrap_or(fallback_title);
    match identifier {
        "instagram" | "instagram-standalone" => json!({ "__type": identifier, "post_type": "post" }),
        "facebook" => json!({ "__type": "facebook" }),
        "youtube" => {
            let mut t: String = title.chars().take(100).collect();
            if t.chars().count() < 2 {
                t = "Short".into();
            }
            json!({ "__type": "youtube", "title": t, "type": "public", "selfDeclaredMadeForKids": "no" })
        }
        "tiktok" => json!({
            "__type": "tiktok",
            "title": title.chars().take(90).collect::<String>(),
            "privacy_level": "PUBLIC_TO_EVERYONE",
            "duet": false, "stitch": false, "comment": true,
            "autoAddMusic": "no",
            "brand_content_toggle": false, "brand_organic_toggle": false,
            "content_posting_method": "UPLOAD"
        }),
        other => json!({ "__type": other }),
    }
}

/// Builds the POST /posts body. `integrations` must already be checked to
/// belong to the active group.
pub fn build_create_body(new_post: &NewPost, integrations: &[Integration]) -> Value {
    let posts: Vec<Value> = integrations
        .iter()
        .map(|i| {
            json!({
                "integration": { "id": i.id },
                "value": [{ "content": new_post.content, "image": new_post.media }],
                "settings": default_settings(&i.identifier, new_post.title.as_deref(), &new_post.content),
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

pub struct PostizClient {
    base: String,
    api_key: String,
    http: reqwest::Client,
}

impl PostizClient {
    /// `server` is the instance root, e.g. `https://postiz.weirdose.com`.
    pub fn new(server: &str, api_key: &str) -> Self {
        let base = format!("{}/api/public/v1", server.trim_end_matches('/'));
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("http client");
        Self { base, api_key: api_key.to_string(), http }
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<Value, PostizError> {
        let res = req
            .header("Authorization", &self.api_key)
            .send()
            .await
            .map_err(|e| PostizError::Unreachable(e.without_url().to_string()))?;
        let status = res.status().as_u16();
        let body = res.text().await.map_err(|e| PostizError::Decode(e.to_string()))?;
        match status {
            200..=299 => serde_json::from_str(if body.is_empty() { "null" } else { &body })
                .map_err(|e| PostizError::Decode(e.to_string())),
            401 => Err(PostizError::Unauthorized),
            429 => Err(PostizError::RateLimited),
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
    pub async fn upload(&self, file_name: &str, bytes: Vec<u8>) -> Result<Media, PostizError> {
        let part = reqwest::multipart::Part::bytes(bytes).file_name(file_name.to_string());
        let form = reqwest::multipart::Form::new().part("file", part);
        let req = self.http.post(format!("{}/upload", self.base)).multipart(form);
        Self::parse(self.send(req).await?)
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
        Integration { id: id.into(), name: id.into(), identifier: identifier.into(), picture: None, disabled: false, profile: None }
    }

    #[test]
    fn tiktok_always_goes_as_inbox_draft() {
        let s = default_settings("tiktok", None, "Hook line\nmore");
        assert_eq!(s["content_posting_method"], "UPLOAD");
        assert_eq!(s["title"], "Hook line");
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
            media: vec![Media { id: "m1".into(), path: "https://media.weirdose.com/x.mp4".into() }],
            title: None,
        };
        let body = build_create_body(&np, &[integ("a", "instagram"), integ("b", "facebook")]);
        assert_eq!(body["type"], "schedule");
        assert_eq!(body["date"], "2026-12-14T10:00:00.000Z");
        assert_eq!(body["posts"].as_array().unwrap().len(), 2);
        assert_eq!(body["posts"][0]["settings"]["post_type"], "post");
        assert_eq!(body["posts"][1]["value"][0]["image"][0]["id"], "m1");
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
    async fn maps_401_and_ignores_404_on_delete() {
        let mut server = mockito::Server::new_async().await;
        server.mock("GET", "/api/public/v1/integrations").with_status(401).create_async().await;
        server.mock("DELETE", "/api/public/v1/posts/gone").with_status(404).create_async().await;
        let c = PostizClient::new(&server.url(), "bad");
        assert!(matches!(c.integrations(None).await, Err(PostizError::Unauthorized)));
        assert!(c.delete_post("gone").await.is_ok());
    }
}
