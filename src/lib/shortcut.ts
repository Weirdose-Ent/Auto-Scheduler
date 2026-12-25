import { api } from "../api";

/** Opens the app from anywhere (registered in background.rs, so it works with no window open). */
export const SHORTCUT_LABEL = navigator.userAgent.includes("Mac") ? "⌘ ⇧ Space" : "Ctrl + Shift + Space";
const KEY = "shortcutEnabled";

export const shortcutWanted = () => localStorage.getItem(KEY) !== "false";

export async function applyShortcut(enabled: boolean) {
  localStorage.setItem(KEY, String(enabled));
  try {
    await api.setShortcut(enabled);
    return null;
  } catch (e) {
    // Another app may already own the shortcut.
    return String(e);
  }
}
