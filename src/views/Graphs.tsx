import { useEffect, useMemo, useRef, useState } from "react";
import { api, Group, OverviewItem, PostRow, PostTable, platformName } from "../api";
import { useKept } from "../lib/kept";
import { overviewKey } from "../lib/warm";

/* Colour follows the platform, never its rank. Order checked with the palette validator
   (adjacent pairs, light and dark): Instagram, TikTok, Facebook, YouTube. */
const SLOT: Record<string, number> = { instagram: 1, tiktok: 2, facebook: 3, youtube: 4 };
const slotOf = (id: string) => SLOT[Object.keys(SLOT).find((k) => id.startsWith(k)) ?? ""] ?? 0;
const seriesColor = (id: string) => (slotOf(id) ? `var(--series-${slotOf(id)})` : "var(--series-other)");

const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
const full = (n: number) => new Intl.NumberFormat().format(Math.round(n));
const shortDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v)!;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

type Line = { id: string; label: string; values: Record<string, number> };

/** One line per platform on a single axis, named at the line ends, with a crosshair tooltip. */
function LineChart({ lines, height = 230 }: { lines: Line[]; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => [...new Set(lines.flatMap((l) => Object.keys(l.values)))].sort(), [lines]);
  const pad = { l: 44, r: 96, t: 12, b: 26 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const max = niceMax(Math.max(0, ...lines.flatMap((l) => Object.values(l.values))));
  const x = (i: number) => pad.l + (days.length < 2 ? iw / 2 : (i / (days.length - 1)) * iw);
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);

  // End labels: placed at each line's last value, nudged apart so they never overlap.
  const ends = lines
    .map((l) => {
      const last = [...days].reverse().find((d) => l.values[d] != null);
      return { l, yy: last ? y(l.values[last]) : pad.t };
    })
    .sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < ends.length; i++) ends[i].yy = Math.max(ends[i].yy, ends[i - 1].yy + 15);

  function onMove(e: React.MouseEvent<SVGRectElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const i = days.length < 2 ? 0 : Math.round((px / iw) * (days.length - 1));
    setHover(Math.max(0, Math.min(days.length - 1, i)));
  }

  const hd = hover != null ? days[hover] : null;
  return (
    <div ref={ref} className="viz-chart">
      {days.length === 0 && <p className="muted">No numbers for this period yet.</p>}
      {lines.length > 1 && (
        <div className="viz-legend">
          {lines.map((l) => (
            <span key={l.id}>
              <i className="viz-swatch" style={{ background: seriesColor(l.id) }} />
              {l.label}
            </span>
          ))}
        </div>
      )}
      {days.length > 0 && (
      <>
      <svg width={width} height={height} role="img" aria-label="Line chart">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={pad.l + iw} y1={y(t)} y2={y(t)} className="viz-grid" />
            <text x={pad.l - 8} y={y(t)} className="viz-axis" textAnchor="end" dominantBaseline="middle">
              {compact(t)}
            </text>
          </g>
        ))}
        {[0, Math.floor((days.length - 1) / 2), days.length - 1]
          .filter((v, i, a) => a.indexOf(v) === i)
          .map((i) => (
            <text key={i} x={x(i)} y={height - 6} className="viz-axis" textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"}>
              {shortDay(days[i])}
            </text>
          ))}
        {lines.map((l) => {
          const d = days
            .map((day, i) => (l.values[day] == null ? null : `${x(i)},${y(l.values[day])}`))
            .filter(Boolean)
            .join(" L");
          return <path key={l.id} d={`M${d}`} fill="none" stroke={seriesColor(l.id)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />;
        })}
        {ends.map(({ l, yy }) => (
          <text key={l.id} x={pad.l + iw + 8} y={yy} className="viz-label" dominantBaseline="middle">
            {l.label}
          </text>
        ))}
        {hd && (
          <g>
            <line x1={x(hover!)} x2={x(hover!)} y1={pad.t} y2={pad.t + ih} className="viz-crosshair" />
            {lines.map((l) =>
              l.values[hd] == null ? null : (
                <circle key={l.id} cx={x(hover!)} cy={y(l.values[hd])} r={4} fill={seriesColor(l.id)} className="viz-ring" />
              ),
            )}
          </g>
        )}
        <rect x={pad.l} y={pad.t} width={iw} height={ih} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      </svg>
      {hd && (
        <div className="viz-tooltip" style={{ left: Math.min(x(hover!) + 12, width - 170), top: pad.t }}>
          <strong>{shortDay(hd)}</strong>
          {lines
            .filter((l) => l.values[hd] != null)
            .sort((a, b) => b.values[hd] - a.values[hd])
            .map((l) => (
              <div key={l.id} className="viz-tip-row">
                <span className="viz-swatch" style={{ background: seriesColor(l.id) }} />
                <span>{l.label}</span>
                <span className="viz-num">{full(l.values[hd])}</span>
              </div>
            ))}
        </div>
      )}
      </>
      )}
    </div>
  );
}

