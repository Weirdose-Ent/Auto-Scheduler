// Network first, so the team always sees the newest copy when online.
// Falls back to the last copy this phone saw when there's no signal.
const CACHE = "auto-scheduler-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        } else if (res.status === 401 || res.status === 403) {
          // Signed out, or no longer allowed to see this group: forget this phone's copy too.
          caches.open(CACHE).then((c) => c.delete(req));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error())),
  );
});
