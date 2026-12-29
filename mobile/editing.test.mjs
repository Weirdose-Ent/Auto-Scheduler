// Tests for changes made on the phone (the "Editing" part of mobile/public/_worker.js).
// Run: node --test mobile/*.test.mjs
// They use a small stand-in for the calendar server. To run them against a real
// Radicale (an empty, throwaway one with login phone:pw), set RADICALE=http://127.0.0.1:5232.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import worker from "./public/_worker.js";

const { parseIcs, todoFrom, itemFrom, toIcs } = worker._test;
const TEAM = "https://tiny-haze-c68a.cloudflareaccess.com";
const AUD = "29ec39362c69aac058cc13fa77d8dd2ca8d3ede026c52910b14c471c54d810de";
const SITE = "https://view.weirdose.com";
const CAL = "https://cal.test/phone/brand";
const PZ = "https://postiz.test/api/public/v1";
const REAL = process.env.RADICALE;
const realFetch = globalThis.fetch;

const b64url = (b) => Buffer.from(b).toString("base64url");
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
async function token(email) {
  const part = (o) => b64url(JSON.stringify(o));
  const text = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: TEAM, aud: [AUD], exp: Math.floor(Date.now() / 1000) + 600, email })}`;
  return `${text}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(text)))}`;
}
const JO = await token("jo@example.com");
const SAM = await token("sam@example.com");

// ---- a stand-in calendar server ----
let files, team, etags, calDown, beforePut;
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\r/g, "&#13;");
async function fakeCal(url, init) {
  const { pathname } = new URL(url);
  const h = new Headers(init.headers);
  if (init.method === "REPORT") {
    const all = [...files].filter(([p]) => p.startsWith(pathname));
    const body = all.map(([p, f]) => `<response><href>${p}</href><propstat><prop><getetag>${xml(f.etag)}</getetag><C:calendar-data>${xml(f.body)}</C:calendar-data></prop></propstat></response>`);
    return new Response(`<?xml version='1.0'?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${body.join("")}</multistatus>`, { status: 207 });
  }
  if (init.method === "PROPFIND") return new Response(`<multistatus xmlns="DAV:" xmlns:ns1="x"><response><ns1:team>${xml(team)}</ns1:team></response></multistatus>`, { status: 207 });
  if (init.method === "PROPPATCH") {
    team = init.body.match(/<A:team>([^<]*)</)[1].replace(/&lt;/g, "<").replace(/&amp;/g, "&");
    return new Response("", { status: 207 });
  }
  const now = files.get(pathname);
  if ((h.get("If-Match") && h.get("If-Match") !== now?.etag) || (h.get("If-None-Match") === "*" && now)) return new Response("", { status: 412 });
  if (init.method === "PUT") files.set(pathname, { body: init.body, etag: `"${++etags}"` });
  if (init.method === "DELETE") files.delete(pathname);
  return new Response(null, { status: 201 });
}
function cal(url, init) {
  if (calDown) throw new TypeError("network");
  const login = Buffer.from(new Headers(init.headers).get("Authorization").slice(6), "base64").toString();
  if (login !== "phone:pw") return new Response("", { status: 401 });
  return REAL ? realFetch(url.replace("https://cal.test", REAL), init) : fakeCal(url, init);
}
const direct = (method, path, body, headers = {}) =>
  cal(path.startsWith("http") ? path : `${CAL}-${path}`, { method, body, headers: { Authorization: `Basic ${btoa("phone:pw")}`, ...headers } });

// ---- a stand-in Postiz ----
let posts, calls, failDelete, withoutAttachments;
async function fakePostiz(url, init) {
  if (new Headers(init.headers).get("Authorization") !== "pz-key") return new Response("", { status: 401 });
  const { pathname, searchParams } = new URL(url);
  const path = pathname.replace("/api/public/v1", "");
  const body = init.body && JSON.parse(init.body);
  if (init.method !== "GET") calls.push([init.method, path, body]);
  if (init.method === "GET") {
    const full = searchParams.get("includeAttachments") === "true" && !withoutAttachments;
    return Response.json({ posts: posts.map(({ attachments, ...p }) => ({ ...p, ...(full && { attachments }) })) });
  }
  if (init.method === "POST") {
    posts.push({ id: "new1", content: body.posts[0].value[0].content, publishDate: body.date, state: "QUEUE", settings: body.posts[0].settings, attachments: body.posts[0].value[0].image, integration: body.posts[0].integration });
    return Response.json([{ postId: "new1", integration: "a" }]);
  }
  const id = path.split("/")[2];
  if (init.method === "PUT") posts.find((p) => p.id === id).state = body.status === "draft" ? "DRAFT" : "QUEUE";
  if (init.method === "DELETE") {
    if (failDelete === id) return new Response("", { status: 500 });
    posts = posts.filter((p) => p.id !== id);
  }
  return Response.json({ id });
}

const kv = { "groups.json": '[{"id":"a"},{"id":"b"}]', "access.json": '{"a":["jo@example.com"],"b":["sam@example.com"]}', "g/a/snapshot.json": '{"accounts":[{"id":"ig"}]}' };
let env;
const setup = { calendar: CAL, user: "phone", postiz: "https://postiz.test", secrets: "BRAND" };

before(() => {
  globalThis.fetch = async (u, init = {}) => {
    const url = String(u);
    if (url.startsWith(TEAM)) return Response.json({ keys: [jwk] });
    if (url.startsWith("https://cal.test/")) {
      if (init.method === "PUT") await beforePut?.();
      return cal(url, init);
    }
    if (url.startsWith(PZ)) return fakePostiz(url, init);
    throw new Error(`unexpected request to ${url}`);
  };
});
after(() => void (globalThis.fetch = realFetch));

const TEAM_JSON = { people: [{ id: "jo", name: "Jo", color: "blue", email: "jo@example.com", login: "JoLogin" }], projects: [{ id: "w", name: "Winter & <co>" }, { id: "old", name: "Old", archived: true }], postProjects: { p1: "w" }, feedToken: "sekret", updatedAt: "2026-12-01T00:00:00Z" };
beforeEach(async () => {
  [files, etags, calDown, beforePut, team] = [new Map(), 0, false, null, JSON.stringify(TEAM_JSON)];
  [calls, failDelete, withoutAttachments] = [[], null, false];
  const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  posts = [
    { id: "p1", content: "<p>Hello</p>", publishDate: soon(24), state: "QUEUE", settings: '{"__type":"instagram","post_type":"post"}', group: "g1", attachments: [{ id: "m", path: "https://m/v.mp4", thumbnailTimestamp: 1500 }], integration: { id: "ig", providerIdentifier: "instagram" } },
    { id: "gone", content: "Out", publishDate: soon(-5), state: "PUBLISHED", settings: "{}", integration: { id: "ig" } },
    { id: "close", content: "Nearly", publishDate: soon(0.01), state: "QUEUE", settings: "{}", integration: { id: "ig" } },
    { id: "theirs", content: "Other brand", publishDate: soon(24), state: "QUEUE", settings: "{}", integration: { id: "zz" } },
  ];
  env = { ASSETS: { fetch: async () => new Response("site") }, SNAPSHOTS: { get: async (k) => kv[k] ?? null }, EDITING: JSON.stringify({ a: setup }), CAL_PASSWORD_BRAND: "pw", POSTIZ_KEY_BRAND: "pz-key" };
  if (REAL) {
    for (const [s, c] of [["todo", "VTODO"], ["timeline", "VEVENT"]]) {
      await direct("DELETE", `${s}/`);
      const made = await direct("MKCALENDAR", `${s}/`, `<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop><C:supported-calendar-component-set><C:comp name="${c}"/></C:supported-calendar-component-set></D:prop></D:set></C:mkcalendar>`);
      assert.equal(made.status, 201);
    }
    const r = await direct("PROPPATCH", "todo/", `<D:propertyupdate xmlns:D="DAV:" xmlns:A="https://weirdose.com/ns/autoscheduler"><D:set><D:prop><A:team>${xml(team)}</A:team></D:prop></D:set></D:propertyupdate>`);
    assert.equal(r.status, 207);
  }
});

const call = async (path, body, { who = JO, origin = SITE, type = "application/json" } = {}) => {
  const res = await worker.fetch(
    new Request(SITE + path, { method: body ? "POST" : "GET", headers: { ...(who && { "Cf-Access-Jwt-Assertion": who }), ...(body && { Origin: origin, "Content-Type": type }) }, body: body && JSON.stringify(body) }),
    env,
  );
  return { status: res.status, body: await res.json().catch(() => null) };
};
const live = async () => (await call("/g/a/live.json")).body;
const add = (kind, id, changes) => call("/g/a/edit", { kind, op: "save", id, isNew: true, changes });
const save = (kind, id, changes) => call("/g/a/edit", { kind, op: "save", id, changes });

test("a To-Do from the desktop app reads back the same, and is written the same way", () => {
  const t = {
    id: "t1", title: "Film; the teaser, é\\n 🎬 and a title long enough that it has to be folded over two lines", done: false, due: "2026-12-24", assignee: "leon", notes: "Two\nlines",
    steps: [{ title: "Upload, then check", done: true, action: "new-post" }], timelineId: "c1", postId: "p1", postAt: "2026-12-24T12:00:00.000Z", project: "w", updatedAt: "2026-12-10T12:00:00Z",
  };
  const ics = toIcs("todo", t);
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
  assert.deepEqual(todoFrom(parseIcs(ics)[0]), t);
  const apple = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:ABC-1\r\nSUMMARY:Buy tape\r\nDUE;TZID=Europe/London:20261212T090000\r\nSTATUS:COMPLETED\r\nBEGIN:VALARM\r\nSUMMARY:Alarm\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
  const a = todoFrom(parseIcs(apple)[0]);
  assert.deepEqual([a.title, a.due, a.done], ["Buy tape", "2026-12-12", true]);
  const i = { id: "c1", title: "Drop", kind: "campaign", start: "2026-12-01", end: "2026-12-31", notes: null, postId: null, postAt: null, project: null, updatedAt: "2026-12-10T12:00:00Z" };
  assert.ok(toIcs("timeline", i).includes("DTEND;VALUE=DATE:20270101"));
  assert.deepEqual(itemFrom(parseIcs(toIcs("timeline", i))[0]), i);
});

test("only the group's own people can see or change it, only from this site", async () => {
  const change = { kind: "todo", op: "save", id: "t1", isNew: true, changes: { title: "Hi" } };
  assert.equal((await call("/g/a/live.json", null, { who: null })).status, 401);
  for (const path of ["edit", "post"]) {
    assert.equal((await call(`/g/a/${path}`, change, { who: null })).status, 401);
    assert.equal((await call(`/g/a/${path}`, change, { who: SAM })).status, 403, "another group's person");
    assert.equal((await call(`/g/a/${path}`, change, { origin: "https://evil.example" })).status, 400);
    assert.equal((await call(`/g/a/${path}`, change, { type: "text/plain" })).status, 400);
  }
  assert.equal((await call("/g/a/live.json", null, { who: SAM })).status, 403);
  assert.equal((await call("/g/b/edit", change, { who: SAM })).status, 404, "a group that isn't set up stays view-only");
  delete env.CAL_PASSWORD_BRAND;
  assert.equal((await call("/g/a/edit", change)).status, 404, "no password, no editing");
});

test("nothing private reaches the phone", async () => {
  const text = JSON.stringify(await live());
  for (const secret of ["sekret", "jo@example.com", "JoLogin", "pw", "pz-key", "Other brand"]) assert.ok(!text.includes(secret), secret);
  const l = JSON.parse(text);
  assert.equal(l.me, "Jo");
  assert.deepEqual(l.projects, [{ id: "w", name: "Winter & <co>" }]);
  assert.deepEqual(l.posts.map((p) => p.id), ["p1", "gone", "close"]);
});

test("add, change, tick and delete a To-Do", async () => {
  assert.equal((await add("todo", "t1", { title: " Film <it> & go ", assignee: "jo", steps: [{ title: "A" }, { title: "B", action: "shorts" }, { title: " " }] })).status, 200);
  assert.equal((await add("todo", "t1", { title: "Film <it> & go" })).status, 200, "sent twice on a bad signal");
  let l = await live();
  assert.equal(l.todos.length, 1);
  assert.deepEqual([l.todos[0].title, l.todos[0].assignee, l.todos[0].steps.length], ["Film <it> & go", "Jo", 2]);
  const first = l.todos[0].updatedAt;

  await save("todo", "t1", { due: "2027-01-05" });
  await save("todo", "t1", { tickStep: { index: 1, title: "B", done: true } });
  await save("todo", "t1", { done: true });
  const t = (await live()).todos[0];
  assert.deepEqual([t.due, t.done, t.assignee, t.steps[1]], ["2027-01-05", true, "Jo", { title: "B", done: true, action: "shorts" }]);
  assert.ok(t.updatedAt > first, "newest edit wins on the desktop, so each save must be newer");
  assert.equal((await save("todo", "t1", { tickStep: { index: 1, title: "Z", done: true } })).status, 409, "steps moved about");

  await call("/g/a/edit", { kind: "todo", op: "delete", id: "t1" });
  assert.equal((await live()).todos.length, 0);
  assert.equal((await save("todo", "t1", { done: true })).status, 409, "an edit never brings back a deleted To-Do");
  assert.equal((await live()).todos.length, 0);
});

test("two people changing the same To-Do at once both count", async () => {
  await add("todo", "t1", { title: "Shared" });
  beforePut = async () => {
    beforePut = null;
    await save("todo", "t1", { notes: "from Sam" });
  };
  assert.equal((await save("todo", "t1", { due: "2027-01-05" })).status, 200);
  const t = (await live()).todos[0];
  assert.deepEqual([t.notes, t.due], ["from Sam", "2027-01-05"]);
});

test("Timeline items, and their To-Dos stay when one is deleted", async () => {
  await add("timeline", "c1", { title: "Drop", kind: "campaign", start: "2027-01-01", end: "2027-01-10" });
  await add("todo", "t1", { title: "Film", timelineId: "c1" });
  await add("todo", "t2", { title: "Other" });
  assert.equal((await save("timeline", "c1", { end: "2026-12-01" })).status, 400);
  assert.equal((await add("todo", "t3", { title: "X", timelineId: "nope" })).status, 409);
  assert.deepEqual((await live()).timeline.map((i) => [i.title, i.start, i.end]), [["Drop", "2027-01-01", "2027-01-10"]]);
  await call("/g/a/edit", { kind: "timeline", op: "delete", id: "c1" });
  const l = await live();
  assert.deepEqual([l.timeline.length, l.todos.length], [0, 2]);
  assert.ok(l.todos.every((t) => !t.timelineId));
});

test("bad input is refused", async () => {
  for (const c of [{ title: "" }, { title: "x", due: "2027-02-30" }, { title: "x", due: "soon" }, { title: "x".repeat(301) }, { title: "x", steps: [{ title: "s", action: "javascript:alert(1)" }] }, { title: 5 }]) {
    assert.equal((await add("todo", "t1", c)).status, 400, JSON.stringify(c).slice(0, 60));
  }
  assert.equal((await add("timeline", "c1", { title: "x", kind: "party", start: "2027-01-01" })).status, 400);
  for (const id of ["../../team/other/x", "a\r\nX:1", "", 5]) assert.equal((await add("todo", id, { title: "x" })).status, 400);
  assert.equal((await add("todo", "t1", { title: "One\r\nEND:VTODO" })).status, 200);
  assert.equal((await live()).todos.length, 1, "a line break in a title can't end the entry early");
});

test("says so when the calendar server is off", async () => {
  calDown = true;
  const r = await add("todo", "t1", { title: "x" });
  assert.equal(r.status, 503);
  assert.match(r.body.message, /reach/);
});

test("moving a post puts the new copy in first and points its To-Do at it", async () => {
  await add("todo", "t1", { title: "Post it" });
  const mine = (await direct("REPORT", "todo/", `<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"/></C:filter></C:calendar-query>`, { "Content-Type": "application/xml", Depth: "1" }));
  assert.equal(mine.status, 207);
  await direct("PUT", "todo/t1.ics", toIcs("todo", { id: "t1", title: "Post it", done: false, steps: [], postId: "p1", postAt: "x", updatedAt: "2026-12-10T12:00:00Z" }), { "Content-Type": "text/calendar" });

  const date = new Date(Date.now() + 48 * 3600e3).toISOString();
  const r = await call("/g/a/post", { op: "change", id: "p1", date });
  assert.deepEqual(r, { status: 200, body: { ok: true, id: "new1" } });
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [["POST", "/posts"], ["DELETE", "/posts/p1"]]);
  const sent = calls[0][2];
  assert.deepEqual([sent.type, sent.date], ["schedule", date]);
  assert.deepEqual(sent.posts[0], { integration: { id: "ig" }, value: [{ content: "<p>Hello</p>", image: [{ id: "m", path: "https://m/v.mp4", thumbnailTimestamp: 1500 }] }], settings: { __type: "instagram", post_type: "post" } });
  const t = (await live()).todos[0];
  assert.deepEqual([t.postId, t.postAt], ["new1", date]);
  const shared = await (await direct("PROPFIND", "todo/", `<D:propfind xmlns:D="DAV:" xmlns:A="https://weirdose.com/ns/autoscheduler"><D:prop><A:team/></D:prop></D:propfind>`, { Depth: "0" })).text();
  assert.match(shared, /"new1":\s*"w"/);
  assert.match(shared, /sekret/, "the rest of the team file is kept");
});

