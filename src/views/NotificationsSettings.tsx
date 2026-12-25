import { useEffect, useState } from "react";
import { enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { api, NotificationSettings } from "../api";

const KINDS: [Exclude<keyof NotificationSettings, "on">, string][] = [
  ["bestTime", "An hour before the best time to post"],
  ["todoDue", "To-Dos due tomorrow, today or overdue"],
  ["todoDone", "A To-Do is finished"],
  ["research", "What's working is updated"],
  ["failedPosts", "A post fails"],
  ["accounts", "An account needs signing in again"],
];

/** Settings → Notifications: what this computer tells you about, window open or not. */
export default function NotificationsSettings() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [autostart, setAutostart] = useState(true);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const fail = (e: unknown) => setMsg({ kind: "error", text: String(e) });

  useEffect(() => {
    api.notificationSettings().then(setSettings).catch(fail);
    isEnabled().then(setAutostart).catch(() => {});
  }, []);

  if (!settings) return msg && <div className={`banner ${msg.kind}`}>{msg.text}</div>;

  async function change(patch: Partial<NotificationSettings>) {
    const before = settings!;
    const next = { ...before, ...patch };
    setSettings(next);
    setMsg(null);
    try {
      await api.saveNotificationSettings(next);
    } catch (e) {
      setSettings(before);
      fail(e);
    }
  }

  return (
    <div className="panel">
      <h2>Notifications</h2>
      <label className="check">
        <input type="checkbox" checked={settings.on} onChange={(e) => change({ on: e.target.checked })} />
        Show notifications on this computer
      </label>
      <h3>Tell me when</h3>
      {KINDS.map(([key, label]) => (
        <label key={key} className="check">
          <input type="checkbox" checked={settings[key]} disabled={!settings.on} onChange={(e) => change({ [key]: e.target.checked })} />
          {label}
        </label>
      ))}
      {settings.on && !autostart && (
        <div className="banner warn">
          Notifications stop when this computer restarts, until you open Daily Dose.{" "}
          <button
            className="link"
            onClick={() =>
              enable()
                .then(() => setAutostart(true))
                .catch(fail)
            }
          >
            Open it at login
          </button>
        </div>
      )}
      {msg && <div className={`banner ${msg.kind}`}>{msg.text}</div>}
      <div className="row">
        <button
          onClick={() =>
            api
              .testNotification()
              .then(() => setMsg({ kind: "ok", text: "Sent. If nothing popped up, check your computer's notification settings and Do Not Disturb." }))
              .catch(fail)
          }
        >
          Send a test
        </button>
      </div>
    </div>
  );
}
