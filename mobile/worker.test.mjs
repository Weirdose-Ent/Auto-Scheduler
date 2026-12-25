// Tests for the phone site's worker (mobile/public/_worker.js): who can see which group.
// Run: node --test mobile/
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./public/_worker.js";

const { signedInEmail, mayView } = worker._test;
const TEAM = "https://tiny-haze-c68a.cloudflareaccess.com";
const AUD = "29ec39362c69aac058cc13fa77d8dd2ca8d3ede026c52910b14c471c54d810de";

const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const now = 1_800_000_000;

async function token(claims, kid = "k1", key = pair.privateKey) {
  const head = b64url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid })));
  const body = b64url(new TextEncoder().encode(JSON.stringify({ iss: TEAM, aud: [AUD], exp: now + 3600, email: "Jo@Example.com", ...claims })));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}
const req = (t, how = "header") =>
  new Request("https://view.weirdose.com/groups.json", { headers: how === "header" ? { "Cf-Access-Jwt-Assertion": t } : { Cookie: `x=1; CF_Authorization=${t}` } });

test("a valid Access token gives the email, from the header or the cookie", async () => {
  assert.equal(await signedInEmail(req(await token({})), now, [jwk]), "jo@example.com");
  assert.equal(await signedInEmail(req(await token({}), "cookie"), now, [jwk]), "jo@example.com");
});

test("bad tokens give nobody", async () => {
  assert.equal(await signedInEmail(new Request("https://view.weirdose.com/"), now, [jwk]), null, "no token");
  assert.equal(await signedInEmail(req(await token({ exp: now - 1 })), now, [jwk]), null, "expired");
  assert.equal(await signedInEmail(req(await token({ aud: ["someone-else"] })), now, [jwk]), null, "other application");
  assert.equal(await signedInEmail(req(await token({ iss: "https://evil.cloudflareaccess.com" })), now, [jwk]), null, "other team");
  assert.equal(await signedInEmail(req(await token({}, "unknown")), now, [jwk]), null, "unknown key");
  const other = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign"],
  );
  assert.equal(await signedInEmail(req(await token({}, "k1", other.privateKey)), now, [jwk]), null, "forged signature");
  const t = await token({});
  const [h, , s] = t.split(".");
  const swapped = b64url(new TextEncoder().encode(JSON.stringify({ iss: TEAM, aud: [AUD], exp: now + 3600, email: "boss@example.com" })));
  assert.equal(await signedInEmail(req(`${h}.${swapped}.${s}`), now, [jwk]), null, "edited claims");
});

test("people only see groups that list their email", () => {
  const groups = [{ id: "a" }, { id: "b" }];
  const access = { a: ["jo@example.com"], b: ["sam@example.com"] };
  assert.equal(mayView("jo@example.com", "a", access, groups), true);
  assert.equal(mayView("jo@example.com", "b", access, groups), false);
  assert.equal(mayView(null, "a", access, groups), false);
});

test("a group with no email list is only open while it's the only group", () => {
  assert.equal(mayView("jo@example.com", "a", null, [{ id: "a" }]), true, "today's single group keeps working");
  assert.equal(mayView("jo@example.com", "a", null, [{ id: "a" }, { id: "b" }]), false, "a second group closes it");
  assert.equal(mayView("jo@example.com", "b", { a: ["jo@example.com"] }, [{ id: "a" }, { id: "b" }]), false);
  assert.equal(mayView("jo@example.com", "z", null, [{ id: "a" }]), false, "unknown group");
});

function kv(entries) {
  return { get: async (k) => (k in entries ? entries[k] : null) };
}
const assets = { fetch: async () => new Response("site", { status: 200 }) };

