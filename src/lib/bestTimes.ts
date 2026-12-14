/**
 * Best time to post: a 7-day x 24-hour score grid for the Schedule's heatmap.
 *
 * Two ingredients:
 * 1. A general guide per platform, shaped on Buffer's 2026 study of ~52 million posts
 *    (times are local): Instagram and Facebook peak around 9 am midweek (Wednesday/Thursday),
 *    TikTok does best on Saturday and Monday with strong 6–11 pm evenings, YouTube Shorts
 *    peak on Friday afternoon (4 pm). The middle of the night is weak everywhere.
 *    https://buffer.com/resources/best-time-to-post-social-media/
 * 2. The group's own posts: each post's views divided by its account's typical (median)
 *    views, so a big account doesn't drown out a small one. Spread a little to the
 *    neighbouring hours so a single post doesn't paint one lone cell.
 *
 * The two are blended per cell: the more of your own posts sit near a slot, the more your
 * numbers count. With fewer than MIN_OWN posts the grid is the general guide alone.
 */

export const MIN_OWN = 8;
/** How many posts' worth of weight the general guide carries in each cell. */
const PRIOR_WEIGHT = 2;

export type Platform = "all" | "instagram" | "tiktok" | "facebook" | "youtube";

export type BestTimeRow = { published: string; accountId: string; platform?: string | null; views: number };

export type Grid = {
  /** score[day][hour], day 0 = Monday, scaled 0..1 (1 = best slot). */
  score: number[][];
  /** Your posts that landed in each slot. */
  posts: number[][];
  /** Posts with view counts that went into the grid. */
  used: number;
  source: "guide" | "blend";
};

// Hour shape shared by all platforms: dead overnight, a morning peak, a steady day, an evening lift.
const HOUR_BASE = [
  0.12, 0.08, 0.06, 0.05, 0.06, 0.12, 0.3, 0.5, 0.72, 0.9, 0.86, 0.8, 0.78, 0.72, 0.68, 0.66, 0.68, 0.7, 0.74, 0.76, 0.72,
  0.6, 0.42, 0.24,
];

type Shape = { day: number[]; hourBoost: (h: number) => number; peak?: [day: number, hour: number] };

// day index 0 = Monday
const SHAPES: Record<Exclude<Platform, "all">, Shape> = {
  instagram: { day: [0.9, 0.92, 1, 0.98, 0.8, 0.82, 0.86], hourBoost: () => 1, peak: [3, 9] },
  facebook: { day: [0.9, 0.92, 1, 0.98, 0.86, 0.74, 0.8], hourBoost: () => 1, peak: [3, 9] },
  tiktok: {
    day: [0.98, 0.9, 0.8, 0.88, 0.9, 1, 0.94],
    hourBoost: (h) => (h >= 18 && h <= 23 ? 1.3 : h >= 9 && h <= 11 ? 1.05 : 1),
    peak: [6, 9],
  },
  youtube: {
    day: [0.9, 0.8, 0.88, 0.9, 1, 0.94, 0.92],
    hourBoost: (h) => (h >= 14 && h <= 18 ? 1.2 : 1),
    peak: [4, 16],
  },
};

const PLATFORMS = Object.keys(SHAPES) as Exclude<Platform, "all">[];

function guideFor(p: Exclude<Platform, "all">): number[][] {
  const s = SHAPES[p];
  return s.day.map((dm, d) =>
    HOUR_BASE.map((hb, h) => {
      let v = hb * dm * s.hourBoost(h);
      if (s.peak && s.peak[0] === d && Math.abs(s.peak[1] - h) <= 1) v *= s.peak[1] === h ? 1.25 : 1.1;
      return v;
    }),
  );
}

/** The general guide for one platform, or the average of all four. Mean 1. */
export function guide(platform: Platform): number[][] {
  const grids = platform === "all" ? PLATFORMS.map(guideFor) : [guideFor(platform)];
  const g = grids[0].map((row, d) => row.map((_, h) => grids.reduce((a, x) => a + x[d][h], 0) / grids.length));
  return toMean1(g);
}

function toMean1(g: number[][]) {
  const all = g.flat();
  const mean = all.reduce((a, b) => a + b, 0) / all.length || 1;
  return g.map((r) => r.map((v) => v / mean));
}

function scale01(g: number[][]) {
  const all = g.flat();
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const span = hi - lo || 1;
  return g.map((r) => r.map((v) => (v - lo) / span));
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Monday-first weekday of a date, 0..6. */
export const weekdayMon = (d: Date) => (d.getDay() + 6) % 7;

/** Which of our platforms a Postiz provider id belongs to. */
export function platformOf(id?: string | null): Exclude<Platform, "all"> | null {
  const s = (id ?? "").toLowerCase();
  if (s.includes("instagram")) return "instagram";
  if (s.includes("tiktok")) return "tiktok";
  if (s.includes("facebook")) return "facebook";
  if (s.includes("youtube")) return "youtube";
  return null;
}

export function bestTimeGrid(rows: BestTimeRow[], platform: Platform): Grid {
  const prior = guide(platform);
  const mine = rows.filter((r) => r.views >= 0 && (platform === "all" || platformOf(r.platform) === platform));
  const posts = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  if (mine.length < MIN_OWN) {
    for (const r of mine) {
      const t = new Date(r.published);
      posts[weekdayMon(t)][t.getHours()] += 1;
    }
    return { score: scale01(prior), posts, used: mine.length, source: "guide" };
  }

  // Each account's typical post, so results are "better or worse than usual" for that account.
  const byAccount = new Map<string, number[]>();
  for (const r of mine) byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), r.views]);
  const typical = new Map([...byAccount].map(([id, v]) => [id, Math.max(1, median(v))]));

  const sum = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  const weight = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  const spread: [dd: number, dh: number, w: number][] = [
    [0, 0, 1],
    [0, -1, 0.5],
    [0, 1, 0.5],
    [0, -2, 0.2],
    [0, 2, 0.2],
    [-1, 0, 0.25],
    [1, 0, 0.25],
  ];
  for (const r of mine) {
    const t = new Date(r.published);
    const d = weekdayMon(t);
    const h = t.getHours();
    posts[d][h] += 1;
    // Cap the ratio so one viral post reads as "very good", not as the only thing that matters.
    const ratio = Math.min(r.views / typical.get(r.accountId)!, 4);
    for (const [dd, dh, w] of spread) {
      const hh = h + dh;
      const day = (d + dd + 7) % 7;
      if (hh < 0 || hh > 23) continue;
      sum[day][hh] += ratio * w;
      weight[day][hh] += w;
    }
  }

  const blended = prior.map((row, d) =>
    row.map((p, h) => (sum[d][h] + p * PRIOR_WEIGHT) / (weight[d][h] + PRIOR_WEIGHT)),
  );
  return { score: scale01(blended), posts, used: mine.length, source: "blend" };
}

/** The top slots, best first, at least two hours apart on the same day. */
export function topSlots(g: Grid, n = 3) {
  const cells = g.score.flatMap((row, day) => row.map((score, hour) => ({ day, hour, score })));
  cells.sort((a, b) => b.score - a.score);
  const picked: typeof cells = [];
  for (const c of cells) {
    if (picked.some((p) => p.day === c.day && Math.abs(p.hour - c.hour) < 2)) continue;
    picked.push(c);
    if (picked.length === n) break;
  }
  return picked;
}

/** A word for a 0..1 score, so the grid can be read without colour. */
export const scoreWord = (s: number) => (s >= 0.85 ? "Best" : s >= 0.65 ? "Good" : s >= 0.4 ? "OK" : "Quiet");
