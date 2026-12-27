import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Account, api, Group, HostedGroup } from "../api";
import { ask } from "../lib/ask";

const PLATFORMS = [
  { id: "instagram", label: "Instagram" },
  { id: "tiktok", label: "TikTok" },
  { id: "facebook", label: "Facebook" },
  { id: "youtube", label: "YouTube" },
];

let known: string | null | undefined;
/** The hosted service's address; null when this build has none, undefined while asking. */
export function useHostedUrl() {
  const [url, setUrl] = useState(known);
  useEffect(() => {
    if (known !== undefined) return;
    api
      .hostedUrl()
      .catch(() => null)
      .then((u) => setUrl((known = u)));
  }, []);
  return url;
}

/** First screen for customers: start a group, or join one with a code. */
export function HostOrJoin({ first, onDone, onCancel }: { first: boolean; onDone: () => void; onCancel?: () => void }) {
  const [mode, setMode] = useState<"host" | "join">("join");
  const [code, setCode] = useState("");
  const [groupName, setGroupName] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hosting = mode === "host";
  const ready = code.trim() && name.trim() && (!hosting || (groupName.trim() && email.trim()));

  async function go() {
    setBusy(true);
    setError(null);
    try {
      if (hosting) await api.hostedHost(code, groupName, name, email);
      else await api.hostedJoin(code, name);
      onDone();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const pick = (m: "host" | "join") => {
    setMode(m);
    setCode("");
    setError(null);
  };

  return (
    <form
      className="panel join"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) go();
      }}
    >
      <h2>{first ? "Welcome to Daily Dose" : "Add a group"}</h2>
      <div className="segmented" role="tablist" aria-label="Join or host">
        <button type="button" role="tab" aria-selected={!hosting} className={hosting ? "" : "on"} onClick={() => pick("join")}>
          Join a group
        </button>
        <button type="button" role="tab" aria-selected={hosting} className={hosting ? "on" : ""} onClick={() => pick("host")}>
          Host a group
        </button>
      </div>
      <p className="muted">
        {hosting
          ? "Start a group for your team. You connect the accounts and invite people."
          : "Someone on your team already hosts a group? Enter the invite they sent you."}
      </p>
      <label className="field">
        <span>{hosting ? "Host code" : "Invite code"}</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder={`${hosting ? "HOST" : "JOIN"}-XXXX-XXXX-XXXX-XXXX`} autoComplete="off" spellCheck={false} />
      </label>
      {hosting && (
        <label className="field">
          <span>Group name</span>
          <input value={groupName} onChange={(e) => setGroupName(e.target.value)} maxLength={60} placeholder="Your brand or team" />
        </label>
      )}
      <label className="field">
        <span>Your name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" />
      </label>
      {hosting && (
        <label className="field">
          <span>Your email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="email" />
        </label>
      )}
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      <div className="row end">
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="primary" disabled={busy || !ready}>
          {busy ? (hosting ? "Creating…" : "Joining…") : hosting ? "Create group" : "Join group"}
        </button>
      </div>
    </form>
  );
}

/** Settings for a hosted group: its accounts and its people. */
export function HostedPanel({ group, onRemove }: { group: Group; onRemove: () => void }) {
  const [info, setInfo] = useState<HostedGroup | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [i, a] = await Promise.all([api.hostedGroup(group.id), api.listAccounts(group.id)]);
      setInfo(i);
      setAccounts(a.data);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [group.id]);

  useEffect(() => {
    load();
    // They connect an account in the browser, so look again when they come back.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const connect = (platform: string) =>
    run(async () => {
      await openUrl(await api.hostedConnect(group.id, platform));
      setWaiting(true);
    });
  const makeInvite = () =>
    run(async () => {
      setCopied(false);
      setInvite(await api.hostedInvite(group.id));
    });
  async function removePerson(id: string, name: string) {
    if (!(await ask({ title: `Remove ${name} from ${group.name}?`, body: "They lose access straight away. Posts and To-Dos they made stay.", yes: "Remove", danger: true }))) return;
    await run(async () => {
      await api.hostedRemovePerson(group.id, id);
      await load();
    });
  }

  const owner = info?.me.role === "owner";
  return (
    <div className="panel">
      <h2>{group.name}</h2>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      <h3>Accounts</h3>
      {accounts && !accounts.length && <p className="muted">{owner ? "Connect an account to start scheduling." : "The group's owner hasn't connected an account yet."}</p>}
      {!!accounts?.length && (
        <ul className="hosted-list">
          {accounts.map((a) => (
            <li key={a.id}>
              <span>{a.name}</span>
              <span className="muted">{PLATFORMS.find((p) => a.identifier.startsWith(p.id))?.label ?? a.identifier}</span>
            </li>
          ))}
        </ul>
      )}
      {owner && (
        <div className="row hosted-connect">
          {PLATFORMS.map((p) => (
            <button key={p.id} disabled={busy} onClick={() => connect(p.id)}>
              Connect {p.label}
            </button>
          ))}
        </div>
      )}
      {waiting && <p className="note">Finish signing in on the page that opened in your browser, then come back here.</p>}

      <h3>People</h3>
      <ul className="hosted-list">
        {info?.people.map((p) => (
          <li key={p.id}>
            <span>
              {p.name}
              {p.id === info.me.id && " (you)"}
            </span>
            {p.role === "owner" ? (
              <span className="muted">Owner</span>
            ) : owner ? (
              <button className="link" disabled={busy} aria-label={`Remove ${p.name}`} onClick={() => removePerson(p.id, p.name)}>
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {owner &&
        (invite ? (
          <>
            <p className="note">Send this to one person. It works once, for 7 days. They choose Join a group in Daily Dose.</p>
            <div className="row">
              <span className="passcode">{invite}</span>
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(invite);
                  setCopied(true);
                }}
              >
                {copied ? "Copied" : "Copy"}
              </button>
              <button className="link" disabled={busy} onClick={makeInvite}>
                Make another
              </button>
            </div>
          </>
        ) : (
          <div className="row">
            <button disabled={busy} onClick={makeInvite}>
              Invite someone
            </button>
          </div>
        ))}
      <div className="row end">
        <button className="danger" onClick={onRemove}>
          Remove from this computer
        </button>
      </div>
    </div>
  );
}
