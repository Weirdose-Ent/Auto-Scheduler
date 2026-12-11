// Serves a group's read-only snapshot from the SNAPSHOTS KV namespace, which the
// desktop app updates after every sync. Falls back to a static file (manual
// export) when KV has nothing or isn't bound. Cloudflare Access sits in front.
export async function onRequestGet({ params, env, request, next }) {
  const id = String(params.id || "").replace(/[^A-Za-z0-9-]/g, "");
  if (!id) return new Response("Not found", { status: 404 });
  const body = env.SNAPSHOTS ? await env.SNAPSHOTS.get(`g/${id}/snapshot.json`) : null;
  if (body === null) return next(request);
  return new Response(body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
