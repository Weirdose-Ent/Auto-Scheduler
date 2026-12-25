// Putting Daily Dose on the phone's Home Screen. Android browsers based on Chrome
// hand the page an install question it can ask on a tap. iPhones have no such
// thing (Apple only allows it from the Share menu), so those get the steps.
import { useSyncExternalStore } from "react";

interface InstallEvent extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type Install = {
  /** "none": already on the Home Screen, or not a phone. */
  phone: "iphone" | "android" | "none";
  /** The browser is ready to add it on one tap. */
  oneTap: boolean;
};

const ADDED = "install.added";
const ASKED = "install.asked";

const ua = navigator.userAgent;
// iPads say they're Macs, but no Mac has a touch screen.
const isApple = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
const onHomeScreen = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

// Private browsing can refuse storage; then the pop-up may just show again.
const read = (key: string) => {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
};
const write = (key: string, on: boolean) => {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // nothing to do
  }
};

let waiting: InstallEvent | null = null;
let state = work();
const listeners = new Set<() => void>();

function work(): Install {
  const phone = onHomeScreen || read(ADDED) ? "none" : isApple ? "iphone" : isAndroid ? "android" : "none";
  return { phone, oneTap: phone === "android" && waiting !== null };
}
function changed() {
  state = work();
  listeners.forEach((l) => l());
}

if (isAndroid) {
  // Can arrive before anything is on screen, so it's caught here, not in a component.
  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    waiting = e as InstallEvent;
    // Only offered when it isn't installed, so it must have been removed since.
    write(ADDED, false);
    changed();
  });
  addEventListener("appinstalled", () => {
    waiting = null;
    write(ADDED, true);
    changed();
  });
}

export const useInstall = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

/** The pop-up shows by itself once per phone. After that, only from the button. */
export const alreadyAsked = () => read(ASKED);
export const markAsked = () => write(ASKED, true);

/** Shows the phone's own "Install" question. Each one can only be used once. */
export async function installNow() {
  const e = waiting;
  waiting = null;
  try {
    await e?.prompt();
  } finally {
    changed();
  }
}
