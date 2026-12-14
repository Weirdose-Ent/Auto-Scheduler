import { useEffect, useMemo, useState } from "react";
import { api, Group, PostTable, Team } from "../api";
import { bestTimeGrid, Platform, platformOf, scoreWord, topSlots } from "../lib/bestTimes";
import { inProject, postProjectId } from "../lib/team";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LONG_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const PLATFORMS: [Platform, string][] = [
  ["all", "All"],
  ["instagram", "Instagram"],
  ["tiktok", "TikTok"],
  ["facebook", "Facebook"],
  ["youtube", "YouTube"],
];

export const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });

// Saved per group for the session, so moving between screens shows the grid at once.
const cache = new Map<string, PostTable>();

/** Day-by-hour heatmap of when posts do best, for the Schedule. */
export default function BestTimes({
  group,
  team,
  project,
  linked,
  onPick,
}: {
  group: Group;
  team: Team | null;
  project: string;
  linked: { postId?: string | null; project?: string | null }[];
  /** day 0 = Monday */
  onPick: (day: number, hour: number) => void;
}) {
  const [table, setTable] = useState<PostTable | null>(cache.get(group.id) ?? null);
  const [platform, setPlatform] = useState<Platform>(() => (localStorage.getItem("bestTimes.platform") as Platform) || "all");
  const [hover, setHover] = useState<{ day: number; hour: number } | null>(null);

  useEffect(() => {
    // Saved on this computer, so this answers at once; no spinner, no flash.
    api
      .postMetricsTable(group.id, 90)
      .then((t) => {
        cache.set(group.id, t);
        setTable(t);
      })
      .catch(() => setTable((cur) => cur ?? { labels: [], rows: [] }));
  }, [group.id]);

  useEffect(() => localStorage.setItem("bestTimes.platform", platform), [platform]);

  const grid = useMemo(() => {
    const labels = table?.labels ?? [];
    const viewKey = labels.find((l) => /^views?$/i.test(l)) ?? labels.find((l) => /view|impression|play/i.test(l));
    const rows = (table?.rows ?? [])
      .filter((r) => inProject(project, postProjectId(team, r.postId, linked)))
      .filter((r) => viewKey && typeof r.metrics[viewKey] === "number")
      .map((r) => ({ published: r.published, accountId: r.accountId, platform: r.platform, views: r.metrics[viewKey!] }));
    return bestTimeGrid(rows, platform);
  }, [table, platform, project, team, linked]);

  const top = topSlots(grid);
  const counts = useMemo(() => {
    const c: Partial<Record<Platform, number>> = {};
    for (const r of table?.rows ?? []) {
      const p = platformOf(r.platform);
      if (p) c[p] = (c[p] ?? 0) + 1;
    }
    return c;
  }, [table]);
  const hovered = hover && { ...hover, score: grid.score[hover.day][hover.hour], posts: grid.posts[hover.day][hover.hour] };

  return (
    <div className="best-times">
      <div className="best-head">
        <div>
          <h2>Best time to post</h2>
          <p className="muted">
            {grid.source === "blend"
              ? `From ${grid.used} of your posts in the last 90 days, blended with a general guide.`
              : grid.used > 0
                ? `General guide for now. It switches to your own numbers once ${platform === "all" ? "this group has" : "this platform has"} 8 posts with views (${grid.used} so far).`
                : "General guide for now. It learns from your own posts once they have views."}
          </p>
        </div>
        <div className="segmented" role="tablist" aria-label="Platform">
          {PLATFORMS.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={platform === id}
              className={platform === id ? "on" : ""}
              onClick={() => setPlatform(id)}
              title={id === "all" ? undefined : `${counts[id] ?? 0} of your posts`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="best-body">
        <div className="heat" role="grid" aria-label="Best time to post, by day and hour" onMouseLeave={() => setHover(null)}>
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="heat-hour" aria-hidden>
              {h % 3 === 0 ? hourLabel(h) : ""}
            </span>
          ))}
          {grid.score.map((row, d) => (
            <div key={d} className="heat-row" role="row">
              <span className="heat-day">{DAYS[d]}</span>
              {row.map((s, h) => (
                <button
                  key={h}
                  role="gridcell"
                  className={`heat-cell${grid.posts[d][h] ? " has-posts" : ""}${hover?.day === d && hover.hour === h ? " hot" : ""}`}
                  // Eased so the strongest slots stand out from a busy middle.
                  style={{ ["--s" as string]: Math.pow(s, 1.8).toFixed(3) }}
                  aria-label={`${LONG_DAYS[d]} ${hourLabel(h)}: ${scoreWord(s)}. Click to schedule a post then.`}
                  onMouseEnter={() => setHover({ day: d, hour: h })}
                  onFocus={() => setHover({ day: d, hour: h })}
                  onClick={() => onPick(d, h)}
                />
              ))}
            </div>
          ))}
        </div>

        <aside className="best-side">
          <div className="best-tip" aria-live="polite">
            {hovered ? (
              <>
                <strong>
                  {LONG_DAYS[hovered.day]}, {hourLabel(hovered.hour)}
                </strong>
                <span>
                  {scoreWord(hovered.score)} · {Math.round(hovered.score * 100)} of 100
                </span>
                <span className="muted">
                  {hovered.posts ? `${hovered.posts} of your posts went out then` : "None of your posts went out then"}
                </span>
                <span className="muted">Click to schedule a post at this time.</span>
              </>
            ) : (
              <>
                <strong>Top times</strong>
                <ol className="best-top">
                  {top.map((t) => (
                    <li key={`${t.day}-${t.hour}`}>
                      <button className="link" onClick={() => onPick(t.day, t.hour)}>
                        {LONG_DAYS[t.day]}, {hourLabel(t.hour)}
                      </button>
                      <span className="muted"> {scoreWord(t.score)}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>
          <div className="heat-legend" aria-hidden>
            <span className="muted">Quieter</span>
            <span className="heat-ramp" />
            <span className="muted">Better</span>
          </div>
          <p className="muted small">A dot marks a slot you have posted in. Times are this computer's time.</p>
        </aside>
      </div>
    </div>
  );
}