test("a post is never lost or changed when it shouldn't be", async () => {
  const date = new Date(Date.now() + 48 * 3600e3).toISOString();
  const change = (id, more = { date }) => call("/g/a/post", { op: "change", id, ...more });
  for (const id of ["gone", "close", "theirs", "nope"]) assert.equal((await change(id)).status, 409, id);
  assert.equal((await call("/g/a/post", { op: "delete", id: "theirs" })).status, 409);
  assert.equal((await change("p1", { date: "2020-01-01T00:00:00Z" })).status, 400);
  withoutAttachments = true;
  assert.equal((await change("p1")).status, 409, "never drops a video Postiz didn't mention");
  withoutAttachments = false;
  posts.push({ ...posts[0], id: "sibling" });
  assert.equal((await change("p1")).status, 409, "deleting it would take the other one too");
  posts.pop();
  assert.deepEqual(calls, []);

  failDelete = "p1";
  assert.equal((await change("p1")).status, 502);
  assert.deepEqual(posts.map((p) => p.id), ["p1", "gone", "close", "theirs"], "back as it was");
});

test("hold, put back and delete a post", async () => {
  await call("/g/a/post", { op: "hold", id: "p1" });
  assert.equal(posts[0].state, "DRAFT");
  await call("/g/a/post", { op: "change", id: "p1", caption: "New" });
  assert.equal(calls.at(-2)[2].type, "draft", "a draft stays a draft");
  posts.at(-1).state = "DRAFT";
  await call("/g/a/post", { op: "resume", id: "new1" });
  assert.equal(posts.at(-1).state, "QUEUE");
  await call("/g/a/post", { op: "delete", id: "new1" });
  assert.ok(!posts.some((p) => p.id === "new1"));
  delete env.POSTIZ_KEY_BRAND;
  assert.equal((await call("/g/a/post", { op: "delete", id: "p1" })).status, 409);
  const l = await live();
  assert.deepEqual([l.posts, l.canPost], [null, false], "To-Dos still work without Postiz");
});
