// Pages "advanced mode" worker: serves the snapshots from the SNAPSHOTS KV
// namespace, which the desktop app updates after every sync, and everything
// else from the built site. Falls back to static files (a manual export) when
// KV has nothing or isn't bound.
//
// It also saves changes made on the phone: To-Dos and Timeline items go straight
// to the group's shared calendars, and schedule changes go to its Postiz, so the
// desktop apps pick them up at their next sync. See "Editing" below.
//
// Cloudflare Access sits in front and lets the team sign in. This worker then
// decides which groups each person may see: Access says who they are (its signed
// token is checked here, not just trusted), and access.json (written by the app
// from each group's Team emails) says which groups they belong to. One group's
// people never get another group's data, and groups.json only lists their own.

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const ICS_HEADERS = { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "max-age=300", "X-Robots-Tag": "noindex" };

// The Access team and the "Auto Scheduler phone site" application. Neither is a
// secret: they only say which tokens to accept.
const ACCESS_TEAM = "https://tiny-haze-c68a.cloudflareaccess.com";
const ACCESS_AUD = "29ec39362c69aac058cc13fa77d8dd2ca8d3ede026c52910b14c471c54d810de";

const json = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: JSON_HEADERS });

// ---- Access token check -------------------------------------------------

let keysCache = { at: 0, keys: [] };

