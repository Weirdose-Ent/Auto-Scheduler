import { useEffect, useState } from "react";
import { api, Account, AnalyticsSeries, Group, platformName } from "../api";
import PostsTable from "./PostsTable";

const RANGES = [7, 30, 90];

const num = (v: string | number) => (typeof v === "number" ? v : Number(v) || 0);
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });

/** Running counts (followers) read as the latest value; everything else is summed over the period. */
function headline(s: AnalyticsSeries) {
  const values = s.data.map((d) => num(d.total));
  if (values.length === 0) return { value: 0, note: "no data" };
  if (/follower|subscriber|fans/i.test(s.label)) return { value: values[values.length - 1], note: "latest" };
  return { value: values.reduce((a, b) => a + b, 0), note: "in period" };
}

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const w = 160;
  const h = 36;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - min) / span) * (h - 4)}`).join(" ");
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function Analytics({ group }: { group: Group }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [days, setDays] = useState(30);
  const [series, setSeries] = useState<AnalyticsSeries[]>([]);
  const [offline, setOffline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"accounts" | "posts">("accounts");

  useEffect(() => {
    const apply = (r: { data: Account[] }) => {
      const list = r.data.filter((a) => !a.disabled);
      if (!list.length) return;
      setAccounts(list);
      setAccountId((cur) => cur ?? list[0]?.id ?? null);
    };
    api.listAccounts(group.id, true).then(apply).catch(() => {});
    api
      .listAccounts(group.id)
      .then(apply)
      .catch((e) => setError(String(e)));
  }, [group.id]);

  useEffect(() => {
    if (!accountId) return;
    setError(null);
    let fresh = false;
    // Saved numbers first (instant); the spinner only shows if there are none yet.
    api
      .accountAnalytics(group.id, accountId, days, true)
      .then((r) => {
        if (fresh) return;
        const saved = Array.isArray(r.data) ? r.data : [];
        setSeries(saved);
        setLoading(saved.length === 0);
      })
      .catch(() => setLoading(true));
    api
      .accountAnalytics(group.id, accountId, days)
      .then((r) => {
        fresh = true;
        setSeries(Array.isArray(r.data) ? r.data : []);
        setOffline(r.offline ? r.error ?? "Postiz is offline" : null);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [group.id, accountId, days]);

  const account = accounts.find((a) => a.id === accountId);

  return (
    <section>
      <header className="view-head">
        <div>
          <h1>Analytics</h1>
          <p className="muted">{group.name}</p>
        </div>
        <div className="row">
          <button className={tab === "accounts" ? "primary" : ""} onClick={() => setTab("accounts")}>
            Accounts
          </button>
          <button className={tab === "posts" ? "primary" : ""} onClick={() => setTab("posts")}>
            Posts
          </button>
          <span className="divider" />
          {RANGES.map((d) => (
            <button key={d} className={d === days ? "primary" : ""} onClick={() => setDays(d)}>
              {d} days
            </button>
          ))}
        </div>
      </header>

      {tab === "posts" && <PostsTable group={group} days={days} />}
      {tab === "accounts" && (
      <>
      <div className="accounts tabs">
        {accounts.map((a) => (
          <button key={a.id} className={a.id === accountId ? "acct-pill on" : "acct-pill"} onClick={() => setAccountId(a.id)}>
            {platformName(a.identifier)} · {a.name}
          </button>
        ))}
        {accounts.length === 0 && <span className="muted">No accounts connected to this group in Postiz.</span>}
      </div>

      {offline && <div className="banner warn">Showing the last saved numbers. {offline}</div>}
      {error && <div className="banner error">{error}</div>}

      {loading && <p className="muted">Loading…</p>}
      {!loading && account && series.length === 0 && !error && (
        <div className="empty">
          <h2>No numbers yet</h2>
          <p>Postiz hasn't returned analytics for {account.name} over the last {days} days.</p>
        </div>
      )}

      <div className="metrics">
        {series.map((s) => {
          const h = headline(s);
          const change = s.percentageChange;
          return (
            <div key={s.label} className="metric">
              <div className="metric-label">{s.label}</div>
              <div className="metric-value">{fmt(h.value)}</div>
              <div className="metric-foot">
                <span className="muted">{h.note}</span>
                {typeof change === "number" && change !== 0 && (
                  <span className={change > 0 ? "up" : "down"}>
                    {change > 0 ? "▲" : "▼"} {fmt(Math.abs(change))}%
                  </span>
                )}
              </div>
              <Sparkline values={s.data.map((d) => num(d.total))} />
            </div>
          );
        })}
      </div>

      </>
      )}

      <p className="note">
        Numbers come from Postiz and are as fresh as the platform allows (TikTok can lag 24 to 48 hours). Hook scores come in a
        later step.
      </p>
    </section>
  );
}
