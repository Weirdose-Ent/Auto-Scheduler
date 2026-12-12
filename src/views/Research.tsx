import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group, ResearchEntry, ResearchSection, ResearchState } from "../api";

const SECTIONS: { id: ResearchSection | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "trending", label: "Trending" },
  { id: "working", label: "What's working" },
  { id: "hooks", label: "Hooks" },
  { id: "howto", label: "How-to" },
];

const SECTION_NAME: Record<ResearchSection, string> = {
  trending: "Trending now",
  working: "What's working",
  hooks: "Hook",
  howto: "How-to",
};

const PLATFORM_NAME: Record<string, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", facebook: "Facebook" };

/** Last copy per group, so coming back to this screen shows it at once with no reload. */
const memo = new Map<string, ResearchState>();

function when(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
}

export default function Research({ group, onNavigate }: { group: Group; onNavigate: (to: string) => void }) {
  const [state, setState] = useState<ResearchState | null>(memo.get(group.id) ?? null);
  const [section, setSection] = useState<ResearchSection | "all">("all");

  useEffect(() => {
    let live = true;
    const keep = (s: ResearchState) => {
      memo.set(group.id, s);
      if (live) setState(s);
    };
    // Show the saved copy straight away, then quietly check for a newer one.
    if (!memo.has(group.id)) api.researchSaved(group.id).then(keep).catch(() => {});
    api.researchRefresh(group.id).then(keep).catch(() => {});
    return () => {
      live = false;
    };
  }, [group.id]);

  const feed = state?.feed;
  const entries = (feed?.entries ?? []).filter((e) => section === "all" || e.section === section);
  const newest = feed?.entries.reduce((m, e) => (e.added > m ? e.added : m), "") ?? "";

  return (
    <section className="research">
      <header className="view-head">
        <div>
          <h1>Research Technologies</h1>
          <p className="muted">
            {feed ? `What's working in short-form right now, picked by Claude · updated ${when(feed.updated)}` : "What's working in short-form right now, picked by Claude"}
          </p>
        </div>
        {feed && (
          <div className="segmented" role="tablist">
            {SECTIONS.map((s) => (
              <button key={s.id} role="tab" aria-selected={s.id === section} className={s.id === section ? "on" : ""} onClick={() => setSection(s.id)}>
                {s.label}
              </button>
            ))}
          </div>
        )}
      </header>

      {state && !state.enabled && !feed && (
        <div className="empty">
          <h2>Research comes through the shared calendar</h2>
          <p>Add this group's calendar login in Settings and the latest research shows up here, refreshed every day.</p>
          <button className="primary" onClick={() => onNavigate("settings:groups")}>
            Open Settings
          </button>
        </div>
      )}
      {state && state.enabled && !feed && (
        <div className="empty">
          <h2>{state.error ? "Can't reach the research right now" : "The first research is on its way"}</h2>
          <p>{state.error ? "It'll show up here as soon as the calendar server can be reached." : "Claude adds new trends, hooks and how-to guides here about once a day."}</p>
        </div>
      )}

      {feed && (
        <>
          {state?.error && <p className="muted research-stale">Showing the last copy. The newest research will load when the calendar server can be reached.</p>}
          {feed.headline && section === "all" && (
            <div className="research-headline">
              <span className="research-kicker">In short</span>
              <p>{feed.headline}</p>
            </div>
          )}
          <div className="research-grid">
            {entries.map((e) => (
              <Card key={e.id} entry={e} isNew={e.added === newest} />
            ))}
          </div>
          {entries.length === 0 && <p className="muted">Nothing in this section today.</p>}
        </>
      )}
    </section>
  );
}

function Card({ entry: e, isNew }: { entry: ResearchEntry; isNew: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <article className={`research-card sec-${e.section}`}>
      <div className="research-meta">
        <span className="research-kicker">{SECTION_NAME[e.section] ?? e.section}</span>
        {isNew && <span className="research-new">New</span>}
        <span className="research-platforms">{(e.platforms ?? []).map((p) => PLATFORM_NAME[p] ?? p).join(" · ")}</span>
      </div>
      <h3>{e.title}</h3>
      <p>{e.summary}</p>
      {e.example && <blockquote>{e.example}</blockquote>}
      {e.tryThis && (
        <p className="research-try">
          <strong>Try this:</strong> {e.tryThis}
        </p>
      )}
      {e.steps && e.steps.length > 0 && (
        <>
          <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide the steps" : `Show the ${e.steps.length} steps`}
          </button>
          {open && (
            <ol className="research-steps">
              {e.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          )}
        </>
      )}
      <div className="research-sources">
        {e.sources.map((s) => (
          <button key={s.url} className="link" title={s.url} onClick={() => openUrl(s.url)}>
            {s.title} ↗
          </button>
        ))}
      </div>
    </article>
  );
}
