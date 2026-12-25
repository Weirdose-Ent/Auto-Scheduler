//! Best time to post, for the "an hour before" notification, which has to work with no
//! window open. The same sums as the Schedule's heatmap (`src/lib/bestTimes.ts`, which
//! explains them) with every platform together; change both or the notification and the
//! screen will disagree.

use crate::metrics::PostTable;
use chrono::{DateTime, Datelike, TimeZone, Timelike, Utc};
use std::collections::BTreeMap;

const MIN_OWN: usize = 8;
const PRIOR_WEIGHT: f64 = 2.0;

/// Below this a day has no hour worth interrupting anyone for ("Good" on the heatmap).
pub const GOOD: f64 = 0.65;

/// `[day][hour]`, day 0 = Monday.
type Grid = [[f64; 24]; 7];

const HOUR_BASE: [f64; 24] = [
    0.12, 0.08, 0.06, 0.05, 0.06, 0.12, 0.3, 0.5, 0.72, 0.9, 0.86, 0.8, 0.78, 0.72, 0.68, 0.66, 0.68, 0.7, 0.74, 0.76, 0.72, 0.6,
    0.42, 0.24,
];

struct Shape {
    day: [f64; 7],
    boost: fn(usize) -> f64,
    peak: (usize, usize),
}

const SHAPES: [Shape; 4] = [
    // Instagram
    Shape { day: [0.9, 0.92, 1.0, 0.98, 0.8, 0.82, 0.86], boost: |_| 1.0, peak: (3, 9) },
    // TikTok
    Shape {
        day: [0.98, 0.9, 0.8, 0.88, 0.9, 1.0, 0.94],
        boost: |h| match h {
            18..=23 => 1.3,
            9..=11 => 1.05,
            _ => 1.0,
        },
        peak: (6, 9),
    },
    // Facebook
    Shape { day: [0.9, 0.92, 1.0, 0.98, 0.86, 0.74, 0.8], boost: |_| 1.0, peak: (3, 9) },
    // YouTube
    Shape { day: [0.9, 0.8, 0.88, 0.9, 1.0, 0.94, 0.92], boost: |h| if (14..=18).contains(&h) { 1.2 } else { 1.0 }, peak: (4, 16) },
];

fn map(f: impl Fn(usize, usize) -> f64) -> Grid {
    std::array::from_fn(|d| std::array::from_fn(|h| f(d, h)))
}

fn guide() -> Grid {
    let g = map(|d, h| {
        let total: f64 = SHAPES
            .iter()
            .map(|s| {
                let near = if s.peak.0 != d {
                    1.0
                } else {
                    match s.peak.1.abs_diff(h) {
                        0 => 1.25,
                        1 => 1.1,
                        _ => 1.0,
                    }
                };
                HOUR_BASE[h] * s.day[d] * (s.boost)(h) * near
            })
            .sum();
        total / SHAPES.len() as f64
    });
    let mean = g.iter().flatten().sum::<f64>() / 168.0;
    map(|d, h| g[d][h] / mean)
}

fn scale01(g: Grid) -> Grid {
    let lo = g.iter().flatten().copied().fold(f64::INFINITY, f64::min);
    let hi = g.iter().flatten().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = if hi > lo { hi - lo } else { 1.0 };
    map(|d, h| (g[d][h] - lo) / span)
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    let m = v.len() / 2;
    if v.len() % 2 == 1 { v[m] } else { (v[m - 1] + v[m]) / 2.0 }
}

struct Row {
    day: usize,
    hour: usize,
    account: String,
    views: f64,
}

fn rows<Tz: TimeZone>(table: &PostTable, tz: &Tz) -> Vec<Row> {
    let exact = |l: &&String| matches!(l.to_lowercase().as_str(), "view" | "views");
    let like = |l: &&String| ["view", "impression", "play"].iter().any(|w| l.to_lowercase().contains(w));
    let Some(key) = table.labels.iter().find(exact).or_else(|| table.labels.iter().find(like)) else { return vec![] };
    table
        .rows
        .iter()
        .filter_map(|r| {
            let views = *r.metrics.get(key).filter(|v| **v >= 0.0)?;
            let at = r.published.parse::<DateTime<Utc>>().ok()?.with_timezone(tz);
            Some(Row { day: at.weekday().num_days_from_monday() as usize, hour: at.hour() as usize, account: r.account_id.clone(), views })
        })
        .collect()
}

fn grid(rows: &[Row]) -> Grid {
    let prior = guide();
    if rows.len() < MIN_OWN {
        return scale01(prior);
    }
    let mut by_account: BTreeMap<&str, Vec<f64>> = BTreeMap::new();
    for r in rows {
        by_account.entry(&r.account).or_default().push(r.views);
    }
    let typical: BTreeMap<&str, f64> = by_account.into_iter().map(|(a, v)| (a, median(v).max(1.0))).collect();
    const SPREAD: [(i32, i32, f64); 7] = [(0, 0, 1.0), (0, -1, 0.5), (0, 1, 0.5), (0, -2, 0.2), (0, 2, 0.2), (-1, 0, 0.25), (1, 0, 0.25)];
    let (mut sum, mut weight) = ([[0.0; 24]; 7], [[0.0; 24]; 7]);
    for r in rows {
        let ratio = (r.views / typical[r.account.as_str()]).min(4.0);
        for (dd, dh, w) in SPREAD {
            let h = r.hour as i32 + dh;
            if !(0..24).contains(&h) {
                continue;
            }
            let d = (r.day as i32 + dd).rem_euclid(7) as usize;
            sum[d][h as usize] += ratio * w;
            weight[d][h as usize] += w;
        }
    }
    scale01(map(|d, h| (sum[d][h] + prior[d][h] * PRIOR_WEIGHT) / (weight[d][h] + PRIOR_WEIGHT)))
}

/// The best waking hour (8 am to 10 pm) of each day (Monday first), from this group's posts
/// and the general guide.
pub fn best_hours<Tz: TimeZone>(table: &PostTable, tz: &Tz) -> [(u32, f64); 7] {
    grid(&rows(table, tz)).map(|day| {
        let mut best = (8, day[8]);
        for (h, s) in day.into_iter().enumerate().take(23).skip(8) {
            if s > best.1 {
                best = (h as u32, s);
            }
        }
        best
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metrics::PostRow;

    /// `best_times_fixture.json` was made by running `bestTimeGrid(rows, "all")` from
    /// src/lib/bestTimes.ts on made-up posts, so this fails if the two drift apart.
    #[test]
    fn agrees_with_the_schedules_heatmap() {
        #[derive(serde::Deserialize)]
        struct Case {
            rows: Vec<(String, String, f64)>,
            best: Vec<(u32, f64)>,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("best_times_fixture.json")).unwrap();
        for c in cases {
            let row = |(published, account_id, views): (String, String, f64)| PostRow {
                post_id: String::new(),
                account_id,
                account_name: None,
                platform: Some("tiktok".into()),
                published,
                caption: String::new(),
                url: None,
                metrics: BTreeMap::from([("Views".to_string(), views)]),
            };
            let table = PostTable { refreshed_at: None, labels: vec!["Likes".into(), "Views".into()], rows: c.rows.into_iter().map(row).collect() };
            for (got, want) in best_hours(&table, &Utc).iter().zip(&c.best) {
                assert_eq!(got.0, want.0, "{} posts", table.rows.len());
                assert!((got.1 - want.1).abs() < 1e-5);
            }
        }
    }
}
