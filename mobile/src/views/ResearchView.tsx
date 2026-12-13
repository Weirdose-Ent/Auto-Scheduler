import { useEffect, useState } from "react";
import { loadResearch, ResearchEntry, ResearchFeed, ResearchSection } from "../research";
import { ago } from "../format";
import { closePick, fresh, loadPicks, newestDay, Picks, reopenPick, sameDay, toggleSaved } from "../../../src/lib/researchPicks";

type Tab = ResearchSection | "all" | "saved" | "closed";
const SECTIONS: { id: ResearchSection | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "trending", label: "Trending" },
  { id: "working", label: "Platform tips" },
  { id: "hooks", label: "Hooks" },
  { id: "howto", label: "How-to" },
];
const KICKER: Record<ResearchSection, string> = { trending: "Trending", working: "Platform tip", hooks: "Hook", howto: "How-to" };
const PLATFORM: Record<string, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", facebook: "Facebook" };
// The feed is one shared copy for every group, so saved and closed cards are kept per phone.
const SCOPE = "phone";

export default function ResearchView({ demo, nonce }: { demo: boolean; nonce: number }) {
  const [feed, setFeed] = useState<ResearchFeed | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("all");
  const [picks, setPicks] = useState<Picks<ResearchEntry>>(() => loadPicks<ResearchEntry>(SCOPE));

  useEffect(() => {
    loadResearch(demo).then((f) => setFeed((old) => f ?? old ?? null)).catch(() => setFeed((old) => old ?? null));
  }, [demo, nonce]);

  if (feed === undefined) return <p className="muted">Loading…</p>;
  if (feed === null)
    return (
      <section>
        <h1>What's working</h1>
        <div className="empty">This shows up here once the desktop app has published it.</div>
      </section>
    );

  const entries = fresh(feed.entries);
  const isNew = newestDay(entries);
  const savedIds = new Set(picks.saved.map((s) => s.entry.id));
  const closedIds = new Set(picks.closed.map((c) => c.id));
  const closedToday = picks.closed.filter((c) => sameDay(c.closedAt));
  const shown =
    tab === "saved" ? picks.saved.map((s) => s.entry) : entries.filter((e) => !closedIds.has(e.id) && (tab === "all" || e.section === tab));

  return (
    <section>
      <h1 className="r-h1">What's working</h1>
      <p className="muted r-updated">Updated {ago(feed.updated)}</p>
      <div className="filters">
        {SECTIONS.map((s) => (
          <button key={s.id} className={s.id === tab ? "pill on" : "pill"} onClick={() => setTab(s.id)}>
            {s.label}
          </button>
        ))}
        <button className={tab === "saved" ? "pill on" : "pill"} onClick={() => setTab("saved")}>
          Saved{picks.saved.length > 0 && ` · ${picks.saved.length}`}
        </button>
        <button className={tab === "closed" ? "pill on" : "pill"} onClick={() => setTab("closed")}>
          Closed today{closedToday.length > 0 && ` · ${closedToday.length}`}
        </button>
      </div>
      {feed.headline && tab === "all" && (
        <div className="r-headline">
          <span className="r-kicker">In short</span>
          <p>{feed.headline}</p>
        </div>
      )}
      {tab === "closed" ? (
        closedToday.length === 0 ? (
          <div className="empty">Nothing closed today. Tap ✕ on anything you don't need and it waits here for the rest of the day.</div>
        ) : (
          closedToday.map((c) => (
            <div key={c.id} className={`card r-closed r-${c.section}`}>
              <div>
                <span className="r-kicker">
                  <i className="r-dot" />
                  {KICKER[c.section]}
                </span>
                <div className="r-title">{c.title}</div>
              </div>
              <button className="pill" onClick={() => setPicks((p) => reopenPick(SCOPE, p, c.id))}>
                Bring back
              </button>
            </div>
          ))
        )
      ) : (
        <>
          {shown.map((e) => (
            <Card
              key={e.id}
              entry={e}
              isNew={e.added === isNew}
              saved={savedIds.has(e.id)}
              canClose={tab !== "saved"}
              onSave={() => setPicks((p) => toggleSaved(SCOPE, p, e))}
              onClose={() => setPicks((p) => closePick(SCOPE, p, e))}
            />
          ))}
          {shown.length === 0 && (
            <div className="empty">
              {tab === "saved" ? "Nothing saved yet. Tap the bookmark on anything you want to keep, and it stays here after it drops off the list." : "Nothing left in this section today."}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Card(p: { entry: ResearchEntry; isNew: boolean; saved: boolean; canClose: boolean; onSave: () => void; onClose: () => void }) {
  const e = p.entry;
  const [open, setOpen] = useState(false);
  return (
    <article className={`card r-card r-${e.section}${open ? " open" : ""}`}>
      <div className="r-meta">
        <span className="r-kicker">
          <i className="r-dot" />
          {KICKER[e.section] ?? e.section}
        </span>
        {p.isNew && <span className="r-new">New today</span>}
        <span className="r-actions">
          <button className={p.saved ? "r-icon saved" : "r-icon"} onClick={p.onSave} aria-label={p.saved ? "Remove from Saved" : "Save it"} aria-pressed={p.saved}>
            <svg viewBox="0 0 24 24" className={p.saved ? "filled" : ""}>
              <path d="M6 3.5h12v17l-6-4.2-6 4.2z" />
            </svg>
          </button>
          {p.canClose && (
            <button className="r-icon" onClick={p.onClose} aria-label="Close it">
              <svg viewBox="0 0 24 24">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
        </span>
      </div>
      <button className="r-open" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="r-title">{e.title}</span>
        <span className="r-text">{e.summary}</span>
      </button>
      {open && (
        <>
          {e.platforms && e.platforms.length > 0 && <span className="r-platforms">{e.platforms.map((x) => PLATFORM[x] ?? x).join(" · ")}</span>}
          {e.example && <blockquote className="r-example">{e.example}</blockquote>}
          {e.tryThis && (
            <p className="r-try">
              <strong>Try this:</strong> {e.tryThis}
            </p>
          )}
          {e.steps && e.steps.length > 0 && (
            <>
              <span className="r-kicker r-plain">How to do it</span>
              <ol className="r-steps">
                {e.steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </>
          )}
          {e.sources.map((s) => (
            <a key={s.url} className="small-link r-source" href={s.url} target="_blank" rel="noopener noreferrer">
              {s.title} ↗
            </a>
          ))}
        </>
      )}
      <button className="link-btn r-more" onClick={() => setOpen(!open)}>
        {open ? "Show less" : e.steps?.length ? `Read more and the ${e.steps.length} steps` : "Read more"}
      </button>
    </article>
  );
}
