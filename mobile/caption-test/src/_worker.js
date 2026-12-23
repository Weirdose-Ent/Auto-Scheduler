// Test page worker: serves the page, and turns a clip's sound into timed words.
// The sign-in check is the same code as mobile/public/_worker.js.

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const WHISPER = "@cf/openai/whisper-large-v3-turbo";
const NOVA = "@cf/deepgram/nova-3";
const FEW = 0.8; // words a second; fewer than this in talking means some were missed
const MAX_AUDIO = 12 * 1024 * 1024;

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

// ---- Sound to words -------------------------------------------------------

function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Whisper's answer as a flat list of { text, start, end } in seconds. */
function flatWords(result) {
  return (result.segments || [])
    .flatMap((s) => s.words || [])
    .map((w) => ({ text: String(w.word || "").trim(), start: Number(w.start), end: Number(w.end) }))
    .filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
}

/** The same list from nova-3's answer. */
function novaWords(result) {
  const list = result?.results?.channels?.[0]?.alternatives?.[0]?.words || [];
  return list
    .map((w) => ({ text: String(w.punctuated_word || w.word || "").trim(), start: Number(w.start), end: Number(w.end) }))
    .filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
}

async function transcribe(request, env) {
  if (request.method !== "POST") return json({ message: "Method not allowed" }, 405);
  // Only this page may ask: other sites can't send this type without a preflight, which isn't answered.
  if (!(request.headers.get("Content-Type") || "").startsWith("audio/")) return json({ message: "Send audio." }, 415);
  if (!(await signedInEmail(request))) return json({ message: "Your sign-in has expired. Reload the page to sign in again." }, 401);
  if (!env.AI) return json({ message: "Speech-to-text isn't set up on this page yet." }, 503);
  if (Number(request.headers.get("Content-Length") || 0) > MAX_AUDIO) return json({ message: "That clip is too long for this test." }, 413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return json({ message: "No sound arrived." }, 400);
  if (bytes.length > MAX_AUDIO) return json({ message: "That clip is too long for this test." }, 413);
  const tried = {};
  let words = [], problem = null;
  try {
    // By default the model drops whole stretches it thinks aren't talking, which
    // music and crowds set off. These settings make it write down what it heard.
    words = flatWords(await env.AI.run(WHISPER, { audio: toBase64(bytes), language: "en", condition_on_previous_text: false, vad_filter: false, no_speech_threshold: 1 }));
    tried.whisper = words.length;
  } catch (e) {
    problem = e;
  }
  const seconds = Number(request.headers.get("X-Seconds")) || 0;
  if (problem || words.length < seconds * FEW) {
    try {
      const body = new Blob([bytes]).stream();
      const other = novaWords(await env.AI.run(NOVA, { audio: { body, contentType: request.headers.get("Content-Type") }, language: "en", punctuate: true, filler_words: true }));
      tried.nova = other.length;
      if (other.length > words.length) words = other;
      problem = null;
    } catch (e) {
      tried.nova = "failed";
    }
  }
  if (problem) return json({ message: `Speech-to-text failed: ${String(problem?.message || problem).slice(0, 200)}` }, 502);
  return json({ words, tried });
}

export default {
  _test: { signedInEmail, flatWords, novaWords, toBase64 },
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/transcribe") return transcribe(request, env);
    return env.ASSETS.fetch(request);
  },
};
