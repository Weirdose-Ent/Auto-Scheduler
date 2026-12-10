import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group, platformName, ReauthItem } from "../api";

/** Requirement 11: warns 7 days before an account's sign-in runs out. */
export default function ReauthBanner({ group }: { group: Group }) {
  const [items, setItems] = useState<ReauthItem[]>([]);

  const load = () =>
    api
      .reauthStatus(group.id)
      .then((r) => setItems(r.filter((i) => i.status !== "ok")))
      .catch(() => setItems([]));

  useEffect(() => {
    load();
    const t = setInterval(load, 6 * 60 * 60 * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.id]);

  if (items.length === 0) return null;
  return (
    <div className="banner warn reauth">
      {items.map((i) => (
        <div key={i.accountId} className="row">
          <span>
            <strong>
              {platformName(i.platform)} · {i.name}
            </strong>{" "}
            {i.status === "expired"
              ? "needs signing in again in Postiz now. Posts to it will fail until then."
              : `needs signing in again in Postiz by ${i.due} (${i.daysLeft} day${i.daysLeft === 1 ? "" : "s"} left).`}
          </span>
          <button className="link" onClick={() => openUrl(group.server)}>
            Open Postiz
          </button>
          <button
            className="link"
            onClick={async () => {
              await api.markReconnected(group.id, i.accountId);
              load();
            }}
          >
            I've reconnected it
          </button>
        </div>
      ))}
    </div>
  );
}
