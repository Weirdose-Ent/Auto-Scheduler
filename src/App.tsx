import { useCallback, useEffect, useState } from "react";
import { api, Group } from "./api";
import Analytics from "./views/Analytics";
import Schedule from "./views/Schedule";
import Settings from "./views/Settings";

type View = "schedule" | "todo" | "timeline" | "analytics" | "settings";

const NAV: { id: View; label: string; soon?: boolean }[] = [
  { id: "schedule", label: "Schedule" },
  { id: "todo", label: "To-Do", soon: true },
  { id: "timeline", label: "Timeline", soon: true },
  { id: "analytics", label: "Analytics" },
  { id: "settings", label: "Settings" },
];

const ACTIVE_KEY = "activeGroupId";

export default function App() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [activeId, setActiveId] = useState<string | null>(localStorage.getItem(ACTIVE_KEY));
  const [view, setView] = useState<View>("schedule");

  const reloadGroups = useCallback(async () => {
    const list = await api.listGroups();
    setGroups(list);
    setActiveId((cur) => (cur && list.some((g) => g.id === cur) ? cur : list[0]?.id ?? null));
    if (list.length === 0) setView("settings");
  }, []);

  useEffect(() => {
    reloadGroups();
  }, [reloadGroups]);

  useEffect(() => {
    if (activeId) localStorage.setItem(ACTIVE_KEY, activeId);
  }, [activeId]);

  const active = groups.find((g) => g.id === activeId) ?? null;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Auto Scheduler</div>
        <label className="group-picker">
          <span>Group</span>
          <select value={activeId ?? ""} onChange={(e) => setActiveId(e.target.value)} disabled={!groups.length}>
            {groups.length === 0 && <option value="">No groups yet</option>}
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <nav>
          {NAV.map((n) => (
            <button
              key={n.id}
              className={view === n.id ? "nav active" : "nav"}
              onClick={() => setView(n.id)}
              disabled={n.soon}
              title={n.soon ? "Coming in a later step" : undefined}
            >
              {n.label}
              {n.soon && <small>soon</small>}
            </button>
          ))}
        </nav>
      </aside>
      <main className="content">
        {view === "settings" && <Settings groups={groups} onChanged={reloadGroups} activeId={activeId} />}
        {view === "analytics" && active && <Analytics key={active.id} group={active} />}
        {view === "schedule" &&
          (active ? (
            // key: switching group remounts the view so no state carries across groups
            <Schedule key={active.id} group={active} />
          ) : (
            <div className="empty">
              <h2>Add a group to get started</h2>
              <p>A group is one set of accounts with its own Postiz key. Data from different groups is never mixed.</p>
              <button className="primary" onClick={() => setView("settings")}>
                Open Settings
              </button>
            </div>
          ))}
      </main>
    </div>
  );
}
