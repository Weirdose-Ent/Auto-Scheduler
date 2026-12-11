// Research Technologies, one shared copy for every group at /research.json.
// The desktop app publishes it with the snapshots. Same shape as the desktop's
// ResearchFeed (src/api.ts); format in research/README.md.

export type ResearchSection = "trending" | "working" | "hooks" | "howto";
export type ResearchEntry = {
  id: string;
  section: ResearchSection;
  title: string;
  summary: string;
  tryThis?: string;
  example?: string;
  steps?: string[];
  platforms?: string[];
  added: string;
  sources: { title: string; url: string }[];
};
export type ResearchFeed = { version: 1; updated: string; headline?: string; entries: ResearchEntry[] };

export async function loadResearch(demo: boolean): Promise<ResearchFeed | null> {
  if (demo) return (await import("../../research/feed.json")).default as ResearchFeed;
  const res = await fetch("research.json", { cache: "no-cache" });
  if (!res.ok) return null;
  try {
    const feed = (await res.json()) as ResearchFeed;
    return feed.version === 1 && Array.isArray(feed.entries) ? feed : null;
  } catch {
    return null; // the site itself or a sign-in page, so nothing published yet
  }
}
