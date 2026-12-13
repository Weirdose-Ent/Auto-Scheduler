import { useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group, ResearchEntry, ResearchSection, ResearchState } from "../api";
import { closePick, fresh, loadPicks, newestDay, Picks, reopenPick, sameDay, toggleSaved } from "../lib/researchPicks";

type Tab = ResearchSection | "all" | "saved" | "closed";

const SECTIONS: { id: ResearchSection | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "trending", label: "Trending" },
  { id: "working", label: "Platform tips" },
  { id: "hooks", label: "Hooks" },
  { id: "howto", label: "How-to" },
];

const SECTION_NAME: Record<ResearchSection, string> = {
  trending: "Trending",
  working: "Platform tip",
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

const platforms = (e: ResearchEntry) => (e.platforms ?? []).map((p) => PLATFORM_NAME[p] ?? p).join(" · ");

export default function Research({ group, onNavigate }: { group: Group; onNavigate: (to: string) => void }) {
  const [state, setState] = useState<ResearchState | null>(memo.get(group.id) ?? null);
  const [tab, setTab] = useState<Tab>("all");
  const [picks, setPicks] = useState<Picks<ResearchEntry>>(() => loadPicks<ResearchEntry>(group.id));
  const [selected, setSelected] = useState<string | null>(null);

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
  const all = useMemo(() => fresh(feed?.entries ?? []), [feed]);
  const isNew = newestDay(all);
  const savedIds = new Set(picks.saved.map((s) => s.entry.id));
  const closedIds = new Set(picks.closed.map((c) => c.id));
  const closedToday = picks.closed.filter((c) => sameDay(c.closedAt));

  const list: ResearchEntry[] = useMemo(() => {
    if (tab === "saved") return picks.saved.map((s) => s.entry);
    if (tab === "closed") return [];
    return all.filter((e) => !closedIds.has(e.id) && (tab === "all" || e.section === tab));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, all, picks]);

  const current = list.find((e) => e.id === selected) ?? list[0] ?? null;

  const close = (e: ResearchEntry) => {
    const i = list.findIndex((x) => x.id === e.id);
    setSelected(list[i + 1]?.id ?? list[i - 1]?.id ?? null);
    setPicks((p) => closePick(group.id, p, e));
  };
  const save = (e: ResearchEntry) => setPicks((p) => toggleSaved(group.id, p, e));
  const reopen = (id: string) => setPicks((p) => reopenPick(group.id, p, id));

  return (
    <section className="research ww">
      <header className="ww-head">
        <h1>What's working</h1>
        {feed && <p className="muted">Updated {when(feed.updated)}</p>}
      </header>

      {state && !state.enabled && !feed && (
        <div className="empty">
          <h2>This comes through the shared calendar</h2>
          <p>Add this group's calendar login in Settings and the latest ideas show up here, refreshed every day.</p>
          <button className="primary" onClick={() => onNavigate("settings:groups")}>
            Open Settings
          </button>
        </div>
      )}
      {state && state.enabled && !feed && (
        <div className="empty">
          <h2>{state.error ? "Can't reach it right now" : "The first ideas are on their way"}</h2>
          <p>{state.error ? "It'll show up here as soon as the calendar server can be reached." : "Claude adds new trends, hooks and how-to guides here about once a day."}</p>
        </div>
      )}

      {feed && (
        <>
          <nav className="ww-tabs" role="tablist" aria-label="Show">
            {SECTIONS.map((s) => (
              <button key={s.id} role="tab" aria-selected={tab === s.id} className={tab === s.id ? "on" : ""} onClick={() => setTab(s.id)}>
                {s.label}
              </button>
            ))}
            <span className="ww-tabs-gap" />
            <button role="tab" aria-selected={tab === "saved"} className={tab === "saved" ? "on" : ""} onClick={() => setTab("saved")}>
              <BookmarkIcon filled={tab === "saved"} /> Saved{picks.saved.length > 0 && <span className="ww-count">{picks.saved.length}</span>}
            </button>
            <button role="tab" aria-selected={tab === "closed"} className={tab === "closed" ? "on" : ""} onClick={() => setTab("closed")}>
              Closed today{closedToday.length > 0 && <span className="ww-count">{closedToday.length}</span>}
            </button>
          </nav>

          {state?.error && <p className="muted research-stale">Showing the last copy. The newest will load when the calendar server can be reached.</p>}

          {feed.headline && tab === "all" && (
            <div className="ww-short">
              <span className="ww-kicker">In short</span>
              <p>{feed.headline}</p>
            </div>
          )}

          {tab === "closed" ? (
            <ClosedList items={closedToday} onReopen={reopen} />
          ) : list.length === 0 ? (
            <div className="ww-empty">
              {tab === "saved" ? (
                <>
                  <h2>Nothing saved yet</h2>
                  <p>Press the bookmark on anything you want to keep. It stays here even after it drops off the daily list.</p>
                </>
              ) : (
                <p className="muted">Nothing left in this section today.</p>
              )}
            </div>
          ) : (
            <div className="ww-split">
              <ul className="ww-list">
                {list.map((e) => (
                  <li key={e.id}>
                    <Row
                      entry={e}
                      active={current?.id === e.id}
                      isNew={e.added === isNew}
                      saved={savedIds.has(e.id)}
                      canClose={tab !== "saved"}
                      onOpen={() => setSelected(e.id)}
                      onSave={() => save(e)}
                      onClose={() => close(e)}
                    />
                  </li>
                ))}
              </ul>
              {current && <Detail key={current.id} entry={current} saved={savedIds.has(current.id)} onSave={() => save(current)} />}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Row(p: {
  entry: ResearchEntry;
  active: boolean;
  isNew: boolean;
  saved: boolean;
  canClose: boolean;
  onOpen: () => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const e = p.entry;
  return (
    <div className={`ww-row sec-${e.section}${p.active ? " on" : ""}`}>
      <button className="ww-row-main" onClick={p.onOpen} aria-current={p.active}>
        <span className="ww-row-meta">
          <span className="ww-dot" aria-hidden />
          {SECTION_NAME[e.section] ?? e.section}
          {p.isNew && <span className="ww-new">New today</span>}
        </span>
        <span className="ww-row-title">{e.title}</span>
        <span className="ww-row-sum">{e.summary}</span>
      </button>
      <span className="ww-row-actions">
        <button className={`ww-icon${p.saved ? " saved" : ""}`} onClick={p.onSave} title={p.saved ? "Remove from Saved" : "Save it"} aria-pressed={p.saved}>
          <BookmarkIcon filled={p.saved} />
        </button>
        {p.canClose && (
          <button className="ww-icon" onClick={p.onClose} title="Close it (you can bring it back from Closed today)">
            <CloseIcon />
          </button>
        )}
      </span>
    </div>
  );
}

function Detail({ entry: e, saved, onSave }: { entry: ResearchEntry; saved: boolean; onSave: () => void }) {
  return (
    <article className={`ww-detail sec-${e.section}`}>
      <div className="ww-detail-meta">
        <span className="ww-kicker">
          <span className="ww-dot" aria-hidden />
          {SECTION_NAME[e.section] ?? e.section}
        </span>
        {platforms(e) && <span className="muted">{platforms(e)}</span>}
        <button className={`ww-save${saved ? " saved" : ""}`} onClick={onSave} aria-pressed={saved}>
          <BookmarkIcon filled={saved} /> {saved ? "Saved" : "Save"}
        </button>
      </div>
      <h2>{e.title}</h2>
      <p className="ww-summary">{e.summary}</p>
      {e.example && <blockquote>{e.example}</blockquote>}
      {e.tryThis && (
        <div className="ww-try">
          <span className="ww-kicker">Try this</span>
          <p>{e.tryThis}</p>
        </div>
      )}
      {e.steps && e.steps.length > 0 && (
        <div className="ww-steps">
          <span className="ww-kicker">How to do it</span>
          <ol>
            {e.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
      )}
      {e.sources.length > 0 && (
        <div className="ww-sources">
          <span className="muted">Read more</span>
          {e.sources.map((s) => (
            <button key={s.url} className="link" title={s.url} onClick={() => openUrl(s.url)}>
              {s.title} ↗
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

function ClosedList({ items, onReopen }: { items: Picks["closed"]; onReopen: (id: string) => void }) {
  if (items.length === 0)
    return (
      <div className="ww-empty">
        <h2>Nothing closed today</h2>
        <p>Press the ✕ on anything you don't need. It moves here for the rest of the day, so you can bring it back if you change your mind.</p>
      </div>
    );
  return (
    <ul className="ww-closed">
      {items.map((c) => (
        <li key={c.id} className={`sec-${c.section}`}>
          <span className="ww-row-meta">
            <span className="ww-dot" aria-hidden />
            {SECTION_NAME[c.section] ?? c.section}
          </span>
          <span className="ww-row-title">{c.title}</span>
          <button onClick={() => onReopen(c.id)}>
            Bring it back
          </button>
        </li>
      ))}
    </ul>
  );
}

function BookmarkIcon({ filled }: { filled?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M6 3.5h12v17l-6-4.2-6 4.2z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}
