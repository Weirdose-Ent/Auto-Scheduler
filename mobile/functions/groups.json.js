// The group list for the start page, from KV (see g/[id]/snapshot.json.js).
export async function onRequestGet({ env, request, next }) {
  const body = env.SNAPSHOTS ? await env.SNAPSHOTS.get("groups.json") : null;
  if (body === null) return next(request);
  return new Response(body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
