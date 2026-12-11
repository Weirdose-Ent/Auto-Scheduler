/* Small interface sounds. Files: Kenney "Interface Sounds" (CC0, public domain), see
   src/assets/sounds/LICENSE-Kenney-CC0.txt. Settings > This computer turns them off. */
import click from "../assets/sounds/click.wav";
import select from "../assets/sounds/select.wav";
import tick from "../assets/sounds/tick.wav";
import toggle from "../assets/sounds/toggle.wav";
import confirm from "../assets/sounds/confirm.wav";
import drop from "../assets/sounds/drop.wav";
import error from "../assets/sounds/error.wav";

const FILES = { click, select, tick, toggle, confirm, drop, error } as const;
const VOLUME: Record<Sound, number> = { click: 0.25, select: 0.3, tick: 0.4, toggle: 0.35, confirm: 0.45, drop: 0.4, error: 0.35 };
export type Sound = keyof typeof FILES;

const KEY = "sounds";
export const soundsOn = () => localStorage.getItem(KEY) !== "off";
export const setSoundsOn = (on: boolean) => localStorage.setItem(KEY, on ? "on" : "off");

const cache = new Map<Sound, HTMLAudioElement>();

export function play(name: Sound) {
  if (!soundsOn()) return;
  let a = cache.get(name);
  if (!a) {
    a = new Audio(FILES[name]);
    a.volume = VOLUME[name];
    cache.set(name, a);
  }
  // A fresh copy lets quick repeats overlap instead of cutting each other off.
  const n = a.cloneNode() as HTMLAudioElement;
  n.volume = VOLUME[name];
  n.play().catch(() => {});
}

/** One listener for the whole app: buttons click, tick-boxes tick, switches toggle.
    Anything marked data-sound="none" (or that plays its own sound) stays quiet. */
export function installSounds() {
  const onClick = (e: MouseEvent) => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("button, [role=menuitem], select");
    if (!el || el.closest("[data-sound=none]") || (el as HTMLButtonElement).disabled) return;
    const own = el.closest<HTMLElement>("[data-sound]")?.dataset.sound as Sound | undefined;
    if (own && own in FILES) return play(own);
    play(el.classList.contains("nav") ? "select" : "click");
  };
  const onChange = (e: Event) => {
    const el = e.target as HTMLInputElement;
    if (el?.type !== "checkbox" || el.closest("[data-sound=none]")) return;
    play(el.checked ? "tick" : "toggle");
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("change", onChange, true);
}
