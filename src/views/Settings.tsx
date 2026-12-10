import { useEffect, useState } from "react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { api, Group } from "../api";
import { applyShortcut, SHORTCUT_LABEL, shortcutWanted } from "../lib/shortcut";

function ThisComputer() {
  const [autostart, setAutostart] = useState(false);
  const [shortcut, setShortcut] = useState(shortcutWanted());
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    isEnabled().then(setAutostart).catch(() => setAutostart(false));
  }, []);

  return (
    <div className="panel">
      <h2>This computer</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={autostart}
          onChange={async (e) => {
            const on = e.target.checked;
            try {
              await (on ? enable() : disable());
              setAutostart(on);
            } catch (err) {
              setMsg(String(err));
            }
          }}
        />
        Open at login (starts quietly in the menu bar / system tray)
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={shortcut}
          onChange={async (e) => {
            const on = e.target.checked;
            const err = await applyShortcut(on);
            setShortcut(on);
            setMsg(err ? `That shortcut is taken by another app: ${err}` : null);
          }}
        />
        Open from anywhere with {SHORTCUT_LABEL}
      </label>
      <p className="note">Closing the window keeps Auto Scheduler in the menu bar / system tray. Use Quit from its icon to close it fully.</p>
      {msg && <div className="banner error">{msg}</div>}
    </div>
  );
}

const DEFAULT_SERVER = "https://postiz.weirdose.com";
const blank: Group = { id: "", name: "", server: DEFAULT_SERVER, customerId: "" };

export default function Settings({
  groups,
  activeId,
  onChanged,
}: {
  groups: Group[];
  activeId: string | null;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<Group>(blank);
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!editing.id) return setHasKey(false);
    api.getGroup(editing.id).then((g) => setHasKey(g.hasApiKey)).catch(() => setHasKey(false));
  }, [editing.id]);

  function edit(g: Group) {
    setEditing({ ...g, customerId: g.customerId ?? "" });
    setApiKey("");
    setMsg(null);
  }

  async function save() {
    setMsg(null);
    try {
      const saved = await api.saveGroup(editing, apiKey || undefined);
      setEditing(saved);
      setApiKey("");
      setMsg({ kind: "ok", text: "Saved." });
      onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    }
  }

  async function test() {
    setMsg(null);
    try {
      const ok = await api.testConnection(editing.id);
      setMsg(ok ? { kind: "ok", text: "Connected to Postiz." } : { kind: "error", text: "Postiz answered but says not connected." });
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    }
  }

  async function remove() {
    if (!confirm(`Remove the group "${editing.name}" from this Mac? Nothing is deleted in Postiz.`)) return;
    await api.deleteGroup(editing.id);
    setEditing(blank);
    onChanged();
  }

  return (
    <section>
      <header className="view-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">Groups keep each set of accounts separate. Data is never combined across groups.</p>
        </div>
      </header>

      <ThisComputer />

      <h2 className="section-title">Groups</h2>
      <div className="settings">
        <div className="group-list">
          {groups.map((g) => (
            <button key={g.id} className={editing.id === g.id ? "nav active" : "nav"} onClick={() => edit(g)}>
              {g.name}
              {g.id === activeId && <small>active</small>}
            </button>
          ))}
          <button className="nav" onClick={() => edit(blank)}>
            + New group
          </button>
        </div>

        <div className="panel">
          <h2>{editing.id ? "Edit group" : "New group"}</h2>
          <label className="field">
            <span>Name</span>
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Weirdose" />
          </label>
          <label className="field">
            <span>Postiz address</span>
            <input value={editing.server} onChange={(e) => setEditing({ ...editing, server: e.target.value })} />
          </label>
          <label className="field">
            <span>Postiz customer ID (optional)</span>
            <input
              value={editing.customerId ?? ""}
              onChange={(e) => setEditing({ ...editing, customerId: e.target.value })}
              placeholder="Limits this group to one Postiz customer's channels"
            />
          </label>
          <label className="field">
            <span>Postiz API key {hasKey && <em className="muted">(saved in Keychain)</em>}</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={hasKey ? "Leave blank to keep the saved key" : "Postiz → Settings → Public API"}
            />
          </label>
          {msg && <div className={`banner ${msg.kind === "ok" ? "ok" : "error"}`}>{msg.text}</div>}
          <div className="row end">
            {editing.id && (
              <>
                <button className="danger" onClick={remove}>
                  Remove
                </button>
                <button onClick={test} disabled={!hasKey}>
                  Test connection
                </button>
              </>
            )}
            <button className="primary" onClick={save}>
              Save
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
