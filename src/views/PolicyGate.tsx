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

  return (
    <div className="policy-gate">
      <div className="card">
        <h2>{changed ? "Our policies have changed" : "Before you start"}</h2>
        <p>
          Auto Scheduler is for the Weirdose team and the accounts we manage. Please read both pages, then tick the box
          to carry on.
        </p>
        {status && (
          <ul>
            <li>
              <button className="link" onClick={() => openUrl(status.privacyUrl)}>
                Privacy Policy
              </button>
            </li>
            <li>
              <button className="link" onClick={() => openUrl(status.termsUrl)}>
                Terms
              </button>
            </li>
          </ul>
        )}
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="First and last name" />
        </label>
        <label className="tick">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          I have read and accept the Privacy Policy and Terms
        </label>
        {error && <p className="error-text">{error}</p>}
        <button className="primary" disabled={!status || !ticked || !name.trim() || busy} onClick={accept}>
          Continue
        </button>
        {status && <small className="muted">Version {status.version}</small>}
      </div>
    </div>
  );
}
