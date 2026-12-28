import { useEffect, useState } from "react";
import { api, Account, AnalyticsSeries, Group, OverviewItem, platformName } from "../api";
import { useKept } from "../lib/kept";
import { isUnreachable, useRetryWhile } from "../lib/retry";
import { overviewKey } from "../lib/warm";
import TopBar from "./TopBar";
import PostsTable from "./PostsTable";
import Graphs from "./Graphs";

const RANGES = [7, 30, 90];

const num = (v: string | number) => (typeof v === "number" ? v : Number(v) || 0);
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });

/** Running counts (followers) read as the latest value; everything else is summed over the period. */
function headline(s: AnalyticsSeries) {
  const values = s.data.map((d) => num(d.total));
  if (values.length === 0) return { value: 0, note: "no data" };
  if (values.length === 1) return { value: values[0], note: "in period" };
  // Instagram's "Follower Count" and Facebook's "Page followers" are new follows per day, so they add up.
  const newFollows = s.label === "Follower Count" || s.label === "Page followers";
  if (!newFollows && /follower|subscriber|fans/i.test(s.label)) return { value: values[values.length - 1], note: "latest" };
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
  const [savedAccounts, setAccounts] = useKept<Account[]>(`${group.id}:accounts`);
  const accounts = savedAccounts ?? [];
  const [accountId, setAccountId] = useState<string | null>(savedAccounts?.[0]?.id ?? null);
  const [days, setDays] = useState(30);
  const [savedSeries, setSeries] = useKept<AnalyticsSeries[]>(`${group.id}:account:${accountId}:${days}`);
  const series = savedSeries ?? [];
  const [offline, setOffline] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"overview" | "graphs" | "accounts" | "posts">("overview");

  useEffect(() => {
    const apply = (r: { data: Account[] }) => {
      const list = r.data.filter((a) => !a.disabled);
      setAccounts(list);
      setAccountId((cur) => cur ?? list[0]?.id ?? null);
    };
    api.listAccounts(group.id, true).then(apply).catch(() => {});
    api
      .listAccounts(group.id)
      .then(apply)
      .catch((e) => setError(String(e)));
  }, [group.id, setAccounts, tries]);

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
        if (saved.length) setSeries(saved);
        setLoading(saved.length === 0 && !series.length);
      })
      .catch(() => setLoading(!series.length));
    api
      .accountAnalytics(group.id, accountId, days)
      .then((r) => {
        fresh = true;
        setSeries(Array.isArray(r.data) ? r.data : []);
        setOffline(r.offline ? r.error ?? "Postiz is offline" : null);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [group.id, accountId, days, setSeries, tries]);
  // Only when Postiz itself is out of reach: an account the platform refuses would fail every time.
  useRetryWhile(tab === "accounts" && isUnreachable(offline), () => setTries((n) => n + 1));

  const account = accounts.find((a) => a.id === accountId);

  return (
    <section>
      <TopBar title="Analytics">
          <div className="segmented" role="tablist">
            {(
              [
                ["overview", "Overview"],
                ["graphs", "Graphs"],
                ["accounts", "Accounts"],
                ["posts", "Posts"],
              ] as const
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
          <span className="divider" />
          <div className="segmented">
            {RANGES.map((d) => (
              <button key={d} className={d === days ? "on" : ""} onClick={() => setDays(d)}>
                {d} days
              </button>
            ))}
          </div>
      </TopBar>

      <div className="banner info consistency" role="note">
        <strong>Numbers can be inconsistent with the platform.</strong> Use them for trends and comparisons, and the platform's
        own app for exact totals.
      </div>

      {tab === "overview" && <Overview group={group} days={days} />}
      {tab === "graphs" && <Graphs group={group} days={days} />}
      {tab === "posts" && <PostsTable group={group} days={days} />}
      {tab === "accounts" && (
      <>
      <div className="accounts tabs">
        {accounts.map((a) => (
          <button key={a.id} className={a.id === accountId ? "acct-pill on" : "acct-pill"} onClick={() => setAccountId(a.id)}>
            {platformName(a.identifier)} · {a.name}
          </button>
        ))}
        {savedAccounts && accounts.length === 0 && <span className="muted">No accounts connected to this group in Postiz.</span>}
      </div>

      {offline && <div className="banner warn">Showing the last saved numbers. {offline}</div>}
      {error && <div className="banner error">{error}</div>}

      {loading && <p className="muted">Loading…</p>}
      {!loading && account && savedSeries && series.length === 0 && !error && (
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

    </section>
  );
}

/** Every account and platform in the group added together, from the saved history (instant). */
function Overview({ group, days }: { group: Group; days: number }) {
  const [items, setItems] = useKept<OverviewItem[]>(overviewKey(group.id, days));
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = () =>
    api
      .analyticsOverview(group.id, days)
      .then(setItems)
      .catch((e) => setError(String(e)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.id, days]);

  async function refresh() {
    setRefreshing(true);
    try {
      await api.refreshAnalytics(group.id);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setRefreshing(false);
    }
  }

  if (error) return <div className="banner error">{error}</div>;
  if (!items) return null;
  if (items.length === 0)
    return (
      <div className="empty">
        <h2>No history yet</h2>
        <p>The app saves every account's numbers every few hours. Pull them now to see the totals.</p>
        <button className="primary" onClick={refresh} disabled={refreshing}>
          {refreshing ? "Pulling numbers…" : "Pull numbers now"}
        </button>
      </div>
    );
  return (
    <>
      <div className="metrics">
        {items.map((it) => {
          const daily = Object.keys(it.daily)
            .sort()
            .map((d) => it.daily[d]);
          return (
            <div key={it.category} className="metric">
              <div className="metric-label">{it.category}</div>
              <div className="metric-value">{fmt(it.total)}</div>
              <div className="metric-foot">
                <span className="muted">{it.category === "Followers" ? "all accounts, latest" : `all platforms, ${days} days`}</span>
              </div>
              <Sparkline values={daily} />
              <div className="platform-split">
                {Object.entries(it.byPlatform)
                  .sort((a, b) => b[1] - a[1])
                  .map(([p, v]) => (
                    <span key={p} className="muted">
                      {platformName(p)} {fmt(v)}
                    </span>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="row end">
        <button onClick={refresh} disabled={refreshing}>
          {refreshing ? "Pulling numbers…" : "Refresh now"}
        </button>
      </div>
    </>
  );
}
