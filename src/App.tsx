import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { applyShortcut, shortcutWanted } from "./lib/shortcut";
import { api, Destination, Group, isBusy, PostDraft } from "./api";
import Analytics from "./views/Analytics";
import PolicyGate from "./views/PolicyGate";
import ProfileMenu from "./views/ProfileMenu";
import ReauthBanner from "./views/ReauthBanner";
import Research from "./views/Research";
import Schedule from "./views/Schedule";
import Shorts, { warmShortsCheck } from "./views/Shorts";
import Settings, { SettingsArea } from "./views/Settings";
import Timeline from "./views/Timeline";
import Todos from "./views/Todos";
import UpdateBanner from "./views/UpdateBanner";
import { warmScreens } from "./lib/warm";
import Notices from "./views/Notices";
import { Select } from "./views/Menu";
import { startUpdateChecks } from "./lib/updater";
import { useHostedUrl } from "./views/Hosted";

type View = "schedule" | "shorts" | "todo" | "timeline" | "analytics" | "research" | "settings";

const NAV: { id: View; label: string; soon?: boolean }[] = [
  { id: "schedule", label: "Schedule" },
  { id: "shorts", label: "Make shorts" },
  { id: "todo", label: "To-Do" },
  { id: "timeline", label: "Timeline" },
  { id: "analytics", label: "Analytics" },
  { id: "research", label: "What's working" },
];

const NO_GROUPS: Group[] = [];
const ACTIVE_KEY = "activeGroupId";

