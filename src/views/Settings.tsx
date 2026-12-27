import { localServer, setLocalServer } from "../lib/newPost";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { api, Group, PhoneSiteInfo } from "../api";
import { ask } from "../lib/ask";
import TopBar from "./TopBar";
import { applyShortcut, SHORTCUT_LABEL, shortcutWanted } from "../lib/shortcut";
import { applyTheme, ThemeChoice, themeChoice } from "../lib/theme";
import { play, setSoundsOn, soundsOn } from "../lib/sounds";
import { ShortsSetup } from "./Shorts";
import HowItWorks from "./HowItWorks";
import { HostedPanel, HostOrJoin, useHostedUrl } from "./Hosted";
import TeamSettings from "./TeamSettings";
import CalendarLink from "./CalendarLink";
import NotificationsSettings from "./NotificationsSettings";
import PlatformAccess from "./PlatformAccess";

export type SettingsArea = "groups" | "team" | "shorts" | "notifications" | "themes" | "help";

function ThemesAccess() {
  const [autostart, setAutostart] = useState(false);
  const [shortcut, setShortcut] = useState(shortcutWanted());
  const [msg, setMsg] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeChoice>(themeChoice());
  const [sounds, setSounds] = useState(soundsOn());

  useEffect(() => {
    isEnabled().then(setAutostart).catch(() => setAutostart(false));
  }, []);

  return (
    <div className="panel">
      <h2>Themes &amp; accessibility</h2>
      <div className="appearance">
        <span>Appearance</span>
        <div className="segmented" role="radiogroup" aria-label="Appearance">
          {(
            [
              ["light", "Light"],
              ["dark", "Dark"],
              ["system", "Match computer"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              role="radio"
              aria-checked={theme === v}
              className={theme === v ? "on" : ""}
              onClick={() => {
                setTheme(v);
                applyTheme(v);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <label className="check" data-sound="none">
        <input
          type="checkbox"
          checked={sounds}
          onChange={(e) => {
            const on = e.target.checked;
            setSoundsOn(on);
            setSounds(on);
            if (on) play("tick");
          }}
        />
        Little click sounds when you tap things
      </label>
      <h3>Opening the app</h3>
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
      <p className="note">Closing the window keeps Daily Dose in the menu bar / system tray. Use Quit from its icon to close it fully.</p>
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
  initialArea = "groups",
}: {
  groups: Group[];
  activeId: string | null;
  onChanged: () => void;
  initialArea?: SettingsArea;
}) {
  const [editing, setEditing] = useState<Group>(blank);
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  // false until the saved login has been read, so it never says "not connected" by mistake
  const [known, setKnown] = useState(false);
  const [calPass, setCalPass] = useState("");
  const [hasCalPass, setHasCalPass] = useState(false);
  const [metaToken, setMetaToken] = useState("");
  const [hasMeta, setHasMeta] = useState(false);
  const [sharedWith, setSharedWith] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [phoneMsg, setPhoneMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [area, setArea] = useState<SettingsArea>(initialArea);
  useEffect(() => setArea(initialArea), [initialArea]);
  const [adding, setAdding] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [manual, setManual] = useState(false);

  useEffect(() => {
    if (!editing.id) {
      setHasKey(false);
      setHasCalPass(false);
      setHasMeta(false);
      setSharedWith([]);
      return;
    }
    api
      .getGroup(editing.id)
      .then((g) => {
        setHasKey(g.hasApiKey);
        setHasCalPass(g.hasCalendarPassword);
        setHasMeta(g.hasMetaToken);
        setSharedWith(g.sharesWorkspaceWith ?? []);
      })
      .catch(() => setHasKey(false))
      .finally(() => setKnown(true));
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
    if (!(await ask({ title: `Remove "${editing.name}" from this computer?`, body: "Nothing is deleted in Postiz.", yes: "Remove", danger: true }))) return;
    await api.deleteGroup(editing.id);
    setEditing(blank);
    onChanged();
  }

  // Open the active group straight away instead of an empty "New group" form.
  useEffect(() => {
    if (!editing.id && !adding) {
      const g = groups.find((x) => x.id === activeId) ?? groups[0];
      if (g) edit(g);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, activeId]);

  const hostedUrl = useHostedUrl();
  const hosted = !!editing.id && !!hostedUrl && editing.server === hostedUrl;
  // Nothing is shown until it's clear which kind of group this is, so the other kind never flashes up.
  const unsure = hostedUrl === undefined || (!!hostedUrl && !editing.id);

  const calendarOn = !!editing.calendarUser?.trim() && hasCalPass;

  return (
    <section>
      <TopBar title="Settings">
          <div className="segmented" role="tablist">
            {(["groups", "team", "shorts", "notifications", "themes", "help"] as const).map((a) => (
              <button key={a} role="tab" aria-selected={area === a} className={area === a ? "on" : ""} onClick={() => setArea(a)}>
                {a === "groups" ? "Groups" : a === "team" ? "Team & projects" : a === "shorts" ? "Shorts" : a === "notifications" ? "Notifications" : a === "themes" ? "Themes & accessibility" : "How it works"}
              </button>
            ))}
          </div>
      </TopBar>

      {area === "themes" && <ThemesAccess />}
      {area === "notifications" && <NotificationsSettings />}
      {area === "help" && <HowItWorks group={groups.find((g) => g.id === activeId) ?? groups[0] ?? null} />}
      {area === "team" && <TeamSettings group={groups.find((g) => g.id === activeId) ?? groups[0] ?? null} />}
      {area === "shorts" && <ShortsSetup group={groups.find((g) => g.id === activeId) ?? groups[0] ?? null} />}

      {area === "groups" && hostedUrl && ((groups.length === 0 && !manual) || adding) && (
        <HostOrJoin
          first={groups.length === 0}
          onDone={() => {
            setAdding(false);
            onChanged();
          }}
          onCancel={groups.length ? () => setAdding(false) : undefined}
        />
      )}
      {/* undefined while asking, so the wrong welcome screen never flashes up */}
      {area === "groups" && hostedUrl === null && ((groups.length === 0 && !manual) || adding) && (
        <JoinGroup
          first={groups.length === 0}
          onJoined={() => {
            setAdding(false);
            onChanged();
          }}
          onManual={() => {
            setAdding(false);
            setManual(true);
            edit(blank);
            setShowAdvanced(true);
          }}
          onCancel={groups.length ? () => setAdding(false) : undefined}
        />
      )}

      {area === "groups" && (groups.length > 0 || manual) && !adding && (
        <>
          <div className="accounts tabs">
            {groups.map((g) => (
              <button key={g.id} className={editing.id === g.id ? "acct-pill on" : "acct-pill"} onClick={() => edit(g)}>
                {g.name}
              </button>
            ))}
            <button className="acct-pill" onClick={() => setAdding(true)}>
              + Add a group
            </button>
          </div>

          {hosted && <HostedPanel key={editing.id} group={editing} onRemove={remove} />}
          {!hosted && !unsure && <div className="panel">
            <label className="field">
              <span>Group name</span>
              <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Weirdose" />
            </label>

            <div className="status-list" style={{ visibility: known || !editing.id ? undefined : "hidden" }}>
              <div>
                <span className={hasKey ? "dot ok" : "dot"} /> {hasKey ? "Connected to Postiz" : "Not connected to Postiz yet"}
                {hasKey && editing.id && (
                  <button className="link" onClick={test}>
                    Check
                  </button>
                )}
              </div>
              <div>
                <span className={calendarOn ? "dot ok" : "dot"} />{" "}
                {calendarOn ? `Shared To-Do list and Timeline on (signed in as ${editing.calendarUser})` : "Shared To-Do list and Timeline off: this computer only"}
              </div>
            </div>

            {sharedWith.length > 0 && (
              <div className="banner error">
                This group uses the same Postiz workspace as {sharedWith.join(", ")}. Anyone with this group's key could see
                that group's posts too. Give each group its own Postiz workspace and API key (Postiz → Settings → Public API).
              </div>
            )}

            {editing.id && hasKey && <InviteBox groupId={editing.id} groupName={editing.name} />}

            <details className="advanced" open={showAdvanced} onToggle={(e) => setShowAdvanced((e.target as HTMLDetailsElement).open)}>
              <summary>Advanced</summary>
              <label className="field">
                <span>Postiz address</span>
                <input value={editing.server} onChange={(e) => setEditing({ ...editing, server: e.target.value })} />
              </label>
              <label className="field">
                <span>For files over 99 MB, if Postiz runs on this computer (optional)</span>
                <input defaultValue={localServer()} onChange={(e) => setLocalServer(e.target.value)} placeholder="http://localhost:4007" />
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
                <span>Postiz API key {hasKey && <em className="muted">(saved)</em>}</span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={hasKey ? "Leave blank to keep the saved key" : "Postiz → Settings → Public API"}
                />
              </label>
              <label className="field">
                <span>Shared calendar address</span>
                <input
                  value={editing.calendarUrl ?? ""}
                  onChange={(e) => setEditing({ ...editing, calendarUrl: e.target.value })}
                  placeholder={DEFAULT_CALENDAR}
                />
              </label>
              <div className="row">
                <label className="field">
                  <span>Calendar username</span>
                  <input value={editing.calendarUser ?? ""} onChange={(e) => setEditing({ ...editing, calendarUser: e.target.value })} />
                </label>
                <label className="field">
                  <span>Calendar password {hasCalPass && <em className="muted">(saved)</em>}</span>
                  <input type="password" value={calPass} onChange={(e) => setCalPass(e.target.value)} placeholder={hasCalPass ? "Leave blank to keep it" : ""} />
                </label>
              </div>
              <label className="field">
                <span>Meta access token for Instagram skip rate {hasMeta && <em className="muted">(saved)</em>}</span>
                <input
                  type="password"
                  value={metaToken}
                  onChange={(e) => setMetaToken(e.target.value)}
                  placeholder={hasMeta ? "Leave blank to keep it" : "Optional: adds skip rate and hook scores"}
                />
              </label>
              <p className="note">Keys and passwords are kept in this computer's Keychain / Credential Manager, never in a file.</p>
            </details>

            {msg && <div className={`banner ${msg.kind === "ok" ? "ok" : "error"}`}>{msg.text}</div>}
            <div className="row end">
              {editing.id && (
                <button className="danger" onClick={remove}>
                  Remove from this computer
                </button>
              )}
              <button className="primary" onClick={save}>
                Save
              </button>
            </div>
          </div>}

          {editing.id && hasKey && !hosted && <CalendarLink group={editing} />}
          {editing.id && <PlatformAccess group={editing} />}

          {/* Only the team who run the phone site need this, so it stays closed. */}
          {!hosted && !unsure && <details className="advanced team-only">
            <summary>Phone site · team only</summary>
            <PhoneSite hasGroups={groups.length > 0} exportPhone={exportPhone} phoneMsg={phoneMsg} />
          </details>}
        </>
      )}
    </section>
  );
}

/** Join a group with the code and passcode a teammate sent. */
function JoinGroup({
  first,
  onJoined,
  onManual,
  onCancel,
}: {
  first: boolean;
  onJoined: () => void;
  onManual: () => void;
  onCancel?: () => void;
}) {
  const [code, setCode] = useState("");
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      await api.acceptInvite(code, passcode);
      onJoined();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel join">
      <h2>{first ? "Welcome to Daily Dose" : "Add a group"}</h2>
      <p className="muted">Paste the invite code and passcode you were sent. Everything else is set up for you.</p>
      <label className="field">
        <span>Invite code</span>
        <textarea rows={3} value={code} onChange={(e) => setCode(e.target.value)} placeholder="AS1-…" />
      </label>
      <label className="field">
        <span>Passcode</span>
        <input value={passcode} onChange={(e) => setPasscode(e.target.value)} placeholder="XXXX-XXXX-XXXX" />
      </label>
      {error && <div className="banner error">{error}</div>}
      <div className="row end">
        <button className="link" onClick={onManual}>
          Set up a group myself instead
        </button>
        {onCancel && <button onClick={onCancel}>Cancel</button>}
        <button className="primary" onClick={join} disabled={busy || !code.trim() || !passcode.trim()}>
          {busy ? "Joining…" : "Join group"}
        </button>
      </div>
    </div>
  );
}

/** Makes an invite for a teammate: a code and a passcode to send separately. */
function InviteBox({ groupId, groupName }: { groupId: string; groupName: string }) {
  const [open, setOpen] = useState(false);
  const [calUser, setCalUser] = useState("");
  const [calPass, setCalPass] = useState("");
  const [invite, setInvite] = useState<{ code: string; passcode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  async function make() {
    setBusy(true);
    setError(null);
    try {
      setInvite(await api.createInvite(groupId, calUser || undefined, calPass || undefined));
      setCalPass("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const copy = async (what: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
  };

  if (!open)
    return (
      <div className="row">
        <button onClick={() => setOpen(true)}>Invite someone to {groupName}</button>
      </div>
    );
  return (
    <fieldset className="platform">
      <legend>Invite someone</legend>
      {!invite ? (
        <>
          <p className="note">
            Optional: their own shared-calendar login (made with radicale-add-user on the PC), so their To-Do list and Timeline
            sync too.
          </p>
          <div className="row">
            <label className="field">
              <span>Their calendar username</span>
              <input value={calUser} onChange={(e) => setCalUser(e.target.value)} />
            </label>
            <label className="field">
              <span>Their calendar password</span>
              <input type="password" value={calPass} onChange={(e) => setCalPass(e.target.value)} />
            </label>
          </div>
          {error && <div className="banner error">{error}</div>}
          <div className="row end">
            <button onClick={() => setOpen(false)}>Cancel</button>
            <button className="primary" onClick={make} disabled={busy}>
              {busy ? "Making invite…" : "Make invite"}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="note">
            Send the code and the passcode <strong>separately</strong>, e.g. the code by email and the passcode by text. They paste
            both into Settings → Add a group. The code holds this group's Postiz key, so treat it like a password.
          </p>
          <label className="field">
            <span>Invite code</span>
            <textarea readOnly rows={3} value={invite.code} onFocus={(e) => e.target.select()} />
          </label>
          <div className="row">
            <button onClick={() => copy("code", invite.code)}>{copied === "code" ? "Code copied" : "Copy code"}</button>
            <span className="passcode">{invite.passcode}</span>
            <button onClick={() => copy("pass", invite.passcode)}>{copied === "pass" ? "Passcode copied" : "Copy passcode"}</button>
          </div>
          <div className="row end">
            <button
              onClick={() => {
                setInvite(null);
                setOpen(false);
                setCalUser("");
                setCopied(null);
              }}
            >
              Done
            </button>
          </div>
        </>
      )}
    </fieldset>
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
    <div className="phone-site">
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
