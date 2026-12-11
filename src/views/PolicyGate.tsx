import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, PolicyStatus } from "../api";

/** Shown before anything else until this computer's user accepts the current Privacy Policy and Terms. */
export default function PolicyGate({ onAccepted }: { onAccepted: () => void }) {
  const [status, setStatus] = useState<PolicyStatus | null>(null);
  const [name, setName] = useState("");
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .policyStatus()
      .then((s) => {
        setStatus(s);
        if (s.last?.name) setName(s.last.name);
      })
      .catch((e) => setError(String(e)));
  }, []);

  const accept = async () => {
    if (!status) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api.acceptPolicy(name, status.version);
      if (s.accepted) onAccepted();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const changed = status?.last && !status.accepted;

  const arrow = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M7 17 17 7M9 7h8v8" />
    </svg>
  );

  return (
    <div className="policy-gate">
      <div className="card">
        <div className="mark" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 3 5 6v6c0 4.2 3 7.6 7 9 4-1.4 7-4.8 7-9V6l-7-3Z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
        </div>
        <h2>{changed ? "Our policies have been updated" : "Before you start"}</h2>
        <p className="lede">
          {changed
            ? "Please have a quick look at what changed, then confirm to carry on."
            : "This app is for the Weirdose team and the accounts we manage. Have a quick read of these two pages, then confirm below."}
        </p>
        <div className="policy-docs">
          <button className="policy-doc" disabled={!status} onClick={() => status && openUrl(status.privacyUrl)}>
            <span>
              <strong>Privacy Policy</strong>
              <small>What we keep, where it's stored, and who can see it</small>
            </span>
            {arrow}
          </button>
          <button className="policy-doc" disabled={!status} onClick={() => status && openUrl(status.termsUrl)}>
            <span>
              <strong>Terms</strong>
              <small>How the app and our connected accounts may be used</small>
            </span>
            {arrow}
          </button>
        </div>
        <label className="field-label">
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="First and last name" autoComplete="name" />
        </label>
        <label className="tick">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>I've read and agree to the Privacy Policy and Terms</span>
        </label>
        {error && <p className="error-text">{error}</p>}
        <button className="primary" disabled={!status || !ticked || !name.trim() || busy} onClick={accept} data-sound="confirm">
          {busy ? "Saving…" : "Agree and continue"}
        </button>
        {status && <p className="foot">Policy version {status.version} · You'll only be asked again if it changes</p>}
      </div>
    </div>
  );
}
