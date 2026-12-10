import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group, platformName, PostTable } from "../api";

const fmt = (n?: number) => (n == null ? "–" : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));

/** Per-post numbers saved on this computer (refreshed every few hours), sortable, with CSV export. */
export default function PostsTable({ group, days }: { group: Group; days: number }) {
  const [table, setTable] = useState<PostTable | null>(null);
  const [platform, setPlatform] = useState("");
  const [sortBy, setSortBy] = useState<string>("published");
  const [desc, setDesc] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setTable(await api.postMetricsTable(group.id, days));
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    }
  }, [group.id, days]);

  useEffect(() => {
    load();
  }, [load]);

  async function refresh() {
    setBusy("Refreshing…");
    setMsg(null);
    try {
      const r = await api.refreshAnalytics(group.id);
      await load();
      if (r.problems.length) setMsg({ kind: "warn", text: `Some numbers couldn't be fetched: ${r.problems.slice(0, 3).join("; ")}` });
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function exportCsv() {
    const path = await save({ defaultPath: `${group.name} posts ${days} days.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    try {
      const n = await api.exportPostsCsv(group.id, days, path);
      setMsg({ kind: "ok", text: `Saved ${n} posts to ${path}` });
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    }
  }

  const rows = (table?.rows ?? [])
    .filter((r) => !platform || r.platform === platform)
    .sort((a, b) => {
      const av = sortBy === "published" ? a.published : a.metrics[sortBy] ?? -1;
      const bv = sortBy === "published" ? b.published : b.metrics[sortBy] ?? -1;
      const c = av < bv ? -1 : av > bv ? 1 : 0;
      return desc ? -c : c;
    });
  const platforms = [...new Set((table?.rows ?? []).map((r) => r.platform).filter(Boolean))] as string[];
  const sort = (key: string) => {
    if (sortBy === key) setDesc(!desc);
    else {
      setSortBy(key);
      setDesc(true);
    }
  };
  const arrow = (key: string) => (sortBy === key ? (desc ? " ▼" : " ▲") : "");

  return (
    <div>
      <div className="row table-tools">
        <select value={platform} onChange={(e) => setPlatform(e.target.value)} style={{ width: "auto" }}>
          <option value="">All platforms</option>
          {platforms.map((p) => (
            <option key={p} value={p}>
              {platformName(p)}
            </option>
          ))}
        </select>
        <span className="muted">
          {table?.refreshedAt ? `Updated ${new Date(table.refreshedAt).toLocaleString()}` : "Not refreshed yet"} · refreshes every 6 hours
          while the app is open
        </span>
        <button onClick={refresh} disabled={!!busy}>
          {busy ?? "Refresh now"}
        </button>
        <button onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </button>
      </div>
      {msg && <div className={`banner ${msg.kind}`}>{msg.text}</div>}
      {rows.length === 0 ? (
        <div className="empty">
          <h2>No posted shorts yet</h2>
          <p>Posts published through Postiz in the last {days} days show here after a refresh.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th onClick={() => sort("published")}>Posted{arrow("published")}</th>
                <th>Account</th>
                <th>Caption</th>
                {table!.labels.map((l) => (
                  <th key={l} className="num" onClick={() => sort(l)}>
                    {l}
                    {arrow(l)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.postId}>
                  <td>{new Date(r.published).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</td>
                  <td>
                    <span className="chip">{platformName(r.platform ?? undefined)}</span> {r.accountName}
                  </td>
                  <td className="cap">
                    {r.url ? (
                      <button className="link" onClick={() => openUrl(r.url!)}>
                        {r.caption.replace(/<[^>]+>/g, "").slice(0, 70) || "Open post"}
                      </button>
                    ) : (
                      r.caption.replace(/<[^>]+>/g, "").slice(0, 70)
                    )}
                  </td>
                  {table!.labels.map((l) => (
                    <td key={l} className="num">
                      {fmt(r.metrics[l])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
