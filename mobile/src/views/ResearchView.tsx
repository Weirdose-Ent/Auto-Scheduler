import { useEffect, useState } from "react";
import { loadResearch, ResearchEntry, ResearchFeed, ResearchSection } from "../research";
import { ago } from "../format";

const SECTIONS: { id: ResearchSection | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "trending", label: "Trending" },
  { id: "working", label: "What's working" },
  { id: "hooks", label: "Hooks" },
  { id: "howto", label: "How-to" },
];
const KICKER: Record<ResearchSection, string> = { trending: "Trending now", working: "What's working", hooks: "Hook", howto: "How-to" };
const PLATFORM: Record<string, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", facebook: "Facebook" };

export default function ResearchView({ demo, nonce }: { demo: boolean; nonce: number }) {
  const [feed, setFeed] = useState<ResearchFeed | null | undefined>(undefined);
  const [section, setSection] = useState<ResearchSection | "all">("all");

  useEffect(() => {
    loadResearch(demo).then((f) => setFeed((old) => f ?? old ?? null)).catch(() => setFeed((old) => old ?? null));
  }, [demo, nonce]);

  if (feed === undefined) return <p className="muted">Loading…</p>;
  if (feed === null)
    return (
      <section>
        <h1>Research</h1>
        <div className="empty">The research shows up here once the desktop app has published it.</div>
      </section>
    );

  const newest = feed.entries.reduce((m, e) => (e.added > m ? e.added : m), "");
  const shown = feed.entries.filter((e) => section === "all" || e.section === section);
  return (
    <section>
      <h1>Research</h1>
      <p className="muted">Picked by Claude · updated {ago(feed.updated)}</p>
      <div className="filters">
        {SECTIONS.map((s) => (
          <button key={s.id} className={s.id === section ? "pill on" : "pill"} onClick={() => setSection(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {feed.headline && section === "all" && <div className="card r-headline">{feed.headline}</div>}
      {shown.map((e) => (
        <Card key={e.id} entry={e} isNew={e.added === newest} />
      ))}
      {shown.length === 0 && <div className="empty">Nothing in this section today.</div>}
    </section>
  );
}

function Card({ entry: e, isNew }: { entry: ResearchEntry; isNew: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <article className={`card r-card r-${e.section}`}>
      <div className="r-meta">
        <span className="r-kicker">{KICKER[e.section] ?? e.section}</span>
        {isNew && <span className="r-new">New</span>}
        <span className="r-platforms">{(e.platforms ?? []).map((p) => PLATFORM[p] ?? p).join(" · ")}</span>
      </div>
      <h2 className="r-title">{e.title}</h2>
      <p className="r-text">{e.summary}</p>
      {e.example && <blockquote className="r-example">{e.example}</blockquote>}
      {e.tryThis && (
        <p className="r-try">
          <strong>Try this:</strong> {e.tryThis}
        </p>
      )}
      {e.steps && e.steps.length > 0 && (
        <>
          <button className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide the steps" : `Show the ${e.steps.length} steps`}
          </button>
          {open && (
            <ol className="r-steps">
              {e.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          )}
        </>
      )}
      {e.sources.map((s) => (
        <a key={s.url} className="small-link r-source" href={s.url} target="_blank" rel="noopener noreferrer">
          {s.title} ↗
        </a>
      ))}
    </article>
  );
}
