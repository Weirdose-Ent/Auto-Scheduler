import { useMemo, useState } from "react";
import { platformKey, platformName, Snapshot } from "../snapshot";
import { ago, num, shortDate } from "../format";

type Sort = "hook-desc" | "hook-asc" | "views" | "recent";

export default function AnalyticsView({ snap }: { snap: Snapshot }) {
  const [sort, setSort] = useState<Sort>("hook-desc");
  const accounts = useMemo(() => new Map(snap.accounts.map((a) => [a.id, a])), [snap]);
  const a = snap.analytics;

  const shorts = [...a.shorts].sort((x, y) => {
    if (sort === "views") return (y.views ?? -1) - (x.views ?? -1);
    if (sort === "recent") return y.publishedAt.localeCompare(x.publishedAt);
    // Shorts without a score always go last.
    const xs = x.hookScore ?? null, ys = y.hookScore ?? null;
    if (xs === null || ys === null) return xs === null ? (ys === null ? 0 : 1) : -1;
    return sort === "hook-desc" ? ys - xs : xs - ys;
  });

  if (a.accounts.length === 0 && a.shorts.length === 0)
    return (
      <section>
        <h1>Analytics</h1>
        <div className="empty">No analytics yet. They appear after the desktop app's next analytics refresh.</div>
      </section>
    );

  return (
    <section>
      <h1>Analytics</h1>
      {a.refreshedAt && <p className="muted">Numbers from {ago(a.refreshedAt)}, not live.</p>}

      <div className="stat-grid">
        {a.accounts.map((s) => {
          const acct = accounts.get(s.accountId);
          const pk = platformKey(acct?.platform);
          return (
            <div key={s.accountId} className="card stat">
              <div className="post-top">
                <span className={`chip ${pk}`}>{platformName(pk)}</span>
              </div>
              <div className="acct">{acct?.name ?? "Unknown account"}</div>
              <dl>
                <div><dt>Followers</dt><dd>{num(s.followers)}</dd></div>
                <div><dt>Views (7 days)</dt><dd>{num(s.views7d)}</dd></div>
                <div><dt>Engagement</dt><dd>{s.engagementRate == null ? "–" : `${s.engagementRate.toFixed(1)}%`}</dd></div>
                <div><dt>Avg hook score</dt><dd>{hookText(pk, s.hookScoreAvg)}</dd></div>
              </dl>
            </div>
          );
        })}
      </div>

      <div className="section-head">
        <h2>Shorts</h2>
        <label className="sort">
          <span className="sr-only">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="hook-desc">Best hooks first</option>
            <option value="hook-asc">Weakest hooks first</option>
            <option value="views">Most views</option>
            <option value="recent">Newest</option>
          </select>
        </label>
      </div>
      <p className="note">Hook scores compare a short with the same account's past shorts. They can't be compared across platforms.</p>
      {shorts.map((s, i) => {
        const acct = accounts.get(s.accountId);
        const pk = platformKey(acct?.platform);
        return (
          <article key={s.postId ?? i} className="card short">
            <HookBadge platform={pk} score={s.hookScore} />
            <div className="short-body">
              <div className="todo-title">{s.title}</div>
              <div className="todo-meta">
                <span className={`chip ${pk}`}>{platformName(pk)}</span>
                <span>{shortDate(s.publishedAt)}</span>
                <span>{num(s.views)} views</span>
                <span>{num(s.likes)} likes</span>
              </div>
              {s.url && <a className="small-link" href={s.url} target="_blank" rel="noopener noreferrer">Open</a>}
            </div>
          </article>
        );
      })}
    </section>
  );
}

function hookText(platform: string, score?: number | null) {
  if (platform === "facebook") return "n/a";
  return score == null ? "Not yet" : String(Math.round(score));
}

function HookBadge({ platform, score }: { platform: string; score?: number | null }) {
  if (platform === "facebook") return <div className="hook none" title="Facebook doesn't share skip data">n/a</div>;
  if (score == null) return <div className="hook none" title="Not enough data yet">…</div>;
  const band = score >= 70 ? "good" : score >= 40 ? "mid" : "low";
  return (
    <div className={`hook ${band}`} title="Hook score">
      {Math.round(score)}
    </div>
  );
}
