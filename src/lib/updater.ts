import { useSyncExternalStore } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

/**
 * Automatic updates. The app quietly asks GitHub Releases whether a newer signed
 * version exists, downloads it in the background, then offers a one-click restart.
 * Nobody has to visit GitHub or reinstall by hand.
 */
export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest"; checkedAt: number }
  | { kind: "downloading"; version: string; percent: number | null }
  | { kind: "ready"; version: string; notes?: string }
  | { kind: "error"; message: string };

let state: UpdateState = { kind: "idle" };
let current = "";
let pending: Update | null = null;
const listeners = new Set<() => void>();

function set(next: UpdateState) {
  state = next;
  listeners.forEach((l) => l());
}

getVersion()
  .then((v) => {
    current = v;
    listeners.forEach((l) => l());
  })
  .catch(() => {});

/** Looks for an update and, if there is one, downloads it ready to install on restart. */
export async function checkForUpdate({ quiet }: { quiet: boolean }) {
  if (state.kind === "checking" || state.kind === "downloading" || state.kind === "ready") return;
  if (!quiet) set({ kind: "checking" });
  try {
    const update = await check();
    if (!update) {
      set({ kind: "latest", checkedAt: Date.now() });
      return;
    }
    let total = 0;
    let got = 0;
    set({ kind: "downloading", version: update.version, percent: null });
    await update.download((e) => {
      if (e.event === "Started") total = e.data.contentLength ?? 0;
      if (e.event === "Progress") {
        got += e.data.chunkLength;
        if (total > 0) set({ kind: "downloading", version: update.version, percent: Math.min(100, Math.round((got / total) * 100)) });
      }
    });
    pending = update;
    set({ kind: "ready", version: update.version, notes: update.body });
  } catch (e) {
    // A background check failing (offline, GitHub busy) is not worth bothering anyone about.
    set(quiet ? { kind: "idle" } : { kind: "error", message: "Couldn't check for updates. Check your internet connection and try again." });
    console.warn("update check failed", e);
  }
}

/** Installs the downloaded update and reopens the app on the new version. */
export async function installAndRestart() {
  if (!pending) return;
  await pending.install();
  await relaunch();
}

let started = false;
/** Called once when the app opens: first check shortly after launch, then every 6 hours. */
export function startUpdateChecks() {
  if (started) return;
  started = true;
  setTimeout(() => checkForUpdate({ quiet: true }), 15_000);
  setInterval(() => checkForUpdate({ quiet: true }), 6 * 60 * 60 * 1000);
}

export function useUpdate() {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
  const version = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  return { state: s, version };
}
