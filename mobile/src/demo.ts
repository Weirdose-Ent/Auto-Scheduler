// Made-up data for the demo group (#/g/demo), built relative to today so it
// always looks current. Not real accounts.
import { Snapshot } from "./snapshot";

const H = 60 * 60 * 1000;
const D = 24 * H;

function at(daysFromToday: number, hour: number, min = 0) {
  const d = new Date();
  d.setHours(hour, min, 0, 0);
  return new Date(d.getTime() + daysFromToday * D).toISOString();
}

export function demoSnapshot(): Snapshot {
  const now = Date.now();
  return {
    version: 1,
    group: { id: "demo", name: "Demo group" },
    generatedAt: new Date(now - 25 * 60 * 1000).toISOString(),
    scheduleFresh: true,
    accounts: [
      { id: "ig", name: "@demo.studio", platform: "instagram" },
      { id: "fb", name: "Demo Studio", platform: "facebook" },
      { id: "tt", name: "@demostudio", platform: "tiktok" },
      { id: "yt", name: "Demo Studio", platform: "youtube" },
    ],
    posts: [
      { id: "p1", accountId: "ig", publishDate: at(-2, 18), state: "PUBLISHED", caption: "Behind the scenes from Saturday's shoot 🎬", url: "https://example.com" },
      { id: "p2", accountId: "fb", publishDate: at(-1, 12), state: "ERROR", caption: "New drop teaser", error: "Facebook said the video is too long for a Reel." },
      { id: "p3", accountId: "ig", publishDate: at(0, 17, 30), state: "QUEUE", caption: "Three edits that changed how we cut shorts. Number 2 surprised us." },
      { id: "p4", accountId: "tt", publishDate: at(0, 19), state: "DRAFT", caption: "Three edits that changed how we cut shorts (TikTok cut)" },
      { id: "p5", accountId: "yt", publishDate: at(1, 16), state: "QUEUE", caption: "Studio tour in 60 seconds" },
      { id: "p6", accountId: "fb", publishDate: at(1, 16), state: "QUEUE", caption: "Studio tour in 60 seconds" },
      { id: "p7", accountId: "ig", publishDate: at(3, 18), state: "QUEUE", caption: "Campaign launch: first look" },
      { id: "p8", accountId: "tt", publishDate: at(4, 20), state: "QUEUE", caption: "" },
    ],
    todos: [
      { id: "t1", title: "Film launch campaign intro", done: false, due: at(1, 9).slice(0, 10), assignee: "Leon", timelineId: "e1", project: "winter",
        steps: [{ title: "Book the studio", done: true }, { title: "Write the script", done: true }, { title: "Shoot", done: false }, { title: "Send to edit", done: false }] },
      { id: "t2", title: "Cut 3 shorts from the podcast", done: false, due: at(-1, 9).slice(0, 10), timelineId: "e1", project: "podcast",
        steps: [{ title: "Pick moments", done: false }, { title: "Run the 9:16 conversion", done: false }, { title: "Check captions", done: false }] },
      { id: "t3", title: "Reconnect TikTok in Postiz", done: false, due: at(5, 9).slice(0, 10) },
      { id: "t4", title: "Approve thumbnails", done: true, timelineId: "e1", project: "winter" },
    ],
    timeline: [
      { id: "e1", title: "Winter launch campaign", kind: "campaign", start: at(-3, 0), end: at(10, 0), notes: "Two posts a day on every platform.", project: "winter" },
      { id: "e2", title: "Podcast recording", kind: "event", start: at(2, 14), project: "podcast" },
      { id: "e3", title: "Christmas Day, no posting", kind: "date", start: at(15, 0) },
    ],
    projects: [{ id: "winter", name: "Winter launch" }, { id: "podcast", name: "Podcast" }],
    analytics: {
      refreshedAt: new Date(now - 3 * H).toISOString(),
      overview: [
        { category: "Followers", total: 52781, byPlatform: { tiktok: 30411, instagram: 12840, youtube: 5120, facebook: 4410 } },
        { category: "Views", total: 229500, byPlatform: { tiktok: 152300, instagram: 48210, youtube: 20990, facebook: 8300 } },
        { category: "Likes", total: 14210, byPlatform: { tiktok: 9800, instagram: 3100, youtube: 1020, facebook: 290 } },
        { category: "Comments", total: 812, byPlatform: { tiktok: 520, instagram: 210, youtube: 70, facebook: 12 } },
        { category: "Shares", total: 1630, byPlatform: { tiktok: 1200, instagram: 380, facebook: 50 } },
      ],
      shorts: [
        { accountId: "tt", title: "Three edits that changed how we cut shorts", publishedAt: at(-6, 18), views: 88100, likes: 6400, hookScore: 84 },
        { accountId: "ig", title: "Behind the scenes from Saturday's shoot", publishedAt: at(-2, 18), views: 15400, likes: 1210, hookScore: 72 },
        { accountId: "ig", title: "Gear we actually use", publishedAt: at(-9, 18), views: 6200, likes: 380, hookScore: 31 },
        { accountId: "yt", title: "Studio tour in 60 seconds", publishedAt: at(-4, 16), views: 9900, likes: 540, hookScore: null },
        { accountId: "fb", title: "New drop teaser", publishedAt: at(-5, 12), views: 2100, likes: 95, hookScore: null },
      ],
    },
  };
}
