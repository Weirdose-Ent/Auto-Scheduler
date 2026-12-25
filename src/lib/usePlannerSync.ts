import { useCallback, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, SyncStatus } from "../api";
import { useKept } from "./kept";
import { loadTeam } from "./team";

/** Syncs the group's To-Do list and Timeline with the shared calendar, and reloads after. */
export function usePlannerSync(groupId: string, reload: () => void) {
  const [status, setStatus] = useKept<SyncStatus>(`${groupId}:sync`);
  const timer = useRef<number | undefined>(undefined);

  const syncNow = useCallback(async () => {
    try {
      const s = await api.syncPlanner(groupId);
      setStatus(s);
      if (s.enabled) {
        reload();
        // People and projects ride along with the sync, so pick up any change.
        loadTeam(groupId).catch(() => {});
      }
    } catch (e) {
      setStatus({ enabled: true, error: String(e) });
    }
  }, [groupId, reload, setStatus]);

  /** After a local edit: sync a moment later, so quick edits go together. */
  const syncSoon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(syncNow, 1500);
  }, [syncNow]);

  useEffect(() => {
    syncNow();
    const un = listen("planner-synced", () => reload());
    return () => {
      window.clearTimeout(timer.current);
      un.then((f) => f()).catch(() => {});
    };
  }, [syncNow, reload]);

  const label = !status
    ? "Syncing…"
    : !status.enabled
      ? "Saved on this computer (shared calendar not set up)"
      : status.error
        ? `Not synced: ${status.error}`
        : status.lastSync
          ? `Synced ${new Date(status.lastSync).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
          : "Synced";

  return { status, label, syncSoon, syncNow, failed: !!status?.error };
}
