// Pages "advanced mode" worker: serves the read-only snapshots from the
// SNAPSHOTS KV namespace, which the desktop app updates after every sync, and
// everything else from the built site. Falls back to static files (a manual
// export) when KV has nothing or isn't bound. Cloudflare Access sits in front.
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

const ICS_HEADERS = { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "max-age=300", "X-Robots-Tag": "noindex" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // "Add to my calendar" feeds: /feed/<secret>.ics, read-only, published by the desktop app.
    // Calendar apps can't sign in to Cloudflare Access, so this path is the only one Access lets through.
    if (url.pathname.startsWith("/feed/")) {
      const feed = url.pathname.match(/^\/feed\/([a-z0-9]{24,64})\.ics$/);
      const body = feed && request.method === "GET" && env.SNAPSHOTS ? await env.SNAPSHOTS.get(`feed/${feed[1]}.ics`) : null;
      return body === null ? new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } }) : new Response(body, { headers: ICS_HEADERS });
    }
    let key = null;
    if (url.pathname === "/groups.json") key = "groups.json";
    if (url.pathname === "/research.json") key = "research.json";
    const m = url.pathname.match(/^\/g\/([A-Za-z0-9-]+)\/snapshot\.json$/);
    if (m) key = `g/${m[1]}/snapshot.json`;
    if (key && request.method === "GET" && env.SNAPSHOTS) {
      const body = await env.SNAPSHOTS.get(key);
      if (body !== null) return new Response(body, { headers: JSON_HEADERS });
    }
    return env.ASSETS.fetch(request);
  },
};
