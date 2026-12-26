// node --test. Uses stand-ins for Postiz and Radicale that record what reaches them.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { Store, cleanCode, newCode, slug } from "./store.mjs";
import { Postiz, sign } from "./postiz.mjs";
import { createGateway, davPath, isPostizCall } from "./server.mjs";

const listen = (s) => new Promise((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${s.address().port}`)));
let store, gate, url, calls, fakes, acme, bravo, orgFails = false;

const call = async (method, path, { token, body, headers = {}, at = url } = {}) => {
  const res = await fetch(at + path, {
    method,
    headers: { ...(token ? { authorization: token } : {}), ...(body && typeof body === "object" ? { "content-type": "application/json" } : {}), ...headers },
    body: body && typeof body === "object" ? JSON.stringify(body) : body,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
};
const dav = (who, method, path, user = who.person.id) => call(method, path, { headers: { authorization: "Basic " + Buffer.from(`${user}:${who.token}`).toString("base64") } });
const host = async (groupName, code = store.createCode("beta").code) => call("POST", "/v1/groups", { body: { code, groupName, name: "Sam", email: "sam@example.com" } });

before(async () => {
  calls = [];
  let n = 0;
  const recorder = (name) => http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    calls.push({ name, method: req.method, url: req.url, headers: req.headers, body });
    res.setHeader("content-type", "application/json");
    res.setHeader("set-cookie", "secret=1");
    if (req.url === "/enterprise/create-user") {
      if (orgFails) return res.end(JSON.stringify({ success: false }));
      n++;
      return res.end(JSON.stringify({ id: `org-${n}`, apiKey: `key-${n}` }));
    }
    if (req.url === "/public/v1/integrations/connect") return res.end(JSON.stringify({ url: "https://accounts.example/connect" }));
    res.end("[]");
  });
  fakes = [recorder("postiz"), recorder("radicale")];
  const [postizUrl, radicaleUrl] = await Promise.all(fakes.map(listen));
  store = new Store(":memory:", randomBytes(32));
  gate = createGateway({ store, postiz: new Postiz({ url: postizUrl, jwtSecret: "s" }), radicaleUrl, publicUrl: "https://api.example", tries: 1000, log: () => {} });
  url = await listen(gate);
  acme = (await host("Acme Films")).json;
  bravo = (await host("Bravo")).json;
});
after(() => [gate, ...fakes].forEach((s) => (s.close(), s.closeAllConnections())));

test("hosting a group gives its owner a token, never the Postiz key", async () => {
  assert.equal(acme.person.role, "owner");
  assert.equal(acme.calendar.url, `https://api.example/cal/${acme.group.id}`);
  assert.equal(acme.calendar.prefix, "acme-films");
  assert.ok(!JSON.stringify(acme).includes("key-"));
  const saved = JSON.stringify([store.group(acme.group.id), store.db.prepare("SELECT * FROM people").all()]);
  assert.ok(!saved.includes("key-1") && !saved.includes(acme.token), "neither is stored readable");
});

