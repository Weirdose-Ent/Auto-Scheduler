// What's working: the cards someone saved or closed, kept on this computer or phone only.
// Shared by the desktop app and the phone site. Saved cards keep a full copy, so they
// stay after Claude's daily update drops them from the feed (it drops anything over 21 days).

export type PickSection = "trending" | "working" | "hooks" | "howto";
export type PickEntry = {
  id: string;
  section: PickSection;
  title: string;
  summary: string;
  tryThis?: string;
  example?: string;
  steps?: string[];
  platforms?: string[];
  added: string;
  sources: { title: string; url: string }[];
};
export type SavedPick<E extends PickEntry = PickEntry> = { entry: E; savedAt: string };
export type ClosedPick = { id: string; title: string; section: PickSection; closedAt: string };

const KEEP_CLOSED_DAYS = 30;

const savedKey = (scope: string) => `research:saved:${scope}`;
const closedKey = (scope: string) => `research:closed:${scope}`;

function read<T>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
const write = (key: string, v: unknown[]) => localStorage.setItem(key, JSON.stringify(v));

export const sameDay = (iso: string, d = new Date()) => {
  const a = new Date(iso);
  return a.getFullYear() === d.getFullYear() && a.getMonth() === d.getMonth() && a.getDate() === d.getDate();
};

export type Picks<E extends PickEntry = PickEntry> = { saved: SavedPick<E>[]; closed: ClosedPick[] };

export function loadPicks<E extends PickEntry>(scope: string): Picks<E> {
  const cutoff = Date.now() - KEEP_CLOSED_DAYS * 86400000;
  const closed = read<ClosedPick>(closedKey(scope)).filter((c) => new Date(c.closedAt).getTime() > cutoff);
  return { saved: read<SavedPick<E>>(savedKey(scope)), closed };
}

export function toggleSaved<E extends PickEntry>(scope: string, picks: Picks<E>, entry: E): Picks<E> {
  const has = picks.saved.some((s) => s.entry.id === entry.id);
  const saved = has ? picks.saved.filter((s) => s.entry.id !== entry.id) : [{ entry, savedAt: new Date().toISOString() }, ...picks.saved];
  write(savedKey(scope), saved);
  return { ...picks, saved };
}

export function closePick<E extends PickEntry>(scope: string, picks: Picks<E>, entry: E): Picks<E> {
  const closed = [{ id: entry.id, title: entry.title, section: entry.section, closedAt: new Date().toISOString() }, ...picks.closed.filter((c) => c.id !== entry.id)];
  write(closedKey(scope), closed);
  return { ...picks, closed };
}

export function reopenPick<E extends PickEntry>(scope: string, picks: Picks<E>, id: string): Picks<E> {
  const closed = picks.closed.filter((c) => c.id !== id);
  write(closedKey(scope), closed);
  return { ...picks, closed };
}

/** "New" means it came in with the latest daily update, and that update was today or yesterday. */
export function newestDay(entries: PickEntry[]): string {
  const newest = entries.reduce((m, e) => (e.added > m ? e.added : m), "");
  if (!newest) return "";
  const days = (Date.now() - new Date(newest + "T12:00:00").getTime()) / 86400000;
  return days < 2 ? newest : "";
}

/** The feed resets every fortnight: hide anything added more than 14 days ago, even if
 *  the server copy hasn't been tidied yet. Saved copies are not affected. */
export const MAX_AGE_DAYS = 14;
export function fresh<E extends PickEntry>(entries: E[], now = new Date()): E[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return entries.filter((e) => {
    const [y, m, d] = e.added.split("-").map(Number);
    const t = new Date(y, (m || 1) - 1, d || 1).getTime();
    return Number.isNaN(t) || today - t <= MAX_AGE_DAYS * 86400000;
  });
}
