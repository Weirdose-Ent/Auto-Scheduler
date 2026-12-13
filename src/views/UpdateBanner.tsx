import { useState } from "react";
import { installAndRestart, useUpdate } from "../lib/updater";

/** Shows only once a new version has finished downloading. One click restarts onto it. */
export default function UpdateBanner() {
  const { state } = useUpdate();
  const [later, setLater] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (state.kind !== "ready" || later === state.version) return null;
  return (
    <div className="banner ok row-between update-banner" role="status">
      <span>
        <strong>A new version is ready ({state.version}).</strong> Restart to start using it. Your posts and settings stay as they are.
      </span>
      <span className="update-actions">
        <button className="link" onClick={() => setLater(state.version)} disabled={busy}>
          Later
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await installAndRestart();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Restarting…" : "Restart now"}
        </button>
      </span>
    </div>
  );
}
