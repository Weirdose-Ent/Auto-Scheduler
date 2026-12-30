import { useEffect, useMemo, useRef, useState } from "react";
import { GroupLink, loadGroups, loadSnapshot, Snapshot, TimelineItem, Todo } from "./snapshot";
import { ago } from "./format";
import { Editor, Live, loadLive, nameOf, newId, PostChange, send, withChanges } from "./edit";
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
  // The newest To-Dos, Timeline and posts, and what makes them editable. null: this group is view-only.
  const [live, setLive] = useState<Live | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const changes = useRef(0);
  const saving = useRef(0);

  /** Fetches the newest lists, unless something was changed here while they were on the way. */
  async function refreshLive() {
    const before = ++changes.current;
    try {
      const fresh = await loadLive(groupId, snap && live ? { ...snap, ...live, posts: live.posts ?? snap.posts } : null);
      if (changes.current !== before || saving.current) return;
      setLive(fresh);
      setLiveError(null);
    } catch (e) {
      if (changes.current === before) setLiveError(e instanceof Error && !(e instanceof TypeError) ? e.message : "No connection, so changes can't be saved just now.");
    }
  }

  async function refresh() {
    setLoading(true);
    setNonce((n) => n + 1);
    refreshLive();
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

  const patch = (change: (l: Live) => Live) => {
    changes.current++;
    setLive((l) => l && change(l));
  };

  function dismiss(n: number) {
    patch((l) => ({ ...l, problems: l.problems?.filter((p) => p.n !== n) }));
    send(groupId, "edit", { op: "seen-problem", n }).catch(() => {});
  }

  const editor = useMemo<Editor | null>(() => {
    if (!live) return null;
    const demo = groupId === "demo";
    // While something is saving, a copy fetched from the lists could be missing it.
    const during = <T,>(work: Promise<T>) => {
      saving.current++;
      return work.finally(() => void saving.current--);
    };
    const edit = (body: object) => (demo ? Promise.resolve() : during(send<unknown>(groupId, "edit", body)));
    return {
      people: live.people,
      projects: live.projects,
      me: live.me,
      canPost: live.canPost,
      async saveTodo(id, c) {
        const old = live.todos.find((t) => t.id === id);
        const shown = { ...c, ...("assignee" in c && { assignee: nameOf(live.people, c.assignee) }) };
        const next = withChanges(old ?? { id: id ?? newId(), title: "", done: false }, shown);
        const put = (t: Todo) => patch((l) => ({ ...l, todos: l.todos.some((x) => x.id === t.id) ? l.todos.map((x) => (x.id === t.id ? t : x)) : [...l.todos, t] }));
        // A tick shows straight away and goes back if it didn't save. A form waits, so it can say why.
        const tick = old && (c.tickStep || (Object.keys(c).length === 1 && "done" in c));
        if (tick) put(next);
        try {
          await edit({ kind: "todo", op: "save", id: next.id, isNew: !id, changes: c });
        } catch (e) {
          if (tick) put(old);
          throw e;
        }
        if (!tick) put(next);
        if (!demo) refreshLive();
      },
      async saveItem(id, c) {
        const old = live.timeline.find((i) => i.id === id);
        const next: TimelineItem = { ...(old ?? { id: id ?? newId(), title: "", kind: "event", start: "" }), ...c };
        await edit({ kind: "timeline", op: "save", id: next.id, isNew: !id, changes: c });
        patch((l) => ({ ...l, timeline: [...l.timeline.filter((i) => i.id !== next.id), next] }));
        if (!demo) refreshLive();
      },
      async remove(kind, id) {
        await edit({ kind, op: "delete", id });
        patch((l) =>
          kind === "todo"
            ? { ...l, todos: l.todos.filter((t) => t.id !== id) }
            : { ...l, timeline: l.timeline.filter((i) => i.id !== id), todos: l.todos.map((t) => (t.timelineId === id ? { ...t, timelineId: null } : t)) },
        );
        if (!demo) refreshLive();
      },
      async changePost(id, c: PostChange) {
        const done = demo ? null : await during(send<{ id?: string; note?: string }>(groupId, "post", { id, ...c }));
        patch((l) => ({
          ...l,
          posts:
            c.op === "delete"
              ? (l.posts ?? []).filter((p) => p.id !== id)
              : (l.posts ?? []).map((p) =>
                  p.id !== id
                    ? p
                    : {
                        ...p,
                        id: done?.id ?? p.id,
                        state: c.op === "hold" ? "DRAFT" : c.op === "resume" || (c.op === "change" && c.schedule) ? "QUEUE" : p.state,
                        ...(c.op === "change" && { publishDate: c.date ?? p.publishDate, caption: c.caption ?? p.caption }),
                      },
                ),
        }));
        if (!demo) refreshLive();
        return done?.note;
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, live]);

  const shown = snap && live ? { ...snap, todos: live.todos, timeline: live.timeline, posts: live.posts ?? snap.posts, scheduleFresh: !!live.posts || snap.scheduleFresh } : snap;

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
        {/* The lists on these screens are live, so the age of the copy only matters on the others. */}
        {snap && liveError && <div className="updated warn">{liveError}</div>}
        {snap && !liveError && live && (live.offline || !!live.waiting) && (
          <div className="updated warn" role="status">
            {live.waiting ? `${live.waiting} change${live.waiting === 1 ? "" : "s"} saved, waiting for the computer` : "The computer's off. Changes will wait for it"}
          </div>
        )}
        {snap && !liveError && !(live && (live.offline || tab === "todo" || tab === "timeline" || (tab === "schedule" && live.posts))) && (
          <div className={stale || !snap.scheduleFresh ? "updated warn" : "updated"}>
            Last updated {ago(snap.generatedAt)}
            {!snap.scheduleFresh && " · Postiz was offline, schedule may be behind"}
          </div>
        )}
      </header>

      <main className="page">
        {showBell && <Notifications onClose={() => setShowBell(false)} />}
        {live?.problems?.map((p) => (
          <div key={p.n} className="banner danger problem" role="alert">
            <span>Your change to "{p.label}" didn't go through. {p.problem}</span>
            <button className="link-btn" onClick={() => dismiss(p.n)}>OK</button>
          </div>
        ))}
        {error && !snap && <div className="card error">{error}</div>}
        {error && snap && <div className="banner">Couldn't reload, showing the copy you already had.</div>}
        {!snap && !error && <p className="muted">Loading…</p>}
        {shown && tab === "schedule" && <ScheduleView snap={shown} edit={editor} />}
        {shown && tab === "todo" && <TodoView snap={shown} edit={editor} />}
        {shown && tab === "timeline" && <TimelineView snap={shown} edit={editor} />}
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
