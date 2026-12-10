import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, Group } from "../api";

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
  const [phoneMsg, setPhoneMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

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

  async function exportPhone() {
    setPhoneMsg(null);
    const dir = await open({ directory: true, title: "Choose the folder for the phone site data" });
    if (typeof dir !== "string") return;
    try {
      const r = await api.exportPhoneSite(dir);
      const off = r.offline.length ? ` Postiz was offline for ${r.offline.join(", ")}, so their saved copy was used.` : "";
      setPhoneMsg({ kind: "ok", text: `Saved ${r.groups} group${r.groups === 1 ? "" : "s"} to ${dir}.${off}` });
    } catch (e) {
      setPhoneMsg({ kind: "error", text: String(e) });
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

      <div className="panel">
        <h2>Phone site (view-only)</h2>
        <p className="note">
          Saves a read-only copy of every group's schedule for the phone site, one file per group. Upload the folder
          with the site so the team sees the latest copy.
        </p>
        {phoneMsg && <div className={`banner ${phoneMsg.kind === "ok" ? "ok" : "error"}`}>{phoneMsg.text}</div>}
        <div className="row end">
          <button onClick={exportPhone} disabled={!groups.length}>
            Export phone site data
          </button>
        </div>
      </div>
    </section>
  );
}
