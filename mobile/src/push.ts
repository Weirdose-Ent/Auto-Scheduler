// Turning notifications on and off for this phone. The desktop app sends them
// (src-tauri/src/push.rs); the site's worker only remembers which phones want them.

export type Topics = { todos: boolean; posts: boolean };
export type PushState =
  /** iPhones only allow notifications for a site that's on the Home Screen. */
  | "add-to-home"
  | "unsupported"
  | "blocked"
  | "off"
  | "on";

const TOPICS = "push.topics";

export function topics(): Topics {
  try {
    return { todos: true, posts: true, ...JSON.parse(localStorage.getItem(TOPICS) ?? "{}") };
  } catch {
    return { todos: true, posts: true };
  }
}

const isApplePhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const onHomeScreen = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

async function current() {
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export async function pushState(): Promise<PushState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return isApplePhone() && !onHomeScreen() ? "add-to-home" : "unsupported";
  }
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && (await current()) ? "on" : "off";
}

const bytes = (b64url: string) => {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) throw new Error("Your sign-in has expired. Reload to sign in again.");
  if (!res.ok) throw new Error("That didn't save. Try again in a minute.");
}

/** Asks permission if needed, then saves this phone and what it wants to hear about. */
export async function turnOn(t: Topics) {
  // Asked first: iPhones only allow the question straight after a tap.
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications weren't allowed on this phone.");
  const res = await fetch("push/key.json");
  if (res.status === 401) throw new Error("Your sign-in has expired. Reload to sign in again.");
  if (!res.ok) throw new Error("Notifications aren't ready yet. The desktop app that publishes this site needs its latest update first.");
  const { publicKey } = (await res.json()) as { publicKey: string };
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) }));
  const { endpoint, keys } = sub.toJSON();
  await post("push/subscribe", { endpoint, keys, ...t });
  localStorage.setItem(TOPICS, JSON.stringify(t));
}

export async function turnOff() {
  const sub = await current();
  if (!sub) return;
  await post("push/unsubscribe", { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
