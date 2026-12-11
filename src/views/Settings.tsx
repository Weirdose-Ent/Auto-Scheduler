import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { api, Group, PhoneSiteInfo } from "../api";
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
const DEFAULT_CALENDAR = "https://cal.weirdose.com/team";
const blank: Group = { id: "", name: "", server: DEFAULT_SERVER, customerId: "", calendarUrl: DEFAULT_CALENDAR, calendarUser: "", calendarPrefix: null };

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
  const [calPass, setCalPass] = useState("");
  const [hasCalPass, setHasCalPass] = useState(false);
  const [metaToken, setMetaToken] = useState("");
  const [hasMeta, setHasMeta] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [phoneMsg, setPhoneMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!editing.id) {
      setHasKey(false);
      setHasCalPass(false);
      setHasMeta(false);
      return;
    }
    api
      .getGroup(editing.id)
      .then((g) => {
        setHasKey(g.hasApiKey);
        setHasCalPass(g.hasCalendarPassword);
        setHasMeta(g.hasMetaToken);
      })
      .catch(() => setHasKey(false));
  }, [editing.id]);

  function edit(g: Group) {
    setEditing({ ...g, customerId: g.customerId ?? "", calendarUrl: g.calendarUrl || DEFAULT_CALENDAR, calendarUser: g.calendarUser ?? "" });
    setApiKey("");
    setCalPass("");
    setMetaToken("");
    setMsg(null);
  }

  async function save() {
    setMsg(null);
    try {
      // The calendar address only counts once a login is filled in; otherwise the lists stay on this computer.
      const toSave = editing.calendarUser?.trim() ? editing : { ...editing, calendarUrl: "" };
      const saved = await api.saveGroup(toSave, apiKey || undefined, calPass || undefined, metaToken || undefined);
      setEditing({ ...saved, customerId: saved.customerId ?? "", calendarUrl: saved.calendarUrl || DEFAULT_CALENDAR, calendarUser: saved.calendarUser ?? "" });
      setApiKey("");
      setCalPass("");
      setMetaToken("");
      if (metaToken) setHasMeta(true);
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

      {groups.length === 0 && (
        <div className="welcome">
          <h2>Welcome to Auto Scheduler</h2>
          <p>Four quick steps, about five minutes:</p>
          <ol>
            <li>
              <strong>Add your first group</strong> below: give it a name, keep the Postiz address, and paste the API key
              from Postiz → Settings → Public API. Ask Leon if you don't have one.
            </li>
            <li>
              <strong>Shared To-Do list and Timeline:</strong> the address <code>https://cal.weirdose.com/team</code> is
              already filled in. Add the username and password Leon gave you, so you see the same list as the team.
            </li>
            <li>
              <strong>This computer:</strong> turn on "Open at login" and the keyboard shortcut if you want the app one keypress
              away.
            </li>
            <li>
              <strong>Making shorts (optional):</strong> needs DaVinci Resolve Studio with scripting set to "Local"
              (Preferences → System → General) and Python 3. Open <em>Make shorts</em> to check both, and pick where finished
              shorts are saved.
            </li>
          </ol>
          <p className="note">Keys and passwords are kept in this computer's Keychain / Credential Manager, never in a file.</p>
        </div>
      )}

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
          <fieldset className="platform">
            <legend>Shared To-Do list and Timeline (Radicale)</legend>
            <p className="note">
              Fill in your Radicale login to share To-Dos and the Timeline with the team. Leave the username blank to keep them on this computer only.
            </p>
            <label className="field">
              <span>Calendar address</span>
              <input
                value={editing.calendarUrl ?? ""}
                onChange={(e) => setEditing({ ...editing, calendarUrl: e.target.value })}
                placeholder={DEFAULT_CALENDAR}
              />
            </label>
            <div className="row">
              <label className="field">
                <span>Username</span>
                <input value={editing.calendarUser ?? ""} onChange={(e) => setEditing({ ...editing, calendarUser: e.target.value })} />
              </label>
              <label className="field">
                <span>Password {hasCalPass && <em className="muted">(saved in Keychain)</em>}</span>
                <input
                  type="password"
                  value={calPass}
                  onChange={(e) => setCalPass(e.target.value)}
                  placeholder={hasCalPass ? "Leave blank to keep it" : ""}
                />
              </label>
            </div>
            {editing.calendarPrefix && (
              <p className="note">
                Calendars: {editing.calendarPrefix}-todo and {editing.calendarPrefix}-timeline (also visible in Apple Calendar and
                Reminders).
              </p>
            )}
          </fieldset>
          <fieldset className="platform">
            <legend>Instagram skip rate (optional)</legend>
            <p className="note">
              Postiz doesn't report skip rate. Paste a Meta access token with instagram_manage_insights and pages_read_engagement
              (a System User token from Business Settings doesn't expire) to add Skip rate and Hook score to Analytics.
            </p>
            <label className="field">
              <span>Meta access token {hasMeta && <em className="muted">(saved in Keychain)</em>}</span>
              <input
                type="password"
                value={metaToken}
                onChange={(e) => setMetaToken(e.target.value)}
                placeholder={hasMeta ? "Leave blank to keep it" : ""}
              />
            </label>
          </fieldset>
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

      <PhoneSite hasGroups={groups.length > 0} exportPhone={exportPhone} phoneMsg={phoneMsg} />
    </section>
  );
}

/** Phone site: publishes every group's read-only copy to view.weirdose.com on its own. */
function PhoneSite({
  hasGroups,
  exportPhone,
  phoneMsg,
}: {
  hasGroups: boolean;
  exportPhone: () => void;
  phoneMsg: { kind: "ok" | "error"; text: string } | null;
}) {
  const [info, setInfo] = useState<PhoneSiteInfo | null>(null);
  const [accountId, setAccountId] = useState("");
  const [namespaceId, setNamespaceId] = useState("");
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.phoneSiteSettings().then((i) => {
      setInfo(i);
      setAccountId(i.accountId ?? "");
      setNamespaceId(i.namespaceId ?? "");
    });
  }, []);

  async function saveAndPublish() {
    setBusy(true);
    setMsg(null);
    try {
      setInfo(await api.savePhoneSiteSettings({ accountId, namespaceId }, token || undefined));
      setToken("");
      const st = await api.publishPhoneSite();
      const off = st.offline.length ? ` Postiz was offline for ${st.offline.join(", ")}, so their saved copy was used.` : "";
      setMsg({ kind: "ok", text: `Published ${st.groups} group${st.groups === 1 ? "" : "s"}.${off}` });
      setInfo(await api.phoneSiteSettings());
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    } finally {
      setBusy(false);
    }
  }

  const st = info?.status;
  return (
    <div className="panel">
      <h2>Phone site (view-only)</h2>
      <p className="note">
        Once the Cloudflare details are filled in, the app publishes a read-only copy of every group to the phone site every 30
        minutes while it's open. The token only needs "Workers KV Storage: Edit".
      </p>
      <div className="row">
        <label className="field">
          <span>Cloudflare account id</span>
          <input value={accountId} onChange={(e) => setAccountId(e.target.value)} />
        </label>
        <label className="field">
          <span>KV namespace id</span>
          <input value={namespaceId} onChange={(e) => setNamespaceId(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>API token {info?.hasToken && <em className="muted">(saved in Keychain)</em>}</span>
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={info?.hasToken ? "Leave blank to keep it" : ""} />
      </label>
      {st?.lastPublished && <p className="note">Last published {new Date(st.lastPublished).toLocaleString()}.</p>}
      {st?.error && <div className="banner error">Last publish failed: {st.error}</div>}
      {msg && <div className={`banner ${msg.kind === "ok" ? "ok" : "error"}`}>{msg.text}</div>}
      {phoneMsg && <div className={`banner ${phoneMsg.kind === "ok" ? "ok" : "error"}`}>{phoneMsg.text}</div>}
      <div className="row end">
        <button onClick={exportPhone} disabled={!hasGroups}>
          Save to a folder instead…
        </button>
        <button className="primary" onClick={saveAndPublish} disabled={!hasGroups || busy || !accountId || !namespaceId}>
          {busy ? "Publishing…" : "Save and publish now"}
        </button>
      </div>
    </div>
  );
}