export default function App() {
  // null while reading them, so "Add a group" never flashes up for people who have one
  const [loadedGroups, setGroups] = useState<Group[] | null>(null);
  const groups = loadedGroups ?? NO_GROUPS;
  const [activeId, setActiveId] = useState<string | null>(localStorage.getItem(ACTIVE_KEY));
  const [view, setView] = useState<View>("schedule");
  const [settingsArea, setSettingsArea] = useState<SettingsArea>("groups");
  const openSettings = useCallback((area: SettingsArea = "groups") => {
    setSettingsArea(area);
    setView("settings");
  }, []);
  const [composeNonce, setComposeNonce] = useState(0);
  const [composeFile, setComposeFile] = useState<string | undefined>();
  const [composeDraft, setComposeDraft] = useState<PostDraft | undefined>();
  // null while checking, so the consent screen never flashes up for people who already accepted
  const [policyOk, setPolicyOk] = useState<boolean | null>(null);

  useEffect(() => {
    api.policyStatus().then((s) => setPolicyOk(s.accepted)).catch(() => setPolicyOk(false));
  }, []);

  /** Opens a screen from a To-Do step, the tray menu or another view. */
  const navigate = useCallback((to: string) => {
    if (to === "new-post") {
      setComposeFile(undefined);
      setComposeDraft(undefined);
      setView("schedule");
      setComposeNonce((n) => n + 1);
    } else if (to.startsWith("settings:")) {
      setSettingsArea(to.slice(9) as SettingsArea);
      setView("settings");
    } else if (["schedule", "shorts", "todo", "timeline", "analytics", "research", "settings"].includes(to)) {
      setView(to as View);
    }
  }, []);

  useEffect(() => {
    applyShortcut(shortcutWanted());
    // The tray menu or a clicked notification. If it had to open the window first, its
    // request was made before this page could hear it, so ask once as well.
    const go = async () => {
      const d: Destination | null = await api.takeDestination();
      if (!d) return;
      if (d.groupId) setActiveId(d.groupId);
      navigate(d.to);
    };
    const un = listen("navigate", go);
    un.then(go);
    return () => {
      un.then((f) => f());
    };
  }, [navigate]);

  // Closed to the tray for a while: let the window's memory go, unless something is unfinished.
  // Whatever is typed is lost when a screen changes anyway, so only this screen's typing counts.
  // Make shorts always counts: its results are only on screen.
  const unfinished = useRef(false);
  useEffect(() => {
    unfinished.current = view === "shorts";
  }, [view, activeId]);
  useEffect(() => {
    const note = () => (unfinished.current = true);
    const kinds = ["input", "change", "drop"] as const;
    // Our own dropdowns (Menu.tsx) don't send "change".
    const pick = (e: MouseEvent) => {
      if ((e.target as Element).closest?.("[role=option]")) note();
    };
    kinds.forEach((k) => document.addEventListener(k, note, true));
    document.addEventListener("click", pick, true);
    const un = listen<number>("may-rest", (e) => {
      if (!unfinished.current && !isBusy()) api.restWindow(e.payload);
    });
    return () => {
      kinds.forEach((k) => document.removeEventListener(k, note, true));
      document.removeEventListener("click", pick, true);
      un.then((f) => f());
    };
  }, []);

  /** "Schedule this" on a To-Do or Timeline item: open New post filled in from it. */
  const scheduleItem = useCallback((d: PostDraft) => {
    setComposeFile(undefined);
    setComposeDraft(d);
    setView("schedule");
    setComposeNonce((n) => n + 1);
  }, []);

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

  const hostedUrl = useHostedUrl();
  const active = groups.find((g) => g.id === activeId) ?? null;

  // Check the shorts setup once at launch (and per group) so Make shorts opens ready.
  useEffect(() => {
    if (!policyOk || !activeId) return;
    warmScreens(activeId);
    warmShortsCheck(activeId).catch(() => {});
  }, [policyOk, activeId]);

  // Look for a newer version in the background (GitHub Releases), once the app is open.
  useEffect(() => {
    if (policyOk) startUpdateChecks();
  }, [policyOk]);

  if (policyOk === null || !loadedGroups) return null;
  if (!policyOk) return <PolicyGate onAccepted={() => setPolicyOk(true)} />;

  return (
    <div className="shell">
      <aside className="sidebar">
        {/* The group's name is the header; clicking it switches group. */}
        <Select
          className="brand-picker"
          label="Group"
          value={activeId ?? ""}
          onChange={setActiveId}
          disabled={!groups.length}
          placeholder="Daily Dose"
          options={groups.map((g) => ({ value: g.id, label: g.name }))}
        />
        <nav>
          {/* The research feed is only for the Weirdose team so far. */}
          {NAV.filter((n) => n.id !== "research" || !hostedUrl || active?.server !== hostedUrl).map((n) => (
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
        <ProfileMenu settingsOpen={view === "settings"} onSettings={() => openSettings("groups")} />
      </aside>
      <main className="content">
        <UpdateBanner />
        {active && <ReauthBanner key={active.id} group={active} />}
        {view === "settings" && <Settings groups={groups} onChanged={reloadGroups} activeId={activeId} initialArea={settingsArea} />}
        {view === "shorts" && active && (
          <Shorts
            key={active.id}
            group={active}
            onOpenSettings={() => openSettings("shorts")}
            onCompose={(file) => {
              setComposeFile(file);
              setComposeDraft(undefined);
              setView("schedule");
              setComposeNonce((n) => n + 1);
            }}
          />
        )}
        {view === "analytics" && active && <Analytics key={active.id} group={active} />}
        {view === "research" && active && <Research key={active.id} group={active} onNavigate={navigate} />}
        {view === "todo" && active && <Todos key={active.id} group={active} onNavigate={navigate} onSchedule={scheduleItem} />}
        {view === "timeline" && active && <Timeline key={active.id} group={active} onNavigate={navigate} onSchedule={scheduleItem} />}
        {view === "schedule" &&
          (active ? (
            // key: switching group remounts the view so no state carries across groups
            <Schedule
              key={active.id}
              group={active}
              composeNonce={composeNonce}
              composeFile={composeFile}
              composeDraft={composeDraft}
              onNavigate={navigate}
            />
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
      <Notices />
    </div>
  );
}
