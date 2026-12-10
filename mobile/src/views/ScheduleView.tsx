import { useMemo, useState } from "react";
import { platformKey, platformName, Snapshot } from "../snapshot";
import { dayKey, dayLabel, plainText, time } from "../format";

const STATE_LABEL: Record<string, string> = { QUEUE: "Scheduled", PUBLISHED: "Posted", ERROR: "Failed", DRAFT: "Draft" };

export default function ScheduleView({ snap }: { snap: Snapshot }) {
  const [showPast, setShowPast] = useState(false);
  const [platform, setPlatform] = useState<string>("all");
  const accounts = useMemo(() => new Map(snap.accounts.map((a) => [a.id, a])), [snap]);
  const platforms = useMemo(() => [...new Set(snap.accounts.map((a) => platformKey(a.platform)))], [snap]);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const posts = snap.posts
    .filter((p) => platform === "all" || platformKey(accounts.get(p.accountId)?.platform) === platform)
    .filter((p) => showPast || new Date(p.publishDate) >= startOfToday)
    .sort((a, b) => a.publishDate.localeCompare(b.publishDate));

  const days: { key: string; date: Date; items: typeof posts }[] = [];
  for (const p of posts) {
    const d = new Date(p.publishDate);
    const k = dayKey(d);
    const last = days[days.length - 1];
    if (last?.key === k) last.items.push(p);
    else days.push({ key: k, date: d, items: [p] });
  }

  const failed = snap.posts.filter((p) => p.state === "ERROR").length;

  return (
    <section>
      <h1>Schedule</h1>
      {failed > 0 && <div className="banner danger">{failed} post{failed === 1 ? "" : "s"} failed. Check the desktop app.</div>}
      <div className="filters" role="group" aria-label="Platform">
        <button className={platform === "all" ? "pill on" : "pill"} onClick={() => setPlatform("all")}>All</button>
        {platforms.map((p) => (
          <button key={p} className={platform === p ? "pill on" : "pill"} onClick={() => setPlatform(p)}>
            {platformName(p)}
          </button>
        ))}
      </div>
      <button className="link-btn" onClick={() => setShowPast(!showPast)}>
        {showPast ? "Hide earlier posts" : "Show earlier posts"}
      </button>

      {days.length === 0 && <div className="empty">Nothing scheduled{showPast ? "" : " from today on"}.</div>}
      {days.map((d) => (
        <div key={d.key} className="day">
          <h2 className="day-head">{dayLabel(d.date)}</h2>
          {d.items.map((p) => {
            const acct = accounts.get(p.accountId);
            const pk = platformKey(acct?.platform);
            return (
              <article key={p.id} className={`card post state-${p.state.toLowerCase()}`}>
                <div className="post-top">
                  <span className="time">{time(p.publishDate)}</span>
                  <span className={`chip ${pk}`}>{platformName(pk)}</span>
                  <span className={`state s-${p.state.toLowerCase()}`}>{STATE_LABEL[p.state] ?? p.state}</span>
                </div>
                <div className="acct">{acct?.name ?? "Unknown account"}</div>
                <p className="caption">{plainText(p.caption) || <em className="muted">No caption</em>}</p>
                {p.error && <p className="post-error">{p.error}</p>}
                {p.url && (
                  <a className="small-link" href={p.url} target="_blank" rel="noopener noreferrer">
                    Open on {platformName(pk)}
                  </a>
                )}
              </article>
            );
          })}
        </div>
      ))}
    </section>
  );
}
