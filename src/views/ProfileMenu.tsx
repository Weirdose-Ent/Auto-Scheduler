import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, PolicyStatus } from "../api";
import { checkForUpdate, installAndRestart, useUpdate } from "../lib/updater";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "?").toUpperCase() + (parts[1]?.[0] ?? "").toUpperCase();
}

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Bottom-left profile button. Opens upwards with Settings and the policy record. */
export default function ProfileMenu({ settingsOpen, onSettings }: { settingsOpen: boolean; onSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const [showPolicies, setShowPolicies] = useState(false);
  const [status, setStatus] = useState<PolicyStatus | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.policyStatus().then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const name = status?.last?.name ?? "You";
  const { state: upd, version } = useUpdate();
  const updLine =
    upd.kind === "checking"
      ? "Checking…"
      : upd.kind === "downloading"
        ? `Downloading ${upd.version}${upd.percent !== null ? ` (${upd.percent}%)` : ""}…`
        : upd.kind === "ready"
          ? `Version ${upd.version} is ready. Click to restart.`
          : upd.kind === "latest"
            ? "You're on the latest version."
            : upd.kind === "error"
              ? upd.message
              : "Check for updates";

  return (
    <div className="profile" ref={ref}>
      {open && (
        <div className="profile-menu" role="menu">
          <button
            role="menuitem"
            className={settingsOpen ? "menu-item active" : "menu-item"}
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            Settings
          </button>
          <button
            role="menuitem"
            className="menu-item menu-stack"
            disabled={upd.kind === "checking" || upd.kind === "downloading"}
            onClick={() => (upd.kind === "ready" ? installAndRestart() : checkForUpdate({ quiet: false }))}
          >
            {upd.kind === "ready" ? "Restart to update" : "Updates"}
            <small className="menu-sub">
              {version ? `Version ${version} · ` : ""}
              {updLine}
            </small>
          </button>
          <button role="menuitem" className="menu-item" aria-expanded={showPolicies} onClick={() => setShowPolicies((v) => !v)}>
            Policies
            <span className={showPolicies ? "chev chev-up" : "chev chev-down"} aria-hidden>
              ›
            </span>
          </button>
          {showPolicies && status && (
            <div className="policy-history">
              {status.history.length === 0 && <p className="muted">Nothing accepted on this computer yet.</p>}
              {status.history.map((a, i) => (
                <div key={i} className="policy-row">
                  <div>
                    <strong>{a.name}</strong>
                    {a.version === status.version ? <span className="badge">Current</span> : <span className="badge old">Older version</span>}
                  </div>
                  <small>
                    Accepted {when(a.acceptedAt)} · version {a.version}
                  </small>
                </div>
              ))}
              <div className="policy-links">
                <button className="link" onClick={() => openUrl(status.privacyUrl)}>
                  Privacy Policy
                </button>
                <button className="link" onClick={() => openUrl(status.termsUrl)}>
                  Terms
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <button className={open ? "profile-button open" : "profile-button"} onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}>
        <span className="avatar">{initials(name)}</span>
        <span className="profile-name">{name}</span>
        <span className={open ? "chev chev-down" : "chev chev-up"} aria-hidden>
          ›
        </span>
      </button>
    </div>
  );
}
