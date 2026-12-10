import { isRegistered, register, unregister } from "@tauri-apps/plugin-global-shortcut";
import { api } from "../api";

/** Opens the app from anywhere. Cmd+Shift+Space on a Mac, Ctrl+Shift+Space on Windows. */
export const SHORTCUT = "CommandOrControl+Shift+Space";
export const SHORTCUT_LABEL = navigator.userAgent.includes("Mac") ? "⌘ ⇧ Space" : "Ctrl + Shift + Space";
const KEY = "shortcutEnabled";

export const shortcutWanted = () => localStorage.getItem(KEY) !== "false";

export async function applyShortcut(enabled: boolean) {
  localStorage.setItem(KEY, String(enabled));
  try {
    const on = await isRegistered(SHORTCUT);
    if (enabled && !on) {
      await register(SHORTCUT, (e) => {
        if (e.state === "Pressed") api.showWindow();
      });
    } else if (!enabled && on) {
      await unregister(SHORTCUT);
    }
    return null;
  } catch (e) {
    // Another app may already own the shortcut.
    return String(e);
  }
}
