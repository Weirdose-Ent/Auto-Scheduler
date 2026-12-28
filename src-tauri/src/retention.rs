//! Skip rate and the hook score (P2, requirement 2).
//!
//! Postiz has no skip rate, so it comes straight from each platform:
//! - Instagram Reels: `reels_skip_rate` and `ig_reels_avg_watch_time` from the
//!   Graph API, using a Meta access token saved per group in Settings.
//! - YouTube (`engagedViews` vs `views`) and TikTok (`full_video_watched_rate`)
//!   slot in here once those apps have keys.
//!
//! The hook score ranks each short against the same account's own past shorts
//! (never across accounts, platforms or groups). Provisional formula until real
//! numbers decide the weights (`hook-formula` in the vault).

use crate::postiz::Post;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

pub const GRAPH: &str = "https://graph.facebook.com/v25.0";
pub const SKIP_RATE: &str = "Skip rate %";
pub const AVG_WATCH: &str = "Avg watch time (s)";
pub const HOOK_SCORE: &str = "Hook score";
/// Fewer scored shorts than this on an account: "not enough data yet".
pub const MIN_SHORTS: usize = 5;

/// The part of an Instagram link that identifies the post: its shortcode.
/// `/reel/ABC/`, `/p/ABC/?igsh=…` and `/username/reel/ABC` all give `ABC`.
pub fn ig_shortcode(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next()?;
    let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let i = parts.iter().position(|p| matches!(*p, "reel" | "reels" | "p" | "tv"))?;
    parts.get(i + 1).map(|s| s.to_string())
}

/// Reads one insight value whether Meta sends `values[0].value` or `total_value.value`.
fn insight_value(item: &Value) -> Option<f64> {
    item.pointer("/total_value/value")
        .or_else(|| item.pointer("/values/0/value"))
        .and_then(Value::as_f64)
}

/// {metric name: value} from a media insights reply, converted to the table's labels.
pub fn parse_insights(reply: &Value) -> BTreeMap<String, f64> {
    let mut out = BTreeMap::new();
    for item in reply.get("data").and_then(Value::as_array).into_iter().flatten() {
        let (Some(name), Some(v)) = (item.get("name").and_then(Value::as_str), insight_value(item)) else { continue };
        match name {
            "reels_skip_rate" => {
                // Meta documents a percentage; accept a 0–1 share too.
                out.insert(SKIP_RATE.into(), if v <= 1.0 { v * 100.0 } else { v });
            }
            "ig_reels_avg_watch_time" => {
                out.insert(AVG_WATCH.into(), v / 1000.0);
            }
            _ => {}
        }
    }
    out
}

/// How well the opening held viewers, 0–100 (higher is better), from whichever
/// platform number is present.
pub fn hold_rate(metrics: &BTreeMap<String, f64>) -> Option<f64> {
    if let Some(s) = metrics.get(SKIP_RATE) {
        return Some((100.0 - s).clamp(0.0, 100.0));
    }
    None
}

/// Adds HOOK_SCORE to each post's metrics: its hold rate's percentile among the
/// same account's scored posts. Accounts with fewer than MIN_SHORTS get none.
/// `posts` is (account id, metrics).
pub fn add_hook_scores(posts: &mut [(String, &mut BTreeMap<String, f64>)]) {
    let mut by_account: HashMap<String, Vec<f64>> = HashMap::new();
    for (acc, m) in posts.iter() {
        if let Some(h) = hold_rate(m) {
            by_account.entry(acc.clone()).or_default().push(h);
        }
    }
    for (acc, m) in posts.iter_mut() {
        let (Some(h), Some(all)) = (hold_rate(m), by_account.get(acc.as_str())) else { continue };
        if all.len() < MIN_SHORTS {
            continue;
        }
        // Mid-rank percentile: ties share the score, the best gets close to 100.
        let below = all.iter().filter(|x| **x < h).count() as f64;
        let equal = all.iter().filter(|x| **x == h).count() as f64;
        let score = 100.0 * (below + equal / 2.0) / all.len() as f64;
        m.insert(HOOK_SCORE.into(), score.round());
    }
}

fn graph_error(v: &Value) -> Option<String> {
    v.pointer("/error/message").and_then(Value::as_str).map(|s| format!("Instagram: {s}"))
}

// Errors use without_url: the token is in the query string and must never reach an error message.
pub(crate) async fn get(http: &reqwest::Client, url: &str, token: &str, query: &[(&str, &str)]) -> Result<Value, String> {
    let v: Value = http
        .get(url)
        .query(query)
        .query(&[("access_token", token)])
        .send()
        .await
        .map_err(|e| format!("Instagram: {}", e.without_url()))?
        .json()
        .await
        .map_err(|e| format!("Instagram: {}", e.without_url()))?;
    match graph_error(&v) {
        Some(e) => Err(e),
        None => Ok(v),
    }
}

