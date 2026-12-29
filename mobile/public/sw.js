// Network first, so the team always sees the newest copy when online.
// Falls back to the last copy this phone saw when there's no signal.
const CACHE = "auto-scheduler-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/push/")) return;
  // The editable lists are only any use fresh; without them the page shows the last snapshot and says so.
  if (url.pathname.endsWith("/live.json")) return;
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

// Notifications sent by the desktop app (src-tauri/src/push.rs).
self.addEventListener("push", (e) => {
  let m = {};
  try {
    m = e.data.json();
  } catch {
    // Phones insist on showing something for every push.
  }
  e.waitUntil(
    self.registration.showNotification(m.title || "Daily Dose", {
      body: m.body || "There's something new. Open Daily Dose to see it.",
      icon: "icon-192.png",
      data: { url: typeof m.url === "string" && m.url.startsWith("#/") ? m.url : "#/" },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "#/", self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (open) => {
      const page = open[0];
      if (!page) return self.clients.openWindow(url);
      await page.focus();
      page.postMessage({ open: new URL(url).hash });
    }),
  );
});
