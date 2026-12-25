// The one front door for Daily Dose customers: sign up, join, and a guarded way
// through to Postiz (posts) and Radicale (To-Dos and Timeline).
//
// Each person has their own token. The token decides the group, and the group
// decides which Postiz key and which calendar folder are used. Nothing the
// caller sends can change that. See ../README.md.
import http from "node:http";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Store } from "./store.mjs";
import { Postiz } from "./postiz.mjs";

const PLATFORMS = ["instagram", "facebook", "youtube", "tiktok"];
const ID = "[A-Za-z0-9_-]+";
/** The Postiz calls the app makes. Everything else is refused. */
const POSTIZ_CALLS = [
  ["GET", /^\/integrations$/],
  ["GET", /^\/is-connected$/],
  ["GET", /^\/posts$/],
  ["POST", /^\/posts$/],
  ["DELETE", new RegExp(`^/posts/${ID}$`)],
  ["POST", /^\/upload$/],
  ["GET", new RegExp(`^/analytics/${ID}$`)],
  ["GET", new RegExp(`^/analytics/post/${ID}$`)],
];
const DAV_METHODS = new Set(["OPTIONS", "GET", "HEAD", "PUT", "DELETE", "PROPFIND", "PROPPATCH", "REPORT", "MKCALENDAR", "MKCOL"]);

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function isPostizCall(method, path) {
  return POSTIZ_CALLS.some(([m, re]) => m === method && re.test(path));
}

/** The calendar path if it is plainly inside this group's folder, else null. */
export function davPath(rawPath, groupId) {
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  // Checked after decoding once; a "%" that is left could decode again further on.
  if (/[\\%\0-\x1f]|\/\/|\/\.{1,2}(\/|$)/.test(path)) return null;
  const root = `/cal/${groupId}`;
  return path === root || path.startsWith(`${root}/`) ? path : null;
}

