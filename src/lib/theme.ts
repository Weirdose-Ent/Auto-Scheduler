import { getCurrentWindow } from "@tauri-apps/api/window";

export type ThemeChoice = "light" | "dark" | "system";
const KEY = "theme";

export function themeChoice(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === "dark" || v === "system" ? v : "light";
}

/** Sets the colours (and the window's title bar) straight away, before the first paint. */
export function applyTheme(choice: ThemeChoice = themeChoice()) {
  localStorage.setItem(KEY, choice);
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  getCurrentWindow()
    .setTheme(choice === "system" ? null : choice)
    .catch(() => {});
}
