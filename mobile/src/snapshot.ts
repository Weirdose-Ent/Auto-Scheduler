// The copy the desktop app publishes for the phone site.
// One file per Group, at /g/<groupId>/snapshot.json. A snapshot never holds
// data from more than one Group (requirement 10).
// Keep in step with src-tauri/src/snapshot.rs.

export type PostState = "QUEUE" | "PUBLISHED" | "ERROR" | "DRAFT";

export type SnapshotAccount = { id: string; name: string; platform: string; picture?: string | null };

export type SnapshotPost = {
  id: string;
  accountId: string;
  publishDate: string;
  state: PostState;
  caption: string;
  url?: string | null;
  error?: string | null;
};

export type TodoStep = { title: string; done: boolean; action?: string | null };

export type Todo = {
  id: string;
  title: string;
  done: boolean;
  due?: string | null;
  assignee?: string | null;
  steps?: TodoStep[];
  /** Timeline item this To-Do belongs to, if any. */
  timelineId?: string | null;
  notes?: string | null;
  project?: string | null;
};

/** `archived`: finished, so it's only offered while something in it is still open. */
export type Project = { id: string; name: string; archived?: boolean };

export type TimelineItem = {
  id: string;
  title: string;
  kind: "event" | "campaign" | "date";
  start: string;
  end?: string | null;
  notes?: string | null;
  project?: string | null;
};

/** One Overview card, as the desktop app's Analytics → Overview shows it (last 30 days). */
export type OverviewItem = {
  /** Followers, New followers, Views, Likes, Comments or Shares. */
  category: string;
  total: number;
  /** platform id -> total */
  byPlatform: Record<string, number>;
};

export type ShortStats = {
  postId?: string | null;
  accountId: string;
  title: string;
  publishedAt: string;
  views?: number | null;
  likes?: number | null;
  /** 0 to 100, ranked against this account's own past shorts. null = not enough data yet. */
  hookScore?: number | null;
  url?: string | null;
};

export type Snapshot = {
  version: 1;
  group: { id: string; name: string };
  /** When the desktop app wrote this copy. */
  generatedAt: string;
  /** false when Postiz was off and the schedule came from the app's saved copy. */
  scheduleFresh: boolean;
  accounts: SnapshotAccount[];
  posts: SnapshotPost[];
  todos: Todo[];
  timeline: TimelineItem[];
  /** Missing from copies made by app versions up to 0.8.0. */
  projects?: Project[];
  analytics: { refreshedAt?: string | null; overview?: OverviewItem[]; shorts: ShortStats[] };
};

export type GroupLink = { id: string; name: string };

const PLATFORM_LABEL: Record<string, string> = {
  instagram: "Instagram",
  "instagram-standalone": "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
};
export const platformName = (id?: string) => (id ? PLATFORM_LABEL[id] ?? id : "Unknown");
export const platformKey = (id?: string) => (id === "instagram-standalone" ? "instagram" : id ?? "");

const safeId = (id: string) => id.replace(/[^A-Za-z0-9-]/g, "");

export async function loadSnapshot(groupId: string): Promise<Snapshot> {
  if (groupId === "demo") return (await import("./demo")).demoSnapshot();
  const url = `g/${safeId(groupId)}/snapshot.json`;
  const res = await fetch(url, { cache: "no-cache" });
  if (res.status === 401) throw new Error("Your sign-in has expired. Reload to sign in again.");
  if (res.status === 403) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? "This group isn't shared with the email you signed in with.");
  }
  if (!res.ok) throw new Error(res.status === 404 ? "Nothing has been published for this group yet." : `Couldn't load (${res.status}).`);
  let snap: Snapshot;
  try {
    snap = (await res.json()) as Snapshot;
  } catch {
    // Pages answers unknown paths with the site itself, and an expired
    // Cloudflare Access login answers with its sign-in page.
    throw new Error("Nothing has been published for this group yet, or your sign-in has expired. Reload to sign in again.");
  }
  if (snap.group.id !== groupId) throw new Error("This copy belongs to a different group.");
  return snap;
}

export async function loadGroups(): Promise<GroupLink[]> {
  try {
    const res = await fetch("groups.json", { cache: "no-cache" });
    return res.ok ? ((await res.json()) as GroupLink[]) : [];
  } catch {
    return [];
  }
}