/// shortcode -> (media id, product type) for every Instagram account the token can see.
async fn ig_media_index(http: &reqwest::Client, token: &str) -> Result<HashMap<String, (String, String)>, String> {
    let pages = get(http, &format!("{GRAPH}/me/accounts"), token, &[("fields", "instagram_business_account"), ("limit", "100")]).await?;
    let mut index = HashMap::new();
    for page in pages.get("data").and_then(Value::as_array).into_iter().flatten() {
        let Some(ig) = page.pointer("/instagram_business_account/id").and_then(Value::as_str) else { continue };
        let media = get(http, &format!("{GRAPH}/{ig}/media"), token, &[("fields", "id,permalink,media_product_type"), ("limit", "100")]).await?;
        for m in media.get("data").and_then(Value::as_array).into_iter().flatten() {
            let (Some(id), Some(code)) = (m.get("id").and_then(Value::as_str), m.get("permalink").and_then(Value::as_str).and_then(ig_shortcode)) else { continue };
            let kind = m.get("media_product_type").and_then(Value::as_str).unwrap_or("").to_string();
            index.insert(code, (id.to_string(), kind));
        }
    }
    Ok(index)
}

/// Skip rate and watch time for the group's published Instagram Reels:
/// (post id, metrics) plus any problems worth showing.
pub async fn instagram(token: &str, posts: &[Post]) -> (Vec<(String, BTreeMap<String, f64>)>, Vec<String>) {
    let http = reqwest::Client::new();
    let ig_posts: Vec<&Post> = posts
        .iter()
        .filter(|p| p.state == "PUBLISHED" && p.integration.provider_identifier.as_deref().is_some_and(|i| i.starts_with("instagram")))
        .collect();
    if ig_posts.is_empty() {
        return (vec![], vec![]);
    }
    let index = match ig_media_index(&http, token).await {
        Ok(i) => i,
        Err(e) => return (vec![], vec![e]),
    };
    let mut out = vec![];
    let mut problems = vec![];
    for p in ig_posts {
        let Some((media_id, kind)) = p.release_url.as_deref().and_then(ig_shortcode).and_then(|c| index.get(&c)) else { continue };
        if kind != "REELS" {
            continue;
        }
        match get(&http, &format!("{GRAPH}/{media_id}/insights"), token, &[("metric", "reels_skip_rate,ig_reels_avg_watch_time")]).await {
            Ok(v) => out.push((p.id.clone(), parse_insights(&v))),
            Err(e) => problems.push(format!("post {}: {e}", p.id)),
        }
    }
    (out, problems)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shortcodes() {
        assert_eq!(ig_shortcode("https://www.instagram.com/reel/DAbc123/").as_deref(), Some("DAbc123"));
        assert_eq!(ig_shortcode("https://instagram.com/p/XyZ/?igsh=abc").as_deref(), Some("XyZ"));
        assert_eq!(ig_shortcode("https://www.instagram.com/weirdose/reel/Q1").as_deref(), Some("Q1"));
        assert_eq!(ig_shortcode("https://www.instagram.com/weirdose/"), None);
    }

    #[test]
    fn insights_both_shapes() {
        let m = parse_insights(&json!({ "data": [
            { "name": "reels_skip_rate", "values": [{ "value": 42.5 }] },
            { "name": "ig_reels_avg_watch_time", "total_value": { "value": 3500 } },
            { "name": "reach", "values": [{ "value": 9 }] }
        ]}));
        assert_eq!(m[SKIP_RATE], 42.5);
        assert_eq!(m[AVG_WATCH], 3.5);
        assert_eq!(m.len(), 2);
        assert_eq!(parse_insights(&json!({ "data": [{ "name": "reels_skip_rate", "values": [{ "value": 0.3 }] }] }))[SKIP_RATE], 30.0);
    }

    #[test]
    fn hook_scores_per_account_need_enough_shorts() {
        let skip = |s: f64| BTreeMap::from([(SKIP_RATE.to_string(), s)]);
        let mut a: Vec<BTreeMap<String, f64>> = [10.0, 20.0, 30.0, 40.0, 50.0].map(skip).into();
        let mut b: Vec<BTreeMap<String, f64>> = [5.0, 90.0].map(skip).into();
        let mut rows: Vec<(String, &mut BTreeMap<String, f64>)> =
            a.iter_mut().map(|m| ("a".to_string(), m)).chain(b.iter_mut().map(|m| ("b".to_string(), m))).collect();
        add_hook_scores(&mut rows);
        // lowest skip rate scores highest
        assert_eq!(a[0][HOOK_SCORE], 90.0);
        assert_eq!(a[4][HOOK_SCORE], 10.0);
        // account b only has 2 shorts: no score yet, and it never borrows from a
        assert!(b.iter().all(|m| !m.contains_key(HOOK_SCORE)));
    }
}
