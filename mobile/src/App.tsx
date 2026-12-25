import { useEffect, useState } from "react";
import { GroupLink, loadGroups, loadSnapshot, Snapshot } from "./snapshot";
import { ago } from "./format";
import ScheduleView from "./views/ScheduleView";
import TodoView from "./views/TodoView";
import TimelineView from "./views/TimelineView";
import AnalyticsView from "./views/AnalyticsView";
import Notifications from "./views/Notifications";
import ResearchView from "./views/ResearchView";
import AddToHome from "./views/AddToHome";

type Tab = "schedule" | "todo" | "timeline" | "analytics" | "research";
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "schedule", label: "Schedule", icon: "M4 5h16M4 5v14h16V5M8 3v4M16 3v4M4 10h16" },
  { id: "todo", label: "To-Do", icon: "M5 7l2 2 4-4M5 15l2 2 4-4M14 7h6M14 15h6" },
  { id: "timeline", label: "Timeline", icon: "M4 12h16M7 8v8M12 6v12M17 9v6" },
  { id: "analytics", label: "Analytics", icon: "M5 19V11M10 19V5M15 19v-6M20 19V8" },
  { id: "research", label: "Working", icon: "M12 3l1.8 4.6L18.5 9l-4.7 1.5L12 15l-1.8-4.5L5.5 9l4.7-1.4zM18 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" },
];

// Routes: #/            -> pick a group
//         #/g/<id>/<tab> -> one group's view
function parseHash(): { groupId: string | null; tab: Tab } {
  const parts = location.hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === "g" && parts[1]) {
    const tab = (TABS.find((t) => t.id === parts[2])?.id ?? "schedule") as Tab;
    return { groupId: decodeURIComponent(parts[1]), tab };
  }
  return { groupId: null, tab: "schedule" };
}

export default function App() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  if (!route.groupId) return <GroupPicker />;
  // key: a different group mounts a fresh view, so nothing carries across groups
  return <GroupView key={route.groupId} groupId={route.groupId} tab={route.tab} />;
}

function GroupPicker() {
  const [groups, setGroups] = useState<GroupLink[] | null>(null);
  useEffect(() => {
    loadGroups().then((g) => {
      if (g.length === 1) location.hash = `#/g/${encodeURIComponent(g[0].id)}/schedule`;
      setGroups(g);
    });
  }, []);
  return (
    <div className="page picker">
      <h1>Daily Dose</h1>
      <p className="muted">View-only. Make changes in the desktop app.</p>
      {groups === null && <p className="muted">Loading…</p>}
      {groups?.length === 0 && (
        <div className="card">
          <p>Nothing has been published here yet. Open the group link your team shared with you.</p>
          <a className="button" href="#/g/demo/schedule">See a demo</a>
        </div>
      )}
      {groups?.map((g) => (
        <a key={g.id} className="card group-link" href={`#/g/${encodeURIComponent(g.id)}/schedule`}>
          <span>{g.name}</span>
          <span aria-hidden>›</span>
        </a>
      ))}
      <AddToHome />
    </div>
  );
}

function GroupView({ groupId, tab }: { groupId: string; tab: Tab }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [showBell, setShowBell] = useState(false);

  async function refresh() {
    setLoading(true);
    setNonce((n) => n + 1);
    try {
      setSnap(await loadSnapshot(groupId));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  const base = `#/g/${encodeURIComponent(groupId)}`;
  const stale = snap && Date.now() - new Date(snap.generatedAt).getTime() > 24 * 60 * 60 * 1000;

  return (
    <div className="app">
      <header className="top">
        <div className="top-row">
          <a href="#/" className="group-name" aria-label="Switch group">
            {snap?.group.name ?? (groupId === "demo" ? "Demo" : "Daily Dose")}
          </a>
          <div className="top-actions">
            {groupId !== "demo" && (
              <button className="icon-btn" onClick={() => setShowBell(!showBell)} aria-label="Notifications" aria-expanded={showBell}>
                <svg viewBox="0 0 24 24">
                  <path d="M6 10a6 6 0 0 1 12 0c0 5 2 6 2 7H4c0-1 2-2 2-7M10 20.5a2.2 2.2 0 0 0 4 0" />
                </svg>
              </button>
            )}
            <button className="icon-btn" onClick={refresh} disabled={loading} aria-label="Reload">
              <svg viewBox="0 0 24 24" className={loading ? "spin" : ""}>
                <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4" />
              </svg>
            </button>
          </div>
        </div>
        {snap && (
          <div className={stale || !snap.scheduleFresh ? "updated warn" : "updated"}>
            Last updated {ago(snap.generatedAt)}
            {!snap.scheduleFresh && " · Postiz was offline, schedule may be behind"}
          </div>
        )}
      </header>

      <main className="page">
        {showBell && <Notifications onClose={() => setShowBell(false)} />}
        {error && !snap && <div className="card error">{error}</div>}
        {error && snap && <div className="banner">Couldn't reload, showing the copy you already had.</div>}
        {!snap && !error && <p className="muted">Loading…</p>}
        {snap && tab === "schedule" && <ScheduleView snap={snap} />}
        {snap && tab === "todo" && <TodoView snap={snap} />}
        {snap && tab === "timeline" && <TimelineView snap={snap} />}
        {snap && tab === "analytics" && <AnalyticsView snap={snap} />}
        {snap && tab === "research" && <ResearchView demo={groupId === "demo"} nonce={nonce} />}
        <AddToHome />
      </main>

      <nav className="tabs">
        {TABS.map((t) => (
          <a key={t.id} href={`${base}/${t.id}`} className={t.id === tab ? "tab active" : "tab"} aria-current={t.id === tab ? "page" : undefined}>
            <svg viewBox="0 0 24 24"><path d={t.icon} /></svg>
            <span>{t.label}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}
