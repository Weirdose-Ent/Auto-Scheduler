// Pages "advanced mode" worker: serves the read-only snapshots from the
// SNAPSHOTS KV namespace, which the desktop app updates after every sync, and
// everything else from the built site. Falls back to static files (a manual
// export) when KV has nothing or isn't bound.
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

export default {
  // For the tests (mobile/worker.test.mjs); Cloudflare only calls fetch.
  _test: { signedInEmail, mayView },

  async fetch(request, env) {
    const url = new URL(request.url);

    // "Add to my calendar" feeds: /feed/<secret>.ics, read-only, published by the desktop app.
    // Calendar apps can't sign in to Cloudflare Access, so this path is the only one Access lets through.
    if (url.pathname.startsWith("/feed/")) {
      const feed = url.pathname.match(/^\/feed\/([a-z0-9]{24,64})\.ics$/);
      const body = feed && request.method === "GET" && env.SNAPSHOTS ? await env.SNAPSHOTS.get(`feed/${feed[1]}.ics`) : null;
      return body === null ? new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } }) : new Response(body, { headers: ICS_HEADERS });
    }

    // The list of who-sees-what is for this worker only.
    if (url.pathname === "/access.json") return new Response("Not found", { status: 404 });

    const snap = url.pathname.match(/^\/g\/([^/]+)\/snapshot\.json$/);
    const isData = url.pathname === "/groups.json" || url.pathname === "/research.json" || snap || url.pathname.startsWith("/g/");
    if (!isData) return env.ASSETS.fetch(request);

    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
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

    const id = snap && /^[A-Za-z0-9-]+$/.test(snap[1]) ? snap[1] : null;
    if (!id) return new Response("Not found", { status: 404 });
    if (!mayView(email, id, access, groups)) return json(NOT_YOURS, 403);
    const body = env.SNAPSHOTS ? await env.SNAPSHOTS.get(`g/${id}/snapshot.json`) : null;
    return body !== null ? json(body) : env.ASSETS.fetch(request);
  },
};