/** Horizontal bars, biggest first, each named and valued in text. */
function Bars({ rows, colorFor }: { rows: { id: string; label: string; value: number; sub?: string }[]; colorFor: (id: string) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="muted">Nothing to show yet.</p>;
  return (
    <div className="viz-bars">
      {rows.map((r) => (
        <div key={r.id} className="viz-bar-row" title={`${r.label}: ${full(r.value)}`}>
          <div className="viz-bar-label">
            <span>{r.label}</span>
            {r.sub && <small>{r.sub}</small>}
          </div>
          <div className="viz-bar-track">
            <div className="viz-bar" style={{ width: `${Math.max(1, (r.value / max) * 100)}%`, background: colorFor(r.id) }} />
          </div>
          <span className="viz-num">{compact(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** Hook score (0–100) against views, one dot per short. */
function Scatter({ points, height = 260 }: { points: { id: string; x: number; y: number; label: string }[]; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const pad = { l: 44, r: 16, t: 12, b: 34 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const max = niceMax(Math.max(0, ...points.map((p) => p.y)));
  const x = (v: number) => pad.l + (v / 100) * iw;
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const h = points.find((p) => p.id === hover);
  return (
    <div ref={ref} className="viz-chart">
      {points.length < 3 ? (
        <p className="muted">Hook scores appear once an account has at least 5 shorts with retention numbers.</p>
      ) : (
      <svg width={width} height={height} role="img" aria-label="Hook score against views">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={pad.l + iw} y1={y(f * max)} y2={y(f * max)} className="viz-grid" />
            <text x={pad.l - 8} y={y(f * max)} className="viz-axis" textAnchor="end" dominantBaseline="middle">
              {compact(f * max)}
            </text>
          </g>
        ))}
        {[0, 25, 50, 75, 100].map((v) => (
          <text key={v} x={x(v)} y={pad.t + ih + 16} className="viz-axis" textAnchor="middle">
            {v}
          </text>
        ))}
        <text x={pad.l + iw} y={height - 2} className="viz-axis" textAnchor="end">
          Hook score →
        </text>
        {points.map((p) => (
          <g key={p.id} onMouseEnter={() => setHover(p.id)} onMouseLeave={() => setHover(null)}>
            <circle cx={x(p.x)} cy={y(p.y)} r={12} fill="transparent" />
            <circle cx={x(p.x)} cy={y(p.y)} r={hover === p.id ? 6 : 4.5} fill="var(--series-3)" className="viz-ring" />
          </g>
        ))}
      </svg>
      )}
      {h && (
        <div className="viz-tooltip" style={{ left: Math.min(x(h.x) + 12, width - 200), top: Math.max(0, y(h.y) - 20) }}>
          <strong>{h.label}</strong>
          <div className="viz-tip-row">
            <span>Hook score</span>
            <span className="viz-num">{Math.round(h.x)}</span>
          </div>
          <div className="viz-tip-row">
            <span>Views</span>
            <span className="viz-num">{full(h.y)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

const viewsOf = (r: PostRow) => {
  const k = Object.keys(r.metrics).find((l) => /view|play|impression/i.test(l));
  return k ? r.metrics[k] : 0;
};

export default function Graphs({ group, days }: { group: Group; days: number }) {
  const [savedOverview, setOverview] = useKept<OverviewItem[]>(overviewKey(group.id, days));
  const [table, setTable] = useKept<PostTable>(`${group.id}:metrics:${days}`);
  const overview = savedOverview ?? [];
  const posts = table?.rows ?? [];
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    api.analyticsOverview(group.id, days).then(setOverview).catch((e) => setError(String(e)));
    api
      .postMetricsTable(group.id, days)
      .then(setTable)
      .catch(() => {});
  }, [group.id, days, setOverview, setTable]);

  const cat = (c: string) => overview.find((o) => o.category === c);
  const linesFor = (c: string): Line[] =>
    Object.entries(cat(c)?.dailyByPlatform ?? {})
      .sort(([a], [b]) => slotOf(a) - slotOf(b))
      .map(([id, values]) => ({ id, label: platformName(id), values }));
  const views = cat("Views");
  const platformRows = Object.entries(views?.byPlatform ?? {})
    .map(([id, value]) => ({ id, label: platformName(id), value }))
    .sort((a, b) => b.value - a.value);
  const top = [...posts]
    .map((r) => ({ r, v: viewsOf(r) }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 8)
    .map(({ r, v }) => ({
      id: r.postId,
      label: r.caption.replace(/<[^>]+>/g, "").slice(0, 48) || "Untitled",
      sub: `${platformName(r.platform ?? undefined)} · ${new Date(r.published).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`,
      value: v,
    }));
  const hook = posts
    .filter((r) => r.metrics["Hook score"] != null)
    .map((r) => ({ id: r.postId, x: r.metrics["Hook score"], y: viewsOf(r), label: r.caption.replace(/<[^>]+>/g, "").slice(0, 40) || "Untitled" }));

  if (!error && (!savedOverview || !table)) return null;
  return (
    <div className="viz-grid-layout">
      {error && <div className="banner error">{error}</div>}
      <section className="panel viz-card wide">
        <h2>Views over time</h2>
        <LineChart lines={linesFor("Views")} />
      </section>
      <section className="panel viz-card wide">
        <h2>{cat("Followers") ? "Followers over time" : "New followers per day"}</h2>
        <LineChart lines={linesFor(cat("Followers") ? "Followers" : "New followers")} />
      </section>
      <section className="panel viz-card">
        <h2>Where your views come from</h2>
        <Bars rows={platformRows} colorFor={seriesColor} />
      </section>
      <section className="panel viz-card">
        <h2>Top shorts</h2>
        <Bars rows={top} colorFor={() => "var(--series-3)"} />
      </section>
      <section className="panel viz-card wide">
        <h2>Do strong openings win?</h2>
        <p className="muted viz-sub">Each dot is a short. Further right means fewer people swiped away in the first seconds.</p>
        <Scatter points={hook} />
      </section>
    </div>
  );
}
