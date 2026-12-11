// Pages "advanced mode" worker: serves the read-only snapshots from the
// SNAPSHOTS KV namespace, which the desktop app updates after every sync, and
// everything else from the built site. Falls back to static files (a manual
// export) when KV has nothing or isn't bound. Cloudflare Access sits in front.
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let key = null;
    if (url.pathname === "/groups.json") key = "groups.json";
    const m = url.pathname.match(/^\/g\/([A-Za-z0-9-]+)\/snapshot\.json$/);
    if (m) key = `g/${m[1]}/snapshot.json`;
    if (key && request.method === "GET" && env.SNAPSHOTS) {
      const body = await env.SNAPSHOTS.get(key);
      if (body !== null) return new Response(body, { headers: JSON_HEADERS });
    }
    return env.ASSETS.fetch(request);
  },
};