test("each token reaches Postiz with its own group's key only", async () => {
  for (const [who, key] of [[acme, "key-1"], [bravo, "key-2"]]) {
    calls.length = 0;
    const r = await call("GET", "/api/public/v1/posts?startDate=x", { token: who.token, headers: { "x-postiz-org": "org-1", cookie: "a=b", impersonate: "org-1" } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(calls[0].url, "/public/v1/posts?startDate=x");
    assert.equal(calls[0].headers.authorization, key);
    for (const h of ["x-postiz-org", "cookie", "impersonate"]) assert.equal(calls[0].headers[h], undefined, h);
  }
});

test("uploads are passed on whole", async () => {
  calls.length = 0;
  const body = "x".repeat(3_000_000);
  assert.equal((await call("POST", "/api/public/v1/upload", { token: acme.token, body, headers: { "content-type": "video/mp4" } })).status, 200);
  assert.equal(calls[0].body.length, body.length);
});

test("Postiz calls the app doesn't need are refused", async () => {
  calls.length = 0;
  for (const [m, p] of [["GET", "/users?name=a"], ["GET", "/media"], ["GET", "/debug/account"], ["POST", "/integrations/connect"], ["GET", "/posts/../users"], ["GET", "/posts/%2e%2e/users"], ["PUT", "/posts/a/date"], ["DELETE", "/posts/group/a"]]) {
    assert.equal((await call(m, `/api/public/v1${p}`, { token: acme.token })).status, 404, `${m} ${p}`);
  }
  assert.equal(calls.length, 0);
  assert.ok(isPostizCall("DELETE", "/posts/abc-1"));
  assert.ok(!isPostizCall("DELETE", "/posts/a%2Fb"));
});

test("no token, a made-up token and a raw Postiz key are all refused", async () => {
  calls.length = 0;
  for (const token of [undefined, "dd_nope", "key-1", acme.group.id]) assert.equal((await call("GET", "/api/public/v1/posts", { token })).status, 401);
  assert.equal((await call("GET", "/v1/people")).status, 401);
  assert.equal(calls.length, 0);
});

test("a group's lists open only for that group", async () => {
  calls.length = 0;
  const own = await dav(acme, "PROPFIND", `/cal/${acme.group.id}/acme-films-todo/`);
  assert.equal(own.status, 200);
  assert.equal(calls[0].headers["x-remote-user"], acme.group.id);
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[0].url, `/${acme.group.id}/acme-films-todo/`);
  calls.length = 0;
  for (const p of [`/cal/${bravo.group.id}/bravo-todo/`, "/cal/", `/cal/${acme.group.id}x/`, `/cal/${acme.group.id}/%2e%2e/${bravo.group.id}/`, `/cal/${acme.group.id}/%252e%252e/${bravo.group.id}/`, `/cal/${acme.group.id}//${bravo.group.id}/`]) {
    assert.equal((await dav(acme, "PROPFIND", p)).status, 403, p);
  }
  assert.equal((await dav(acme, "PROPFIND", `/cal/${acme.group.id}/`, bravo.person.id)).status, 401);
  assert.equal(calls.length, 0);
});

test("someone else's remote-user header is ignored", async () => {
  calls.length = 0;
  const authorization = "Basic " + Buffer.from(`${acme.person.id}:${acme.token}`).toString("base64");
  await call("PROPFIND", `/cal/${acme.group.id}/a/`, { headers: { authorization, "x-remote-user": bravo.group.id } });
  assert.equal(calls[0].headers["x-remote-user"], acme.group.id);
});

test("whole lists can't be deleted, single items can", async () => {
  assert.equal((await dav(acme, "DELETE", `/cal/${acme.group.id}/`)).status, 403);
  assert.equal((await dav(acme, "DELETE", `/cal/${acme.group.id}/acme-films-todo/`)).status, 403);
  assert.equal((await dav(acme, "DELETE", `/cal/${acme.group.id}/acme-films-todo/1.ics`)).status, 200);
  assert.equal((await dav(acme, "MOVE", `/cal/${acme.group.id}/acme-films-todo/1.ics`)).status, 405);
});

test("invites work once, for the right group, and only the owner makes them", async () => {
  const { code } = (await call("POST", "/v1/invites", { token: acme.token, body: {} })).json;
  const both = await Promise.all([1, 2].map(() => call("POST", "/v1/join", { body: { code: code.toLowerCase(), name: "Jo" } })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 403]);
  const jo = both.find((r) => r.status === 201).json;
  assert.equal(jo.group.id, acme.group.id);
  assert.equal(jo.person.role, "member");
  for (const [m, p] of [["POST", "/v1/invites"], ["POST", "/v1/connect"], ["DELETE", `/v1/people/${acme.person.id}`]]) {
    assert.equal((await call(m, p, { token: jo.token })).status, 403);
  }
  // Another group's owner can't remove Jo; Acme's owner can, and it bites at once.
  assert.equal((await call("DELETE", `/v1/people/${jo.person.id}`, { token: bravo.token })).status, 404);
  assert.equal((await call("GET", "/v1/me", { token: jo.token })).status, 200);
  assert.equal((await call("DELETE", `/v1/people/${jo.person.id}`, { token: acme.token })).status, 200);
  assert.equal((await call("GET", "/v1/me", { token: jo.token })).status, 401);
  assert.equal((await dav(jo, "PROPFIND", `/cal/${acme.group.id}/`)).status, 401);
  assert.equal((await call("DELETE", `/v1/people/${acme.person.id}`, { token: acme.token })).status, 404, "the owner stays");
});

test("people lists show only your own group", async () => {
  assert.deepEqual((await call("GET", "/v1/people", { token: bravo.token })).json.map((p) => p.id), [bravo.person.id]);
});

test("host codes: wrong kind, used, expired, and given back when Postiz fails", async () => {
  const invite = store.createCode("invite", { groupId: acme.group.id }).code;
  assert.equal((await host("X", invite)).status, 403);
  assert.equal((await host("X", store.createCode("beta", { days: -1 }).code)).status, 403);
  const code = store.createCode("beta").code;
  orgFails = true;
  assert.equal((await host("X", code)).status, 502);
  orgFails = false;
  assert.equal((await host("X", code)).status, 201);
  assert.equal((await host("X", code)).status, 403);
});

test("a paused group is locked out everywhere until it's resumed", async () => {
  store.setStatus(bravo.group.id, "paused");
  assert.equal((await call("GET", "/api/public/v1/posts", { token: bravo.token })).status, 403);
  assert.equal((await dav(bravo, "PROPFIND", `/cal/${bravo.group.id}/`)).status, 403);
  store.setStatus(bravo.group.id, "active");
  assert.equal((await call("GET", "/api/public/v1/posts", { token: bravo.token })).status, 200);
});

test("connecting an account uses the group's own key and known platforms", async () => {
  calls.length = 0;
  const r = await call("POST", "/v1/connect", { token: bravo.token, body: { platform: "youtube" } });
  assert.equal(r.json.url, "https://accounts.example/connect");
  assert.equal(calls[0].headers.authorization, "key-2");
  assert.equal((await call("POST", "/v1/connect", { token: bravo.token, body: { platform: "reddit" } })).status, 400);
});

test("guessing codes is slowed down, and a faked address doesn't help", async () => {
  const g = createGateway({ store, postiz: null, radicaleUrl: "", publicUrl: "https://x", trustProxy: true, tries: 3, log: () => {} });
  const at = await listen(g);
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await call("POST", "/v1/join", { at, body: { code: "JOIN-A", name: "x" }, headers: { "x-forwarded-for": `9.9.9.${i}, 1.2.3.4` } })).status);
  g.close();
  g.closeAllConnections();
  assert.deepEqual(statuses, [403, 403, 403, 429, 429]);
});

test("bad input gets a plain answer", async () => {
  assert.equal((await call("POST", "/v1/join", { body: "nope", headers: { "content-type": "application/json" } })).status, 400);
  assert.equal((await call("POST", "/v1/join", { body: { code: { a: 1 }, name: ["x"] } })).status, 400);
  assert.equal((await call("POST", "/v1/join", { body: { name: "a".repeat(20_000) } })).status, 413);
  assert.equal((await call("GET", "/nope")).status, 404);
});

test("small pieces", () => {
  assert.equal(slug("Acme Films!"), "acme-films");
  assert.equal(slug("映画"), "group");
  assert.match(newCode("beta"), /^HOST(-[A-HJ-NP-Z2-9]{4}){4}$/);
  assert.equal(cleanCode(" join-ab cd "), "JOINABCD");
  assert.equal(davPath("/cal/%zz", "a"), null);
  assert.equal(davPath("/cal/a/b%20c/", "a"), "/cal/a/b c/");
  assert.equal(sign({ a: 1 }, "k").split(".").length, 3);
  const s = new Store(":memory:", randomBytes(32));
  assert.equal(s.unseal(s.seal("héllo")), "héllo");
});