async function accessKeys() {
  if (Date.now() - keysCache.at < 10 * 60 * 1000 && keysCache.keys.length) return keysCache.keys;
  const res = await fetch(`${ACCESS_TEAM}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error("certs");
  const { keys } = await res.json();
  keysCache = { at: Date.now(), keys: keys || [] };
  return keysCache.keys;
}

function b64url(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function cookie(request, name) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

/** The signed-in person's email (lower case), or null if there's no valid Access token. */
async function signedInEmail(request, now = Date.now() / 1000, keys = null) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion") || cookie(request, "CF_Authorization");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    const claims = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
    if (header.alg !== "RS256") return null;
    const jwk = (keys || (await accessKeys())).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(ACCESS_AUD) || claims.iss !== ACCESS_TEAM) return null;
    if (typeof claims.exp !== "number" || claims.exp < now) return null;
    if (typeof claims.nbf === "number" && claims.nbf > now + 60) return null;
    return typeof claims.email === "string" ? claims.email.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

// ---- Who can see which group ---------------------------------------------

async function kvJson(env, key) {
  if (!env.SNAPSHOTS) return null;
  const text = await env.SNAPSHOTS.get(key);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * May `email` open group `id`? A group with a list of emails is open to exactly
 * those people. A group with no list yet (an app from before this check, or no
 * emails typed in Settings → Team) is only shown while it is the only group, so
 * adding a second group never opens one group to the other's people.
 */
function mayView(email, id, access, groups) {
  if (!email) return false;
  const list = access && Array.isArray(access[id]) ? access[id] : null;
  if (list) return list.map((e) => String(e).toLowerCase()).includes(email);
  return Array.isArray(groups) && groups.length <= 1 && groups.every((g) => g.id === id);
}

const NOT_YOURS = {
  error: "not-allowed",
  message: "This group isn't shared with the email you signed in with. Ask the group's owner to add your email in Daily Dose → Settings → Team.",
};

// ---- Notifications --------------------------------------------------------
// This only remembers which phones want them. The desktop app works out the news
// and sends it (src-tauri/src/push.rs). The signing key (push/vapid.json), the
// list of phones and what each was sent are never served from here.

const PUSH_HOSTS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

/** A push address from a real browser push service, or null. */
function pushEndpoint(value) {
  if (typeof value !== "string" || value.length > 1000) return null;
  try {
    const u = new URL(value);
    const known = PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
    return u.protocol === "https:" && !u.port && known ? u.href : null;
  } catch {
    return null;
  }
}

async function subKey(endpoint) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return `push/sub/${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function push(request, env, url, email) {
  if (!env.SNAPSHOTS) return json({ error: "not-set-up" }, 404);
  if (url.pathname === "/push/key.json" && request.method === "GET") {
    const body = await env.SNAPSHOTS.get("push/key.json");
    return body === null ? json({ error: "not-set-up" }, 404) : json(body);
  }
  if (!["/push/subscribe", "/push/unsubscribe"].includes(url.pathname)) return new Response("Not found", { status: 404 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const body = await ownJson(request, url, 4000);
  const endpoint = pushEndpoint(body?.endpoint);
  if (!endpoint) return json({ error: "bad-request" }, 400);
  const key = await subKey(endpoint);

  if (url.pathname === "/push/unsubscribe") {
    const saved = await kvJson(env, key);
    if (saved?.email === email) {
      await env.SNAPSHOTS.delete(key);
      await env.SNAPSHOTS.delete(key.replace("push/sub/", "push/state/"));
    }
    return json({ ok: true });
  }
  const { p256dh, auth } = body.keys || {};
  const ok = (v, max) => typeof v === "string" && v.length <= max && /^[A-Za-z0-9_-]+=*$/.test(v);
  if (!ok(p256dh, 120) || !ok(auth, 40)) return json({ error: "bad-request" }, 400);
  await env.SNAPSHOTS.put(key, JSON.stringify({ email, endpoint, keys: { p256dh, auth }, todos: body.todos !== false, posts: body.posts !== false, at: new Date().toISOString() }));
  return json({ ok: true });
}

// ---- Editing ---------------------------------------------------------------
// EDITING (a plain setting) says which groups can be changed from the phone and
// where their data lives. Groups it doesn't name stay view-only:
//   {"<group id>":{"calendar":"https://cal.example.com/team/brand","user":"phone","postiz":"https://postiz.example.com","secrets":"BRAND"}}
// The passwords are two encrypted secrets, CAL_PASSWORD_BRAND and POSTIZ_KEY_BRAND.
// They never leave this worker. Without the Postiz key the schedule stays view-only.
// Keep the iCalendar part in step with src-tauri/src/caldav.rs.

const STEPS_MARK = "\n\nSteps:\n";
const STEP_ACTIONS = ["new-post", "shorts", "schedule", "analytics", "timeline", "settings"];
/** A post this close to going out can't be swapped safely: both copies might be posted. */
const LOCKED_MS = 3 * 60 * 1000;

/** Something the person can be told. Anything else thrown is a bug and answered with a general message. */
class Refusal extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    /** Worth another go later with nothing changed, e.g. a refused login that gets fixed. */
    this.retry = false;
  }
}
const later = (e) => Object.assign(e, { retry: true });

/** The computer the lists and Postiz run on is off. Nothing was changed, so it's safe to keep and send later. */
class Offline extends Refusal {
  constructor(message) {
    super(message, 503);
    this.retry = true;
  }
}

function editingFor(env, id) {
  let all = null;
  try {
    all = JSON.parse(env.EDITING || "{}");
  } catch {
    return null;
  }
  const g = all && Object.hasOwn(all, id) ? all[id] : null;
  if (!g || !/^https:\/\//.test(g.calendar || "") || !g.user || !/^[A-Z0-9_]+$/.test(g.secrets || "")) return null;
  const password = env[`CAL_PASSWORD_${g.secrets}`];
  if (!password) return null;
  const key = /^https:\/\//.test(g.postiz || "") ? env[`POSTIZ_KEY_${g.secrets}`] : null;
  return { calendar: g.calendar.replace(/\/+$/, ""), user: g.user, password, postiz: key ? `${g.postiz.replace(/\/+$/, "")}/api/public/v1` : null, key: key || null };
}

// iCalendar text

const esc = (s) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r/g, "").replace(/\n/g, "\\n");
const unesc = (s) => s.replace(/\\([\s\S])/g, (_, c) => (c === "n" || c === "N" ? "\n" : c));

/** Folds a content line at 74 bytes, as iCalendar requires. */
function fold(line) {
  let out = "";
  let n = 0;
  for (const c of line) {
    const code = c.codePointAt(0);
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (n + size > 74) {
      out += "\r\n ";
      n = 1;
    }
    out += c;
    n += size;
  }
  return `${out}\r\n`;
}

/** The VTODO / VEVENT components in iCalendar text: {kind, props: [[name, params, value]]}. */
function parseIcs(text) {
  const out = [];
  let cur = null;
  let depth = 0;
  for (const l of text.replace(/\r/g, "").replace(/\n[ \t]/g, "").split("\n")) {
    const colon = l.indexOf(":");
    if (colon < 0) continue;
    const [name, ...params] = l.slice(0, colon).split(";");
    const [key, value] = [name.toUpperCase(), l.slice(colon + 1)];
    if (key === "BEGIN") {
      if (cur) depth++; // e.g. an alarm inside a task: skip its lines
      else if (["VTODO", "VEVENT"].includes(value.toUpperCase())) cur = { kind: value.toUpperCase(), props: [] };
    } else if (key === "END") {
      if (depth) depth--;
      else if (cur) {
        out.push(cur);
        cur = null;
      }
    } else if (cur && !depth) cur.props.push([key, params.join(";"), value]);
  }
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const icsDay = (v) => (/^\d{8}/.test(v || "") ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const stamp = (iso) => iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
function fromStamp(v) {
  const m = (v || "").match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

function reader(c) {
  const find = (name) => c.props.find((p) => p[0] === name);
  return { raw: (n) => find(n)?.[2] ?? null, text: (n) => (find(n) ? unesc(find(n)[2]) : null), params: (n) => find(n)?.[1].toUpperCase() ?? "" };
}

const linked = (r) => ({
  postId: r.text("X-AUTOSCHEDULER-POST"),
  postAt: r.text("X-AUTOSCHEDULER-POST-AT"),
  project: r.text("X-AUTOSCHEDULER-PROJECT"),
  updatedAt: fromStamp(r.raw("LAST-MODIFIED") ?? r.raw("DTSTAMP")),
});

function todoFrom(c) {
  const r = reader(c);
  if (c.kind !== "VTODO" || !r.raw("UID")) return null;
  let steps = [];
  try {
    steps = JSON.parse(r.text("X-AUTOSCHEDULER-STEPS") ?? "[]");
  } catch {
    // unreadable steps count as none, as in the desktop app
  }
  return {
    id: r.raw("UID"),
    title: r.text("SUMMARY") ?? "",
    done: (r.raw("STATUS") ?? "").toUpperCase() === "COMPLETED" || r.raw("COMPLETED") !== null,
    due: icsDay(r.raw("DUE")),
    assignee: r.text("X-AUTOSCHEDULER-ASSIGNEE"),
    notes: (r.text("DESCRIPTION") ?? "").split(STEPS_MARK)[0].trim() || null,
    steps: Array.isArray(steps) ? steps : [],
    timelineId: r.text("RELATED-TO"),
    ...linked(r),
  };
}

function itemFrom(c) {
  const r = reader(c);
  const start = icsDay(r.raw("DTSTART"));
  if (c.kind !== "VEVENT" || !r.raw("UID") || !start) return null;
  let end = icsDay(r.raw("DTEND"));
  // An all-day end is the day after the last day.
  if (end && (r.params("DTEND").includes("VALUE=DATE") || r.raw("DTEND").length === 8)) end = addDays(end, -1);
  if (end && end <= start) end = null;
  const kind = r.raw("X-AUTOSCHEDULER-KIND");
  return {
    id: r.raw("UID"),
    title: r.text("SUMMARY") ?? "",
    kind: ["event", "campaign", "date"].includes(kind) ? kind : end ? "campaign" : "event",
    start,
    end,
    notes: r.text("DESCRIPTION") || null,
    ...linked(r),
  };
}

function toIcs(kind, x) {
  const at = stamp(x.updatedAt);
  const lines = [`UID:${x.id}`, `DTSTAMP:${at}`, `LAST-MODIFIED:${at}`, `SUMMARY:${esc(x.title)}`];
  const add = (name, v) => v && lines.push(`${name}:${esc(v)}`);
  if (kind === "todo") {
    if (x.due) lines.push(`DUE;VALUE=DATE:${x.due.replace(/-/g, "")}`);
    lines.push(`STATUS:${x.done ? "COMPLETED" : "NEEDS-ACTION"}`);
    // Notes plus a readable checklist, so Apple Reminders shows the steps too.
    const list = x.steps.map((s) => `${s.done ? "☑" : "☐"} ${s.title}`).join("\n");
    add("DESCRIPTION", (x.notes ?? "") + (list && STEPS_MARK + list));
    add("X-AUTOSCHEDULER-ASSIGNEE", x.assignee);
    if (list) add("X-AUTOSCHEDULER-STEPS", JSON.stringify(x.steps));
    add("RELATED-TO", x.timelineId);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${x.start.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(x.end ?? x.start, 1).replace(/-/g, "")}`);
    lines.push(`CATEGORIES:${{ campaign: "Campaign", date: "Important date" }[x.kind] ?? "Event"}`, `X-AUTOSCHEDULER-KIND:${x.kind}`, "TRANSP:TRANSPARENT");
    add("DESCRIPTION", x.notes);
  }
  add("X-AUTOSCHEDULER-POST", x.postId);
  add("X-AUTOSCHEDULER-POST-AT", x.postAt);
  add("X-AUTOSCHEDULER-PROJECT", x.project);
  const name = kind === "todo" ? "VTODO" : "VEVENT";
  const all = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Weirdose//Daily Dose//EN", `BEGIN:${name}`, ...lines, `END:${name}`, "END:VCALENDAR"];
  return all.map(fold).join("");
}

// The calendar server

const KINDS = { todo: { suffix: "todo", component: "VTODO", read: todoFrom }, timeline: { suffix: "timeline", component: "VEVENT", read: itemFrom } };
const collection = (cfg, kind) => `${cfg.calendar}-${KINDS[kind].suffix}/`;

const unxml = (s) =>
  s
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const xmlText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([^<]*)</`));
  return m ? unxml(m[1].trim()) : null;
};

async function dav(cfg, method, url, { headers = {}, body } = {}) {
  // Not btoa(): it can't take a password with letters outside Latin-1.
  const auth = btoa(String.fromCharCode(...new TextEncoder().encode(`${cfg.user}:${cfg.password}`)));
  let res;
  try {
    res = await fetch(url, { method, headers: { Authorization: `Basic ${auth}`, ...headers }, body, redirect: "manual", signal: AbortSignal.timeout(10000) });
  } catch {
    throw new Offline("Couldn't reach the shared lists just now. Try again in a minute.");
  }
  if (res.status === 401 || res.status === 403) throw later(new Refusal("The phone site's calendar login was refused. Ask whoever runs the calendar server to check it.", 502));
  if (res.status >= 500 || (res.status >= 300 && res.status < 400)) throw new Offline("Couldn't reach the shared lists just now. Try again in a minute.");
  return res;
}

const XML = { "Content-Type": "application/xml; charset=utf-8" };

/** Everything in one of the group's calendars: [{item, href, etag}]. */
async function listAll(cfg, kind) {
  const { component, read } = KINDS[kind];
  const url = collection(cfg, kind);
  const body = `<?xml version="1.0" encoding="utf-8"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="${component}"/></C:comp-filter></C:filter></C:calendar-query>`;
  const res = await dav(cfg, "REPORT", url, { headers: { Depth: "1", ...XML }, body });
  if (res.status === 404) throw new Refusal("This group's shared lists haven't been set up yet. Open the desktop app once to create them.", 409);
  if (!res.ok) throw new Refusal("Couldn't read the shared lists. Try again in a minute.", 502);
  const out = [];
  for (const block of (await res.text()).split(/<\/(?:[\w-]+:)?response>/)) {
    const [href, etag, data] = [tag(block, "href"), tag(block, "getetag"), tag(block, "calendar-data")];
    if (!href || !data) continue;
    for (const c of parseIcs(data)) {
      const item = read(c);
      if (item) out.push({ item, href: new URL(href, url).href, etag });
    }
  }
  return out;
}

/** Saves an item. False when someone else changed it since it was read. */
async function store(cfg, kind, item, found) {
  const url = found?.href ?? `${collection(cfg, kind)}${encodeURIComponent(item.id)}.ics`;
  const guard = found ? (found.etag ? { "If-Match": found.etag } : {}) : { "If-None-Match": "*" };
  const res = await dav(cfg, "PUT", url, { headers: { "Content-Type": "text/calendar; charset=utf-8", ...guard }, body: toIcs(kind, item) });
  if (res.status === 412 || res.status === 409) return false;
  if (!res.ok) throw new Refusal("The change wasn't saved. Try again in a minute.", 502);
  return true;
}

/** Newer than the copy it replaces even if a computer's clock runs fast, because the newest edit wins.
 *  `at`: when a kept change was really made, so an edit made after it on a computer still counts as newer. */
function touched(item, old, at) {
  const now = Math.max(at ? Date.parse(at) : Date.now(), old?.updatedAt ? Date.parse(old.updatedAt) + 1000 : 0);
  return { ...item, updatedAt: new Date(now).toISOString() };
}

/** Changed after `at`? The server keeps whole seconds. */
const isNewer = (item, at) => !!item.updatedAt && Date.parse(item.updatedAt) > Date.parse(at);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const BUSY = "Someone else is changing this at the same moment. Try again.";

/** Reads an item, changes it with `change`, saves it; starts again if someone saved in between. `change` gives null to leave it. */
async function update(cfg, kind, id, change, at) {
  for (let tries = 0; tries < 3; tries++) {
    const found = (await listAll(cfg, kind)).find((x) => x.item.id === id) ?? null;
    const changed = change(found?.item ?? null);
    if (!changed) return null;
    const next = touched(changed, found?.item, at);
    if (await store(cfg, kind, next, found)) return next;
  }
  throw new Refusal(BUSY, 409);
}

async function remove(cfg, kind, id, at) {
  for (let tries = 0; tries < 3; tries++) {
    const found = (await listAll(cfg, kind)).find((x) => x.item.id === id);
    if (!found) return; // already gone
    if (at && isNewer(found.item, at)) throw new Refusal("It was kept, because someone changed it after you deleted it.", 409);
    const res = await dav(cfg, "DELETE", found.href, { headers: found.etag ? { "If-Match": found.etag } : {} });
    if (res.ok || res.status === 404) return;
    if (res.status !== 412) throw new Refusal("It wasn't deleted. Try again in a minute.", 502);
  }
  throw new Refusal(BUSY, 409);
}

/** Changes every item that `match`es, e.g. to point them at a post's new copy. */
async function updateAll(cfg, kind, match, patch) {
  for (const x of await listAll(cfg, kind)) {
    if (!match(x.item) || (await store(cfg, kind, touched({ ...x.item, ...patch }, x.item), x))) continue;
    // Someone saved it in between: change the newer copy, unless it's gone or no longer matches.
    await update(cfg, kind, x.item.id, (now) => (now && match(now) ? { ...now, ...patch } : null));
  }
}

const TEAM_NS = "https://weirdose.com/ns/autoscheduler";

/** The group's people and projects, as the desktop apps share them. */
async function readTeam(cfg) {
  const body = `<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:" xmlns:A="${TEAM_NS}"><D:prop><A:team/></D:prop></D:propfind>`;
  const res = await dav(cfg, "PROPFIND", collection(cfg, "todo"), { headers: { Depth: "0", ...XML }, body });
  try {
    const team = JSON.parse(tag(await res.text(), "team"));
    return team && Array.isArray(team.people) ? team : null;
  } catch {
    return null;
  }
}

/** Keeps a post's project when a change gives it a new id. */
async function movePostProject(cfg, from, to) {
  const team = await readTeam(cfg);
  if (!team?.postProjects?.[from]) return;
  team.postProjects[to] = team.postProjects[from];
  delete team.postProjects[from];
  const at = Math.max(Date.now(), team.updatedAt ? Date.parse(team.updatedAt) + 1 : 0);
  team.updatedAt = new Date(at).toISOString();
  const body = `<?xml version="1.0" encoding="utf-8"?><D:propertyupdate xmlns:D="DAV:" xmlns:A="${TEAM_NS}"><D:set><D:prop><A:team>${xmlText(JSON.stringify(team))}</A:team></D:prop></D:set></D:propertyupdate>`;
  await dav(cfg, "PROPPATCH", collection(cfg, "todo"), { headers: XML, body });
}

// Checking what the phone sent

function text(v, max, what) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new Refusal(`${what} isn't text.`);
  // Control characters would break the calendar file.
  const t = v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim();
  if (t.length > max) throw new Refusal(`${what} is too long.`);
  return t || null;
}

function day(v, what) {
  const t = text(v, 10, what);
  if (t === null) return null;
  const ms = /^\d{4}-\d\d-\d\d$/.test(t) ? Date.parse(`${t}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== t) throw new Refusal(`${what} isn't a date.`);
  return t;
}

function steps(v) {
  if (!Array.isArray(v) || v.length > 100) throw new Refusal("There are too many steps.");
  return v
    .map((s) => {
      const action = text(s?.action, 500, "A step's link");
      if (action && !STEP_ACTIONS.includes(action) && !action.startsWith("https://")) throw new Refusal("That step's link isn't one the app knows.");
      return { title: text(s?.title, 300, "A step"), done: s?.done === true, ...(action && { action }) };
    })
    .filter((s) => s.title);
}

const FIELDS = {
  todo: {
    title: (v) => text(v, 300, "The title"),
    done: (v) => v === true,
    due: (v) => day(v, "The due date"),
    assignee: (v) => text(v, 100, "The name"),
    notes: (v) => text(v, 5000, "The note"),
    steps,
    timelineId: (v) => text(v, 200, "The Timeline item"),
    project: (v) => text(v, 200, "The project"),
  },
  timeline: {
    title: (v) => text(v, 300, "The title"),
    kind: (v) => v,
    start: (v) => day(v, "The start date"),
    end: (v) => day(v, "The end date"),
    notes: (v) => text(v, 5000, "The note"),
    project: (v) => text(v, 200, "The project"),
  },
};
const BLANK = {
  todo: { title: null, done: false, due: null, assignee: null, notes: null, steps: [], timelineId: null, project: null },
  timeline: { title: null, kind: "event", start: null, end: null, notes: null, project: null },
};

/** `old` with the fields the phone changed. Only those: the rest may have changed elsewhere meanwhile. */
function applyChanges(kind, old, id, changes) {
  const next = { ...(old ?? { ...BLANK[kind], id }) };
  for (const [name, check] of Object.entries(FIELDS[kind])) if (Object.hasOwn(changes, name)) next[name] = check(changes[name]);
  if (kind === "todo" && changes.tickStep) {
    // One step, found by its place and wording, so two people ticking different steps both count.
    const { title, done } = changes.tickStep;
    const index = next.steps[changes.tickStep.index]?.title === title ? changes.tickStep.index : next.steps.findIndex((s) => s.title === title);
    if (index < 0) throw new Refusal("The steps have changed since you opened this. Have another look.", 409);
    next.steps = next.steps.map((s, i) => (i === index ? { ...s, done: done === true } : s));
  }
  if (!next.title) throw new Refusal("Give it a title.");
  if (kind === "timeline") {
    if (!["event", "campaign", "date"].includes(next.kind)) throw new Refusal("Pick event, campaign or key date.");
    if (!next.start) throw new Refusal("Pick a date.");
    if (next.end && next.end < next.start) throw new Refusal("The end date is before the start.");
    if (next.end === next.start) next.end = null;
  }
  return next;
}

/** Refuses anything that isn't a change to a To-Do or Timeline item. */
function checkEdit({ kind, op, id, changes }) {
  if (!Object.hasOwn(KINDS, kind) || typeof id !== "string" || !/^[\w@.:{}+-]{1,200}$/.test(id)) throw new Refusal("That change didn't make sense.");
  if (op !== "delete" && (op !== "save" || !changes || typeof changes !== "object")) throw new Refusal("That change didn't make sense.");
}

/** `at` is set for a change that was kept while the computer was off: when it was made. */
async function editPlanner(cfg, body, at) {
  checkEdit(body);
  const { kind, op, id, changes } = body;
  if (op === "delete") {
    await remove(cfg, kind, id, at);
    // A Timeline item's To-Dos are kept and just unlinked.
    if (kind === "timeline") await updateAll(cfg, "todo", (t) => t.timelineId === id, { timelineId: null });
    return { ok: true };
  }
  if (kind === "todo" && changes.timelineId && !(await listAll(cfg, "timeline")).some((x) => x.item.id === changes.timelineId)) {
    throw new Refusal("That Timeline item has been deleted. Pick another one.", 409);
  }
  const item = await update(cfg, kind, id, (old) => {
    if (!old && body.isNew !== true) throw new Refusal("Someone deleted this. Reload to see the latest.", 409);
    // Someone changed it after this was made: only touch what they left alone.
    const kept = at && old && isNewer(old, at) ? Object.fromEntries(Object.entries(changes).filter(([k]) => k === "tickStep" || same(old[k], body.before?.[k]))) : changes;
    return Object.keys(kept).length ? applyChanges(kind, old, id, kept) : null;
  }, at);
  return { item };
}

// Postiz

async function postiz(cfg, method, path, body) {
  let res;
  try {
    res = await fetch(cfg.postiz + path, {
      method,
      headers: { Authorization: cfg.key, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    // A change may have got there even though the answer didn't, so only a read is safe to repeat.
    if (method === "GET") throw new Offline("Couldn't reach Postiz just now. Try again in a minute.");
    throw new Refusal("Couldn't reach Postiz. Reload and check the schedule before trying again.", 503);
  }
  if (method === "GET" && (res.status >= 500 || (res.status >= 300 && res.status < 400))) throw new Offline("Postiz is offline just now. Try again in a minute.");
  if (res.status === 401 || res.status === 403) throw later(new Refusal("Postiz refused the phone site's key. It may have been replaced.", 502));
  if (res.status === 429) throw later(new Refusal("Postiz has had too many requests this hour. Try again later.", 503));
  if (method === "DELETE" && res.status === 404) return null;
  if (!res.ok) throw new Refusal(res.status >= 500 || res.status < 400 ? "Postiz is offline just now. Try again in a minute." : "Postiz didn't accept that change.", 502);
  return res.json().catch(() => null);
}

/** The group's own posts, over the same dates as the snapshot. `accounts` are the snapshot's: a key can open more than one group. */
async function livePosts(cfg, accounts, attachments = false) {
  const at = (days) => new Date(Date.now() + days * DAY_MS).toISOString();
  const q = new URLSearchParams({ startDate: at(-14), endDate: at(60), ...(attachments && { includeAttachments: "true" }) });
  const { posts } = (await postiz(cfg, "GET", `/posts?${q}`)) ?? {};
  if (!Array.isArray(posts)) throw new Refusal("Postiz sent something unexpected.", 502);
  return posts.filter((p) => accounts.includes(p?.integration?.id));
}

const snapPost = (p) => ({ id: p.id, accountId: p.integration.id, publishDate: p.publishDate, state: p.state, caption: p.content ?? "", url: p.releaseURL ?? null, error: p.error ?? null });

/** Points To-Dos and Timeline items at a post's new copy, or frees them when `to` is null. */
async function relink(cfg, from, to) {
  const patch = { postId: to?.id ?? null, postAt: to?.at ?? null };
  for (const kind of ["todo", "timeline"]) await updateAll(cfg, kind, (x) => x.postId === from, patch);
  if (to) await movePostProject(cfg, from, to.id);
}

/** The body for a post's new copy: same account, settings and video, new caption or time. */
function newCopy(post, changes) {
  let settings = post.settings;
  if (typeof settings === "string") {
    try {
      settings = JSON.parse(settings);
    } catch {
      settings = null;
    }
  }
  const ON_COMPUTER = "Postiz didn't say what's attached to this post, so change it in the desktop app instead.";
  if (!settings || typeof settings !== "object" || !Object.keys(settings).length || !Array.isArray(post.attachments)) throw new Refusal(ON_COMPUTER, 409);
  const platform = settings.__type ?? post.integration.providerIdentifier;
  if (!platform) throw new Refusal(ON_COMPUTER, 409);
  const image = post.attachments.map((a) => {
    if (!a?.path || !a.id) throw new Refusal(ON_COMPUTER, 409);
    return { id: a.id, path: a.path, ...(a.alt && { alt: a.alt }), ...(a.thumbnail && { thumbnail: a.thumbnail }), ...(a.thumbnailTimestamp != null && { thumbnailTimestamp: a.thumbnailTimestamp }) };
  });
  const content = changes.caption ?? post.content ?? "";
  if (!content.trim() && !image.length) throw new Refusal("Add a caption.");
  settings = { ...settings, __type: platform };
  // TikTok's title is the caption's first line, so it follows the caption.
  if (platform === "tiktok" && changes.caption !== null) settings.title = [...content.split("\n")[0]].slice(0, 90).join("");
  return {
    type: changes.asDraft ? "draft" : "schedule",
    date: changes.date ?? new Date(post.publishDate).toISOString(),
    shortLink: false,
    tags: [],
    posts: [{ integration: { id: post.integration.id }, value: [{ content, image }], settings }],
  };
}

/** Whether a post can be changed like this right now. Gives the new time and caption. */
function checkPost(post, body) {
  const { op } = body;
  if (!["hold", "resume", "delete", "change"].includes(op)) throw new Refusal("That change didn't make sense.");
  if (!post) throw new Refusal("That post isn't in the schedule any more. Reload to see the latest.", 409);
  if (!["QUEUE", "DRAFT"].includes(post.state)) throw new Refusal("This post has already gone out or failed, so it can't be changed here.", 409);
  const soon = Date.now() + LOCKED_MS;
  const passed = Date.parse(post.publishDate) < soon;
  if (post.state === "QUEUE" && passed) throw new Refusal("This post is about to go out, so it can't be changed now.", 409);
  if (op === "resume" && passed) throw new Refusal("That time has passed. Pick a new time first.");
  if (op !== "change") return {};

  const asDraft = post.state === "DRAFT" && body.schedule !== true;
  let date = null;
  if (body.date != null) {
    const ms = typeof body.date === "string" ? Date.parse(body.date) : NaN;
    if (Number.isNaN(ms)) throw new Refusal("Pick a day and time.");
    if (ms < soon && !asDraft) throw new Refusal("Pick a time that's still to come.");
    date = new Date(ms).toISOString();
  }
  if (!date && !asDraft && passed) throw new Refusal("That time has passed. Pick a new time first.");
  return { date, asDraft, caption: body.caption == null ? null : (text(body.caption, 10000, "The caption") ?? "") };
}

async function editPost(cfg, accounts, body) {
  if (!cfg.key) throw new Refusal("The schedule can't be changed from the phone yet.", 409);
  const { op, id } = body;
  if (typeof id !== "string" || !/^[\w-]{1,100}$/.test(id)) throw new Refusal("That change didn't make sense.");
  const all = await livePosts(cfg, accounts, op === "change");
  // Only a post this group can see.
  const post = all.find((p) => p.id === id);
  const changes = checkPost(post, body);

  if (op === "hold" || op === "resume") {
    await postiz(cfg, "PUT", `/posts/${id}/status`, { status: op === "hold" ? "draft" : "schedule" });
    return { ok: true };
  }

  // Postiz deletes a post's whole group. Each channel's post normally has its own; if not, leave it alone.
  if (post.intervalInDays || (post.group && all.some((p) => p.id !== id && p.group === post.group))) {
    throw new Refusal("This post is tied to others in Postiz, so change it in Postiz instead.", 409);
  }
  if (op === "delete") {
    await postiz(cfg, "DELETE", `/posts/${id}`);
    return finish(cfg, id, null);
  }
  // The new copy goes in first, so a failure on the way never loses the post.
  const copy = newCopy(post, changes);
  const made = await postiz(cfg, "POST", "/posts", copy);
  const newId = Array.isArray(made) ? made[0]?.postId : null;
  if (typeof newId !== "string") throw new Refusal("Postiz didn't confirm the change. Reload and check the schedule before trying again.", 502);
  if (newId !== id) {
    try {
      await postiz(cfg, "DELETE", `/posts/${id}`);
    } catch {
      const undone = await postiz(cfg, "DELETE", `/posts/${newId}`).then(() => true, () => false);
      throw new Refusal(undone ? "The post wasn't changed. Try again in a minute." : "Both the old and the new version are now in the schedule. Reload and delete the one you don't want.", 502);
    }
  }
  return finish(cfg, id, { id: newId, at: copy.date });
}

/** The post itself is done by now, so trouble updating its To-Do is only mentioned. */
async function finish(cfg, id, to) {
  try {
    await relink(cfg, id, to);
    return { ok: true, id: to?.id };
  } catch {
    return { ok: true, id: to?.id, note: "The post is changed, but the To-Do it came from still shows the old time." };
  }
}

// Changes waiting for the computer
//
// The lists and Postiz run on someone's computer. While it's off, changes are kept in
// the WAITING database (tables in mobile/waiting.sql) and shown on every phone. They go
// through in the order they were made: when anyone next opens the site, or within a
// minute of the computer coming back, because mobile/cron/worker.js asks every minute.
// Without WAITING, a change made while the computer is off is refused instead.

/** Tries per visit. Each takes several requests and Cloudflare allows 50. */
const APPLY_AT_ONCE = 5;
/** Someone else is sending it. After this long they must have been cut off. */
const CLAIM_MS = 2 * 60 * 1000;
const MAX_WAITING = 300;

const waitingFor = async (env, group) =>
  env.WAITING
    ? (await env.WAITING.prepare("SELECT n, kind, who, label, body, at, claimed FROM waiting WHERE grp = ? AND problem IS NULL ORDER BY n").bind(group).all()).results.map((r) => ({ ...r, body: JSON.parse(r.body) }))
    : [];

const accountsOf = async (env, group) => ((await kvJson(env, `g/${group}/snapshot.json`))?.accounts ?? []).map((a) => a.id);

/** Sends what's waiting, oldest first. Lists and posts wait separately, since either can be back first. */
async function applyWaiting(env, cfg, group) {
  const rows = await waitingFor(env, group);
  if (!rows.length) return;
  const db = env.WAITING;
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const fail = (row, why) => run("UPDATE waiting SET problem = ? WHERE n = ?", why, row.n);
  const accounts = rows.some((r) => r.kind === "post") ? await accountsOf(env, group) : [];
  const stopped = new Set();
  let left = APPLY_AT_ONCE;
  for (const row of rows) {
    if (stopped.has(row.kind)) continue;
    if (!left--) return;
    const now = Date.now();
    // Only one visit sends each change.
    const mine = await db.prepare("UPDATE waiting SET claimed = ? WHERE n = ? AND (claimed IS NULL OR claimed < ?) RETURNING n").bind(now, row.n, now - CLAIM_MS).first();
    if (!mine) {
      stopped.add(row.kind);
      continue;
    }
    if (row.claimed && row.kind === "post") {
      // Cut off halfway last time. Sending it again could post twice.
      await fail(row, "It may not have gone through. Check the schedule.");
      continue;
    }
    try {
      const done = row.kind === "list" ? await editPlanner(cfg, row.body, row.at) : await editPost(cfg, accounts, row.body);
      await run("DELETE FROM waiting WHERE n = ?", row.n);
      // A changed post has a new id; later changes to it must follow.
      const from = row.body.id;
      if (row.kind === "post" && done.id && done.id !== from) {
        for (const r of rows) if (r.kind === "post" && r.body.id === from) r.body.id = done.id;
        await run("UPDATE waiting SET body = json_set(body, '$.id', ?) WHERE grp = ? AND kind = 'post' AND json_extract(body, '$.id') = ?", done.id, group, from);
      }
    } catch (e) {
      if (e?.retry) {
        await run("UPDATE waiting SET claimed = NULL WHERE n = ?", row.n);
        stopped.add(row.kind);
      } else {
        if (!(e instanceof Refusal)) console.error(e?.stack ?? e);
        await fail(row, e instanceof Refusal ? e.message : "Something went wrong with it.");
      }
    }
  }
}

/** The lists and posts from the servers, or the last ones seen when the computer is off. */
async function newest(env, cfg, group) {
  const snap = (await kvJson(env, `g/${group}/snapshot.json`)) ?? {};
  const accounts = (snap.accounts ?? []).map((a) => a.id);
  const orOffline = (work) => work.catch((e) => (e?.retry ? e : Promise.reject(e)));
  const [lists, livePost] = await Promise.all([
    orOffline(Promise.all([listAll(cfg, "todo"), listAll(cfg, "timeline"), readTeam(cfg)])),
    cfg.key ? orOffline(livePosts(cfg, accounts)).catch((e) => e) : null,
  ]);
  if (lists instanceof Error && !(env.WAITING && lists instanceof Offline)) throw lists;
  const now = new Date().toISOString();
  const row = env.WAITING ? await env.WAITING.prepare("SELECT body FROM seen WHERE grp = ?").bind(group).first() : null;
  const seen = row ? JSON.parse(row.body) : null;
  let out;
  if (!(lists instanceof Error)) {
    const [todos, timeline, team] = lists;
    out = { at: now, todos: todos.map((x) => x.item), timeline: timeline.map((x) => x.item), people: team?.people ?? [], projects: team?.projects ?? [], offline: false };
  } else {
    const people = seen?.people ?? [];
    // The desktop app's copy can be newer than the last one a phone saw. It has names, not ids.
    const fromSnap = !seen || snap.generatedAt > seen.at;
    if (fromSnap && !Array.isArray(snap.todos)) throw lists;
    const idOf = (who) => people.find((p) => p.name === who)?.id ?? who;
    out = {
      at: fromSnap ? snap.generatedAt : seen.at,
      todos: fromSnap ? snap.todos.map((t) => ({ ...t, steps: t.steps ?? [], assignee: idOf(t.assignee) })) : seen.todos,
      timeline: fromSnap ? snap.timeline : seen.timeline,
      people,
      projects: seen?.projects ?? [],
      offline: true,
    };
  }
  if (Array.isArray(livePost)) Object.assign(out, { posts: livePost.map(snapPost), postsAt: now });
  else if (cfg.key) {
    const fromSnap = !seen?.postsAt || (snap.scheduleFresh && snap.generatedAt > seen.postsAt);
    Object.assign(out, fromSnap ? { posts: snap.posts ?? [], postsAt: null } : { posts: seen.posts, postsAt: seen.postsAt });
    out.postsOffline = livePost instanceof Offline && !!env.WAITING;
  }
  if (env.WAITING && !out.offline) {
    const { offline, postsOffline, ...copy } = out;
    copy.people = copy.people.map(({ id, name, color, email }) => ({ id, name, color, email }));
    await env.WAITING.prepare("INSERT OR REPLACE INTO seen (grp, body) VALUES (?, ?)").bind(group, JSON.stringify(copy)).run();
  }
  out.canPost = Array.isArray(livePost) || !!out.postsOffline;
  return out;
}

/** Shows a waiting change as if it had gone through. */
function overlay(view, { kind, body }) {
  if (kind === "post") {
    view.posts = (view.posts ?? []).flatMap((p) => {
      if (p.id !== body.id) return [p];
      if (body.op === "delete") return [];
      if (body.op !== "change") return [{ ...p, state: body.op === "hold" ? "DRAFT" : "QUEUE" }];
      return [{ ...p, publishDate: body.date ?? p.publishDate, caption: body.caption ?? p.caption, state: body.schedule === true ? "QUEUE" : p.state }];
    });
    return;
  }
  const list = body.kind === "todo" ? "todos" : "timeline";
  const old = view[list].find((x) => x.id === body.id) ?? null;
  if (body.op === "delete") {
    view[list] = view[list].filter((x) => x !== old);
    if (list === "timeline") view.todos = view.todos.map((t) => (t.timelineId === body.id ? { ...t, timelineId: null } : t));
    return;
  }
  if (!old && body.isNew !== true) return;
  try {
    const next = applyChanges(body.kind, old, body.id, body.changes);
    view[list] = old ? view[list].map((x) => (x === old ? next : x)) : [...view[list], next];
  } catch {
    // It no longer fits. Its sender hears about it when it's sent.
  }
}

async function currentView(env, cfg, group) {
  const view = await newest(env, cfg, group);
  const rows = await waitingFor(env, group);
  rows.forEach((r) => overlay(view, r));
  return { view, rows };
}

/** Keeps a change until the computer is back. Checked now against the last known lists, so mistakes show straight away. */
async function keep(env, cfg, group, email, kind, body) {
  const { view, rows } = await currentView(env, cfg, group);
  if (rows.length >= MAX_WAITING) throw new Refusal("Too many changes are waiting for the computer to come back on.", 503);
  const kept = { ...body };
  let label;
  if (kind === "post") {
    if (!cfg.key) throw new Refusal("The schedule can't be changed from the phone yet.", 409);
    const post = view.posts?.find((p) => p.id === body.id);
    checkPost(post, body);
    label = post.caption.replace(/<[^>]+>/g, " ").trim().slice(0, 60) || "A post";
  } else {
    checkEdit(body);
    const old = view[body.kind === "todo" ? "todos" : "timeline"].find((x) => x.id === body.id) ?? null;
    label = old?.title;
    if (body.op === "save") {
      if (!old && body.isNew !== true) throw new Refusal("Someone deleted this. Reload to see the latest.", 409);
      const { changes } = body;
      if (body.kind === "todo" && changes.timelineId && !view.timeline.some((i) => i.id === changes.timelineId)) throw new Refusal("That Timeline item has been deleted. Pick another one.", 409);
      label = applyChanges(body.kind, old, body.id, changes).title;
      // What it said before, to spot what others change meanwhile.
      kept.before = old ? Object.fromEntries(Object.keys(changes).filter((k) => k !== "tickStep").map((k) => [k, old[k] ?? null])) : {};
    }
  }
  await env.WAITING.prepare("INSERT INTO waiting (grp, kind, who, label, body, at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(group, kind, email, label ?? "An item", JSON.stringify(kept), new Date().toISOString())
    .run();
  return { ok: true, waiting: true };
}

/** Makes a change now if the computer is on, or keeps it for later. Never ahead of one already waiting. */
async function change(env, cfg, group, email, kind, body) {
  if (env.WAITING) {
    await applyWaiting(env, cfg, group);
    if ((await waitingFor(env, group)).some((r) => r.kind === kind)) return keep(env, cfg, group, email, kind, body);
  }
  try {
    return kind === "list" ? await editPlanner(cfg, body) : await editPost(cfg, await accountsOf(env, group), body);
  } catch (e) {
    if (!env.WAITING || !(e instanceof Offline)) throw e;
    return keep(env, cfg, group, email, kind, body);
  }
}

/** What the phone shows: the newest lists and posts, with anything still waiting already in place. */
async function live(env, cfg, group, email) {
  await applyWaiting(env, cfg, group);
  const { view, rows } = await currentView(env, cfg, group);
  const { people } = view;
  const nameOf = (who) => people.find((p) => p.id === who || p.name?.toLowerCase() === who?.trim().toLowerCase())?.name ?? who;
  const problems = env.WAITING ? (await env.WAITING.prepare("SELECT n, label, problem FROM waiting WHERE grp = ? AND who = ? AND problem IS NOT NULL ORDER BY n").bind(group, email).all()).results : [];
  return {
    todos: view.todos.map((t) => ({ ...t, assignee: t.assignee && nameOf(t.assignee) })),
    timeline: view.timeline,
    // Emails, logins and the calendar link's secret stay here.
    people: people.map(({ id, name, color }) => ({ id, name, color })),
    projects: view.projects.filter((p) => !p.archived).map(({ id, name }) => ({ id, name })),
    me: people.find((p) => p.email?.toLowerCase() === email)?.name ?? null,
    posts: view.canPost ? view.posts : null,
    canPost: view.canPost,
    offline: view.offline || !!view.postsOffline,
    waiting: rows.length,
    problems,
  };
}

/** Asked every minute by mobile/cron/worker.js. It only sends changes people already made, so anyone may ask. */
async function applyAll(env) {
  let groups = [];
  try {
    groups = Object.keys(JSON.parse(env.EDITING || "{}"));
  } catch {
    // answered as nothing to do
  }
  if (!env.WAITING) return;
  for (const { grp } of (await env.WAITING.prepare("SELECT DISTINCT grp FROM waiting WHERE problem IS NULL").all()).results) {
    const cfg = groups.includes(grp) ? editingFor(env, grp) : null;
    if (cfg) await applyWaiting(env, cfg, grp);
  }
}

async function editing(request, env, url, group, action, email) {
  const cfg = editingFor(env, group);
  if (!cfg) return json({ error: "view-only", message: "This group can only be changed in the desktop app." }, 404);
  try {
    if (action === "live.json") {
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      return json(await live(env, cfg, group, email));
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const body = await ownJson(request, url, 40000);
    if (!body) return json({ error: "bad-request", message: "That change didn't make sense." }, 400);
    if (body.op === "seen-problem" && env.WAITING) {
      await env.WAITING.prepare("DELETE FROM waiting WHERE n = ? AND grp = ? AND who = ? AND problem IS NOT NULL").bind(Number(body.n) || 0, group, email).run();
      return json({ ok: true });
    }
    return json(await change(env, cfg, group, email, action === "edit" ? "list" : "post", body));
  } catch (e) {
    if (e instanceof Refusal) return json({ error: "refused", message: e.message }, e.status);
    console.error(e?.stack ?? e);
    return json({ error: "failed", message: "Something went wrong and the change may not be saved. Reload to check." }, 500);
  }
}

/** The JSON body of a request made by this site's own pages, or null: another site can't send JSON here, or fake Origin. */
async function ownJson(request, url, max) {
  if (request.headers.get("Origin") !== url.origin || !(request.headers.get("Content-Type") || "").startsWith("application/json")) return null;
  const body = await request.text();
  try {
    const v = body.length <= max ? JSON.parse(body) : null;
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

export default {
  // For the tests (mobile/worker.test.mjs); Cloudflare only calls fetch.
  _test: { signedInEmail, mayView, parseIcs, todoFrom, itemFrom, toIcs },

  async fetch(request, env) {
    const url = new URL(request.url);

    // "Add to my calendar" feeds: /feed/<secret>.ics, read-only, published by the desktop app.
    // Calendar apps can't sign in to Cloudflare Access, so this path is the only one Access lets through.
    // The every-minute nudge for waiting changes can't either.
    if (url.pathname.startsWith("/feed/")) {
      if (url.pathname === "/feed/apply" && request.method === "POST") {
        await applyAll(env);
        return new Response(null, { status: 204 });
      }
      const feed = url.pathname.match(/^\/feed\/([a-z0-9]{24,64})\.ics$/);
      const body = feed && request.method === "GET" && env.SNAPSHOTS ? await env.SNAPSHOTS.get(`feed/${feed[1]}.ics`) : null;
      return body === null ? new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } }) : new Response(body, { headers: ICS_HEADERS });
    }

    // The list of who-sees-what is for this worker only.
    if (url.pathname === "/access.json") return new Response("Not found", { status: 404 });

    if (url.pathname.startsWith("/push/")) {
      const email = await signedInEmail(request);
      if (!email) return json({ error: "signed-out", message: "Your sign-in has expired. Reload to sign in again." }, 401);
      return push(request, env, url, email);
    }

    const snap = url.pathname.match(/^\/g\/([^/]+)\/snapshot\.json$/);
    const isData = url.pathname === "/groups.json" || url.pathname === "/research.json" || snap || url.pathname.startsWith("/g/");
    if (!isData) return env.ASSETS.fetch(request);

    const edits = url.pathname.match(/^\/g\/([A-Za-z0-9-]+)\/(live\.json|edit|post)$/);
    if (!edits && request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    const email = await signedInEmail(request);
    if (!email) return json({ error: "signed-out", message: "Your sign-in has expired. Reload to sign in again." }, 401);

    // Research is general trend research, the same for every group.
    if (url.pathname === "/research.json") {
      const body = env.SNAPSHOTS ? await env.SNAPSHOTS.get("research.json") : null;
      return body !== null ? json(body) : env.ASSETS.fetch(request);
    }

    const access = await kvJson(env, "access.json");
    let groups = await kvJson(env, "groups.json");
    if (!Array.isArray(groups)) {
      const res = await env.ASSETS.fetch(new Request(new URL("/groups.json", url), request));
      groups = res.ok ? await res.json().catch(() => []) : [];
    }

    if (url.pathname === "/groups.json") {
      return json(groups.filter((g) => g && mayView(email, g.id, access, groups)));
    }

    if (edits) {
      if (!mayView(email, edits[1], access, groups)) return json(NOT_YOURS, 403);
      return editing(request, env, url, edits[1], edits[2], email);
    }

    const id = snap && /^[A-Za-z0-9-]+$/.test(snap[1]) ? snap[1] : null;
    if (!id) return new Response("Not found", { status: 404 });
    if (!mayView(email, id, access, groups)) return json(NOT_YOURS, 403);
    const body = env.SNAPSHOTS ? await env.SNAPSHOTS.get(`g/${id}/snapshot.json`) : null;
    return body !== null ? json(body) : env.ASSETS.fetch(request);
  },
};
