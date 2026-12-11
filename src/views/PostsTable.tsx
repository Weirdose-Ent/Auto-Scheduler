import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group, platformName, PostTable } from "../api";

const fmt = (n?: number) => (n == null ? "–" : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));

/** Per-post numbers saved on this computer (refreshed every few hours), sortable, with CSV export. */
export default function PostsTable({ group, days }: { group: Group; days: number }) {
  const [table, setTable] = useState<PostTable | null>(null);
  const [platform, setPlatform] = useState("");
  const [account, setAccount] = useState("");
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
    .filter((r) => (!platform || r.platform === platform) && (!account || r.accountId === account))
    .sort((a, b) => {
      const av = sortBy === "published" ? a.published : a.metrics[sortBy] ?? -1;
      const bv = sortBy === "published" ? b.published : b.metrics[sortBy] ?? -1;
      const c = av < bv ? -1 : av > bv ? 1 : 0;
      return desc ? -c : c;
    });
  const accounts = [
    ...new Map(
      (table?.rows ?? []).filter((r) => !platform || r.platform === platform).map((r) => [r.accountId, r.accountName] as const),
    ),
  ];
  const viewKey = table?.labels.find((l) => /^views?$/i.test(l)) ?? table?.labels.find((l) => /view|impression/i.test(l));
  const best = viewKey ? bestTimes(rows, viewKey) : [];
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
        <select
          value={platform}
          onChange={(e) => {
            setPlatform(e.target.value);
            setAccount("");
          }}
          style={{ width: "auto" }}
        >
          <option value="">All platforms</option>
          {platforms.map((p) => (
            <option key={p} value={p}>
              {platformName(p)}
            </option>
          ))}
        </select>
        <select value={account} onChange={(e) => setAccount(e.target.value)} style={{ width: "auto" }}>
          <option value="">All accounts</option>
          {accounts.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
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
        <>
        {!table!.labels.includes("Hook score") && (
          <p className="note">
            Hook score: not enough data yet. It needs skip-rate numbers for at least 5 shorts on an account (add a Meta token in
            Settings for Instagram).
          </p>
        )}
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
        </>
      )}
      {rows.length > 0 && (
        <div className="best-times">
          <h3>Best times to post</h3>
          {best.length === 0 ? (
            <p className="muted">Needs at least {MIN_POSTS} posts with views in the filter above. Shown in this computer's time zone.</p>
          ) : (
            <>
              <p className="muted">Average {viewKey?.toLowerCase()} by the hour a post went out, from {best.reduce((n, b) => n + b.posts, 0)} posts. Your time zone.</p>
              <ol>
                {best.slice(0, 5).map((b) => (
                  <li key={b.hour}>
                    <strong>{label(b.hour)}</strong> · {fmt(Math.round(b.avg))} on average ({b.posts} post{b.posts === 1 ? "" : "s"})
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const MIN_POSTS = 5;

function label(hour: number) {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  const end = new Date(d.getTime() + 3600_000);
  const t = (x: Date) => x.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${t(d)}–${t(end)}`;
}

/** Hours of the day ranked by average views. Only within the current filter (one group). */
function bestTimes(rows: { published: string; metrics: Record<string, number> }[], key: string) {
  const withViews = rows.filter((r) => typeof r.metrics[key] === "number");
  if (withViews.length < MIN_POSTS) return [];
  const byHour = new Map<number, { sum: number; posts: number }>();
  for (const r of withViews) {
    const h = new Date(r.published).getHours();
    const cur = byHour.get(h) ?? { sum: 0, posts: 0 };
    cur.sum += r.metrics[key];
    cur.posts += 1;
    byHour.set(h, cur);
  }
  return [...byHour.entries()]
    .map(([hour, v]) => ({ hour, avg: v.sum / v.posts, posts: v.posts }))
    .sort((a, b) => b.avg - a.avg);
}