const text = (v, label, max = 60) => {
  // eslint-disable-next-line no-control-regex
  const s = typeof v === "string" ? v.replace(/[\x00-\x1f\x7f]/g, " ").trim() : "";
  if (!s) throw new Refused(400, `Fill in ${label}.`);
  if (s.length > max) throw new Refused(400, `Keep ${label} under ${max} characters.`);
  return s;
};

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16_384) throw new Refused(413, "That's too much to send.");
  }
  try {
    const v = JSON.parse(body || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {}
  throw new Refused(400, "That request couldn't be read.");
}

/** At most `max` tries per address in `windowMs`, for the two calls that need no token. */
function limiter(max, windowMs) {
  const seen = new Map();
  return (key) => {
    const now = Date.now();
    if (seen.size > 10_000) for (const [k, v] of seen) if (v.until < now) seen.delete(k);
    let e = seen.get(key);
    if (!e || e.until < now) seen.set(key, (e = { n: 0, until: now + windowMs }));
    return ++e.n <= max;
  };
}

export function createGateway({ store, postiz, radicaleUrl, publicUrl, trustProxy = false, tries = 20, log = console.error }) {
  const allow = limiter(tries, 10 * 60_000);
  const base = publicUrl.replace(/\/+$/, "");
  const send = (res, status, value) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(value));
  };
  // Caddy puts the real caller last; anything before it was sent by the caller.
  const callerIp = (req) => (trustProxy && String(req.headers["x-forwarded-for"] ?? "").split(",").pop().trim()) || req.socket.remoteAddress;

  /** What the app needs to set the group up on a computer. */
  const setup = (group, person) => ({
    server: base,
    token: person.token,
    group: { id: group.id, name: group.name },
    person: { id: person.id, name: person.name, role: person.role },
    calendar: { url: `${base}/cal/${group.id}`, prefix: group.slug, user: person.id },
  });

  function signedIn(token) {
    const who = store.whoIs(token);
    if (!who) throw new Refused(401, "You're signed out of this group. Ask its owner for a new invite.");
    if (who.group.status !== "active") throw new Refused(403, "This group is paused. Contact Daily Dose support.");
    return who;
  }
  const bearer = (req) => signedIn(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
  const owner = (who) => {
    if (who.person.role !== "owner") throw new Refused(403, "Only the group's owner can do that.");
    return who;
  };

  /** Streams a request on with only the headers named, so nothing extra gets through. */
  function forward(req, res, target, headers, method = req.method) {
    return new Promise((done) => {
      const fail = (e) => {
        log("forward failed:", target.pathname, e.code ?? e.message);
        if (!res.headersSent) send(res, 502, { error: "Daily Dose is having trouble right now. Try again in a few minutes." });
        else res.destroy();
        done();
      };
      for (const h of ["content-type", "content-length", "transfer-encoding", "accept", "depth", "if-match", "if-none-match"]) {
        if (req.headers[h] !== undefined) headers[h] = req.headers[h];
      }
      const up = http.request(target, { method, headers, timeout: 45 * 60_000 }, (r) => {
        const out = {};
        for (const h of ["content-type", "content-length", "etag", "last-modified", "dav", "allow", "retry-after", "x-ratelimit-reset"]) {
          if (r.headers[h] !== undefined) out[h] = r.headers[h];
        }
        res.writeHead(r.statusCode, out);
        r.pipe(res);
        r.on("end", done);
        r.on("error", fail);
      });
      up.on("timeout", () => up.destroy(new Error("timeout")));
      up.on("error", fail);
      res.on("close", () => !res.writableFinished && up.destroy());
      req.pipe(up);
    });
  }

  async function hostGroup(body) {
    const name = text(body.groupName, "the group's name");
    const personName = text(body.name, "your name");
    const email = text(body.email, "your email", 200);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Refused(400, "That email address doesn't look right.");
    if (!store.takeCode("beta", body.code)) throw new Refused(403, "That host code isn't valid, or it has been used already.");
    try {
      const id = randomUUID();
      const org = await postiz.createOrganisation(id, name);
      const group = store.createGroup({ id, name, ...org });
      return setup(group, store.addPerson(id, { name: personName, email, role: "owner" }));
    } catch (e) {
      store.releaseCode(body.code);
      log("sign-up failed:", e.message);
      throw new Refused(502, "The group couldn't be created. Your code still works, so try again in a few minutes.");
    }
  }

  function joinGroup(body) {
    const name = text(body.name, "your name");
    const code = store.takeCode("invite", body.code);
    if (!code) throw new Refused(403, "That invite isn't valid, or it has been used already. Ask for a new one.");
    const group = store.group(code.group_id);
    if (group.status !== "active") {
      store.releaseCode(body.code);
      throw new Refused(403, "This group is paused. Contact Daily Dose support.");
    }
    return setup(group, store.addPerson(group.id, { name, role: "member" }));
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://gateway");
    const rawPath = req.url.split("?")[0];
    const route = `${req.method} ${rawPath}`;

    if (route === "GET /health") return send(res, 200, { ok: true });
    if (route === "GET /connected") {
      const failed = url.searchParams.has("error");
      res.writeHead(failed ? 400 : 200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
      return res.end(page(failed));
    }

    if (route === "POST /v1/groups" || route === "POST /v1/join") {
      if (!allow(callerIp(req))) throw new Refused(429, "Too many tries. Wait ten minutes and try again.");
      const body = await readJson(req);
      return send(res, 201, route.endsWith("groups") ? await hostGroup(body) : joinGroup(body));
    }

    if (rawPath.startsWith("/api/public/v1/")) {
      const { group } = bearer(req);
      const path = rawPath.slice("/api/public/v1".length);
      if (!isPostizCall(req.method, path)) throw new Refused(404, "Not found.");
      const target = new URL(`${postiz.url}/public/v1${path}${url.search}`);
      return forward(req, res, target, { authorization: store.unseal(group.api_key) });
    }

    if (rawPath.startsWith("/cal/")) return calendar(req, res, rawPath);

    if (rawPath.startsWith("/v1/")) {
      const who = bearer(req);
      const { group, person } = who;
      if (route === "GET /v1/me") return send(res, 200, { group: { id: group.id, name: group.name }, person: { id: person.id, name: person.name, role: person.role } });
      if (route === "GET /v1/people") return send(res, 200, store.people(group.id));
      if (route === "POST /v1/invites") {
        owner(who);
        return send(res, 201, store.createCode("invite", { groupId: group.id }));
      }
      if (route === "POST /v1/connect") {
        owner(who);
        const { platform } = await readJson(req);
        if (!PLATFORMS.includes(platform)) throw new Refused(400, "That platform isn't supported.");
        return send(res, 200, { url: await postiz.connectLink(store.unseal(group.api_key), platform, `${base}/connected`) });
      }
      const removing = req.method === "DELETE" && /^\/v1\/people\/([0-9a-f-]{36})$/.exec(rawPath);
      if (removing) {
        owner(who);
        if (!store.removePerson(group.id, removing[1])) throw new Refused(404, "That person isn't in this group, or is its owner.");
        return send(res, 200, { ok: true });
      }
    }
    throw new Refused(404, "Not found.");
  }

  function calendar(req, res, rawPath) {
    const [, basic] = /^Basic (.+)$/i.exec(req.headers.authorization ?? "") ?? [];
    const login = basic ? Buffer.from(basic, "base64").toString("utf8") : "";
    const at = login.indexOf(":");
    let who;
    try {
      who = signedIn(login.slice(at + 1));
      if (login.slice(0, at) !== who.person.id) throw new Refused(401, "Wrong calendar login.");
    } catch (e) {
      if (e.status === 401) res.setHeader("www-authenticate", 'Basic realm="Daily Dose"');
      throw e;
    }
    const path = davPath(rawPath, who.group.id);
    if (!path) throw new Refused(403, "That calendar belongs to another group.");
    if (!DAV_METHODS.has(req.method)) throw new Refused(405, "Not allowed.");
    // One item at a time: nobody can delete a whole list or the group's folder.
    if (req.method === "DELETE" && !/^\/cal\/[^/]+\/[^/]+\/[^/]+$/.test(path)) throw new Refused(403, "Whole lists can't be deleted.");
    const inside = path.slice("/cal".length).split("/").map(encodeURIComponent).join("/");
    // Radicale trusts this name and lets it into its own folder only: a second lock behind davPath.
    return forward(req, res, new URL(radicaleUrl + inside), { "x-remote-user": who.group.id, "x-script-name": "/cal" });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!(e instanceof Refused)) log("error:", req.method, req.url.split("?")[0], e.message);
      if (res.headersSent) return res.destroy();
      // Don't keep reading a big upload that was refused.
      if (!req.complete) res.setHeader("connection", "close");
      send(res, e instanceof Refused ? e.status : 500, { error: e instanceof Refused ? e.message : "Something went wrong. Try again in a few minutes." });
    });
  });
}

const page = (failed) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Daily Dose</title><style>body{font:17px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center;padding:1rem;color-scheme:light dark}</style>
<h1>${failed ? "That account wasn't connected" : "Account connected"}</h1><p>${failed ? "Go back to Daily Dose and try again." : "You can close this page and go back to Daily Dose."}</p></html>`;

export function fromEnv(env = process.env) {
  const need = (k) => env[k] || (() => { throw new Error(`${k} is not set`); })();
  const store = new Store(env.GATEWAY_DB || "/data/gateway.sqlite", Buffer.from(need("GATEWAY_KEY"), "base64"));
  const postiz = new Postiz({ url: need("POSTIZ_URL"), jwtSecret: need("POSTIZ_JWT_SECRET") });
  return { store, postiz, radicaleUrl: need("RADICALE_URL").replace(/\/+$/, ""), publicUrl: need("PUBLIC_URL"), trustProxy: env.TRUST_PROXY === "1" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8080);
  createGateway(fromEnv()).listen(port, () => console.log(`Daily Dose gateway on port ${port}`));
}
