// Proves on a running server that two groups can't reach each other's data.
//   node check-isolation.mjs <gateway address> <host code 1> <host code 2>
// Keeps the two test groups in check-groups.json (private: it holds their
// logins). Run it again without codes after connecting an account to each
// group, and it also tries to post with, read and delete across groups.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [base, ...codes] = process.argv.slice(2);
const FILE = "check-groups.json";
let failed = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `  ${detail}`}`);
};
const call = async (method, path, { token, basic, body, type = "application/json", headers = {} } = {}) => {
  const auth = token ?? (basic && "Basic " + Buffer.from(basic).toString("base64"));
  const res = await fetch(base + path, { method, body, headers: { ...(auth ? { authorization: auth } : {}), ...(body && !(body instanceof FormData) ? { "content-type": type } : {}), ...headers } });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
};

let groups;
if (codes.length === 2) {
  groups = [];
  for (const [i, code] of codes.entries()) {
    const r = await call("POST", "/v1/groups", { body: JSON.stringify({ code, groupName: `Check ${i + 1}`, name: "Tester", email: "test@example.com" }) });
    if (r.status !== 201) throw new Error(`Couldn't create group ${i + 1}: ${r.text}`);
    groups.push(r.json);
  }
  writeFileSync(FILE, JSON.stringify(groups), { mode: 0o600 });
} else if (existsSync(FILE)) groups = JSON.parse(readFileSync(FILE, "utf8"));
else throw new Error("Give two host codes the first time.");

const [a, b] = groups;
const cal = (g, rest = "") => `/cal/${g.group.id}/${rest}`;
const login = (g) => `${g.person.id}:${g.token}`;

// To-Dos
for (const g of groups) {
  await call("MKCALENDAR", cal(g, `${g.calendar.prefix}-todo/`), { basic: login(g) });
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//check//EN\r\nBEGIN:VTODO\r\nUID:item-${g.group.id}\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:Secret of ${g.group.id}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`;
  const put = await call("PUT", cal(g, `${g.calendar.prefix}-todo/item.ics`), { basic: login(g), body: ics, type: "text/calendar" });
  check(`${g.group.name} can save a To-Do`, [201, 204].includes(put.status), `${put.status} ${put.text}`);
}
const report = (href) => `<?xml version="1.0"?><C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-data/></D:prop><D:href>${href}</D:href></C:calendar-multiget>`;
for (const [me, other] of [[a, b], [b, a]]) {
  const mine = await call("GET", cal(me, `${me.calendar.prefix}-todo/item.ics`), { basic: login(me) });
  check(`${me.group.name} reads its own To-Do`, mine.text.includes(me.group.id), mine.status);
  const target = cal(other, `${other.calendar.prefix}-todo/item.ics`);
  for (const m of ["GET", "PUT", "DELETE", "PROPFIND"]) {
    const r = await call(m, target, { basic: login(me), ...(m === "PUT" ? { body: "x", type: "text/calendar" } : {}) });
    check(`${me.group.name} can't ${m} ${other.group.name}'s To-Do`, r.status === 403, r.status);
  }
  const sneaky = await call("REPORT", cal(me, `${me.calendar.prefix}-todo/`), { basic: login(me), body: report(target), type: "application/xml", headers: { depth: "1" } });
  check(`${me.group.name} can't ask for it from inside its own list`, !sneaky.text.includes(`Secret of ${other.group.id}`), sneaky.text);
}
const still = await call("GET", cal(b, `${b.calendar.prefix}-todo/item.ics`), { basic: login(b) });
check("Both To-Dos are still there", still.text.includes(`Secret of ${b.group.id}`), still.status);

// Posts and accounts
const api = (g, method, path, opts = {}) => call(method, `/api/public/v1${path}`, { token: g.token, ...opts });
const range = `/posts?startDate=2020-01-01T00:00:00.000Z&endDate=2099-01-01T00:00:00.000Z`;
const accounts = [];
for (const g of groups) {
  const r = await api(g, "GET", "/integrations");
  check(`${g.group.name} reaches its own posting account list`, r.status === 200 && Array.isArray(r.json), r.text);
  accounts.push(r.json ?? []);
  check(`${g.group.name} can't use Postiz's own key routes`, (await api(g, "GET", "/users?name=a")).status === 404);
}
const ids = accounts.map((l) => l.map((x) => x.id));
check("The two account lists share nothing", !ids[0].some((x) => ids[1].includes(x)));

if (ids[0].length && ids[1].length) {
  const SETTINGS = {
    youtube: { title: "isolation check", type: "private", selfDeclaredMadeForKids: "no", tags: [] },
    instagram: { post_type: "post" },
    tiktok: { privacy_level: "SELF_ONLY", duet: false, stitch: false, comment: false, autoAddMusic: "no", brand_content_toggle: false, brand_organic_toggle: false, content_posting_method: "UPLOAD" },
  };
  const draft = (id, type) => JSON.stringify({ type: "draft", date: "2090-01-01T10:00:00.000Z", shortLink: false, tags: [], posts: [{ integration: { id }, value: [{ content: "isolation check", image: [] }], settings: { __type: type, ...SETTINGS[type] } }] });
  for (const [i, j] of [[0, 1], [1, 0]]) {
    const [me, other] = [groups[i], groups[j]];
    const theirs = accounts[j][0];
    const made = await api(other, "POST", "/posts", { body: draft(theirs.id, theirs.identifier) });
    const postId = made.json?.[0]?.postId;
    check(`${other.group.name} can save a draft for its own account`, !!postId, `${made.status} ${made.text}`);
    if (!postId) continue;
    // Same request as the one that just worked, so a refusal can only be about the group.
    const cross = await api(me, "POST", "/posts", { body: draft(theirs.id, theirs.identifier) });
    check(`${me.group.name} can't post to ${other.group.name}'s account`, cross.status >= 400, `${cross.status} ${cross.text}`);
    check(`${me.group.name} doesn't see it`, !(await api(me, "GET", range)).text.includes(postId));
    await api(me, "DELETE", `/posts/${postId}`);
    check(`${me.group.name} can't delete it`, (await api(other, "GET", range)).text.includes(postId));
    const stats = await api(me, "GET", `/analytics/${theirs.id}?date=7`);
    check(`${me.group.name} can't read its analytics`, stats.status >= 400 || !stats.json?.length, `${stats.status} ${stats.text}`);
    await api(other, "DELETE", `/posts/${postId}`);
  }
} else console.log("SKIP  posting across groups: connect one account to each group, then run this again without codes");

console.log(failed ? `\n${failed} check${failed > 1 ? "s" : ""} FAILED` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
