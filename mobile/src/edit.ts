// Changes made on the phone. They go to this site's worker (mobile/public/_worker.js),
// which saves them in the group's shared lists and in Postiz. The demo group keeps
// its changes in the page until it's reloaded.
import { Snapshot, SnapshotPost, TimelineItem, Todo } from "./snapshot";

export type Person = { id: string; name: string; color: string };
export type Project = { id: string; name: string };

/** The newest copy, straight from the shared lists. */
export type Live = {
  todos: Todo[];
  timeline: TimelineItem[];
  people: Person[];
  projects: Project[];
  /** The signed-in person's name, when their email is in the group's Team. */
  me: string | null;
  posts: SnapshotPost[] | null;
  canPost: boolean;
  /** The computer the lists and Postiz run on is off, so changes wait for it. */
  offline?: boolean;
  /** How many changes are waiting. */
  waiting?: number;
  /** This person's changes that couldn't go through once it was back. */
  problems?: { n: number; label: string; problem: string }[];
};

export type TodoChanges = Partial<Omit<Todo, "id">> & { tickStep?: { index: number; title: string; done: boolean } };
export type TimelineChanges = Partial<Omit<TimelineItem, "id">>;
export type PostChange = { op: "change"; date?: string; caption?: string; schedule?: boolean } | { op: "hold" | "resume" | "delete" };

export type Editor = {
  people: Person[];
  projects: Project[];
  me: string | null;
  canPost: boolean;
  saveTodo: (id: string | null, changes: TodoChanges) => Promise<void>;
  saveItem: (id: string | null, changes: TimelineChanges) => Promise<void>;
  remove: (kind: "todo" | "timeline", id: string) => Promise<void>;
  /** Resolves to something worth telling the person, if there is anything. */
  changePost: (id: string, change: PostChange) => Promise<string | undefined>;
};

const site = (groupId: string) => `g/${encodeURIComponent(groupId)}`;

/** null: this group can only be looked at. Throws when the lists can't be reached right now. */
export async function loadLive(groupId: string, snap: Snapshot | null): Promise<Live | null> {
  if (groupId === "demo") {
    const s = snap ?? (await import("./demo")).demoSnapshot();
    const people = [["leon", "Leon", "blue"], ["jem", "Jem", "pink"], ["james", "James", "red"]].map(([id, name, color]) => ({ id, name, color }));
    return { todos: s.todos, timeline: s.timeline, posts: s.posts, people, projects: [{ id: "winter", name: "Winter launch" }], me: "Leon", canPost: true };
  }
  const res = await fetch(`${site(groupId)}/live.json`, { cache: "no-store" });
  if (res.status === 404) return null;
  const body = await res.json().catch(() => null);
  // An older site without this address answers with the page itself.
  if (res.ok && !Array.isArray(body?.todos)) return null;
  if (!res.ok) throw new Error(body?.message ?? "Changes can't be saved just now.");
  return body as Live;
}

export async function send<T>(groupId: string, to: "edit" | "post", body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${site(groupId)}/${to}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error" });
  } catch {
    throw new Error("That didn't save. Check your signal and try again.");
  }
  const answer = await res.json().catch(() => null);
  if (!res.ok || !answer) throw new Error(answer?.message ?? "That didn't save. Reload and try again.");
  return answer as T;
}

/** crypto.randomUUID needs a newer iPhone than some of us have. */
export function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A To-Do as it will look once `changes` are saved, so the screen doesn't wait. */
export function withChanges(t: Todo, { tickStep, ...changes }: TodoChanges): Todo {
  const next = { ...t, ...changes };
  if (tickStep) next.steps = (t.steps ?? []).map((s, i) => (i === tickStep.index ? { ...s, done: tickStep.done } : s));
  return next;
}

export const nameOf = (people: Person[], who?: string | null) => people.find((p) => p.id === who)?.name ?? who;

/** Only the fields that differ, so a change made elsewhere to the others is kept. */
export function changed<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(Object.entries(after).filter(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(before[k as keyof T] ?? null))) as Partial<T>;
}

/** Postiz hands captions back as HTML; the box shows plain text. */
export function captionText(html: string) {
  if (!/<\w+[^>]*>/.test(html)) return html;
  const lines = html.replace(/<\/p>\s*(?=<p)/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
  return (new DOMParser().parseFromString(lines, "text/html").body.textContent ?? "").trim();
}

/** "2026-12-24T18:30" in this phone's time, for a date and time box. */
export function localInput(iso: string) {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