test("the worker filters groups.json and refuses other groups' snapshots", async () => {
  // The worker fetches Access's public keys; hand it the test key instead.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => (String(u).startsWith(TEAM) ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(u));
  try {
    const env = {
      ASSETS: assets,
      SNAPSHOTS: kv({
        "groups.json": JSON.stringify([{ id: "a", name: "A" }, { id: "b", name: "B" }]),
        "access.json": JSON.stringify({ a: ["jo@example.com"], b: ["sam@example.com"] }),
        "g/a/snapshot.json": '{"group":{"id":"a"}}',
        "g/b/snapshot.json": '{"group":{"id":"b"}}',
      }),
    };
    const t = await token({ exp: Math.floor(Date.now() / 1000) + 600 });
    const get = (path) => worker.fetch(new Request(`https://view.weirdose.com${path}`, { headers: { "Cf-Access-Jwt-Assertion": t } }), env);
    assert.deepEqual(await (await get("/groups.json")).json(), [{ id: "a", name: "A" }]);
    assert.equal((await get("/g/a/snapshot.json")).status, 200);
    assert.equal((await get("/g/b/snapshot.json")).status, 403);
    assert.equal((await get("/access.json")).status, 404);
    const anon = await worker.fetch(new Request("https://view.weirdose.com/g/a/snapshot.json"), env);
    assert.equal(anon.status, 401);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("phones can sign up for notifications, and only from this site", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => (String(u).startsWith(TEAM) ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(u));
  try {
    const store = new Map([["push/key.json", '{"publicKey":"BPub"}'], ["push/vapid.json", '{"private":"secret"}']]);
    const env = {
      ASSETS: assets,
      SNAPSHOTS: { get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) },
    };
    const exp = Math.floor(Date.now() / 1000) + 600;
    const jo = await token({ exp });
    const sam = await token({ exp, email: "sam@example.com" });
    const site = "https://view.weirdose.com";
    const call = (path, body, { who = jo, origin = site, type = "application/json" } = {}) =>
      worker.fetch(
        new Request(site + path, {
          method: body ? "POST" : "GET",
          headers: { ...(who && { "Cf-Access-Jwt-Assertion": who }), ...(body && { Origin: origin, "Content-Type": type }) },
          body: body && JSON.stringify(body),
        }),
        env,
      );
    const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "BKey_-", auth: "au" }, posts: false };
    const subs = () => [...store.keys()].filter((k) => k.startsWith("push/sub/"));

    assert.deepEqual(await (await call("/push/key.json")).json(), { publicKey: "BPub" });
    assert.equal((await call("/push/key.json", null, { who: null })).status, 401);
    for (const secret of ["/push/vapid.json", "/push/sub/abc", "/push/state/abc"]) assert.equal((await call(secret)).status, 404, secret);

    assert.equal((await call("/push/subscribe", sub, { who: null })).status, 401, "signed out");
    assert.equal((await call("/push/subscribe", sub, { origin: "https://evil.example" })).status, 400, "another site");
    assert.equal((await call("/push/subscribe", sub, { type: "text/plain" })).status, 400);
    for (const endpoint of ["https://evil.example/x", "http://web.push.apple.com/x", "https://push.apple.com.evil.example/x", 5]) {
      assert.equal((await call("/push/subscribe", { ...sub, endpoint })).status, 400, String(endpoint));
    }
    assert.equal(subs().length, 0);

    assert.equal((await call("/push/subscribe", { ...sub, email: "boss@example.com" })).status, 200);
    const saved = JSON.parse(store.get(subs()[0]));
    assert.equal(saved.email, "jo@example.com", "the email comes from the sign-in, not the request");
    assert.deepEqual([saved.todos, saved.posts], [true, false]);
    await call("/push/subscribe", sub);
    assert.equal(subs().length, 1, "the same phone is saved once");

    await call("/push/unsubscribe", { endpoint: sub.endpoint }, { who: sam });
    assert.equal(subs().length, 1, "someone else can't turn it off");
    await call("/push/unsubscribe", { endpoint: sub.endpoint });
    assert.equal(subs().length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
