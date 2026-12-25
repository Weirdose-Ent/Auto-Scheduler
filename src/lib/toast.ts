import { setKept } from "./kept";

export type Toast = { id: number; text: string; undo?: () => void };
export const TOASTS = "app:toasts";

let next = 1;
let toasts: Toast[] = [];
const show = (list: Toast[]) => setKept(TOASTS, (toasts = list));

export const dismiss = (id: number) => show(toasts.filter((t) => t.id !== id));

/** A short message at the bottom of the window that goes away by itself. */
export function toast(text: string, { undo, ms = 5000 }: { undo?: () => void; ms?: number } = {}) {
  const id = next++;
  show([...toasts, { id, text, undo }]);
  // Slightly early, so Undo is never on screen after it has stopped working.
  window.setTimeout(() => dismiss(id), ms - 200);
}
