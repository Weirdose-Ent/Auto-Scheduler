import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group, Post, platformName } from "../api";
import NewPostForm from "./NewPostForm";

const DAY = 24 * 60 * 60 * 1000;

function startOfWeek(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  const dow = (x.getDay() + 6) % 7; // Monday first
  return new Date(x.getTime() - dow * DAY);
}

const STATE_LABEL: Record<string, string> = {
  QUEUE: "Scheduled",
  PUBLISHED: "Posted",
  ERROR: "Failed",
  DRAFT: "Draft",
};

export default function Schedule({
  group,
  composeNonce = 0,
  composeFile,
}: {
  group: Group;
  composeNonce?: number;
  composeFile?: string;
}) {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [posts, setPosts] = useState<Post[]>([]);
  const [offline, setOffline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [composing, setComposing] = useState(composeNonce > 0);
  useEffect(() => {
    if (composeNonce > 0) setComposing(true);
  }, [composeNonce]);
  const [retried, setRetried] = useState<string[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);

  const weekEnd = useMemo(() => new Date(weekStart.getTime() + 7 * DAY - 1), [weekStart]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    // Show the saved copy at once, then swap in Postiz's answer when it arrives.
    let showedSaved = false;
    api
      .listPosts(group.id, weekStart, weekEnd, true)
      .then((r) => {
        if (!showedSaved && r.data.length) setPosts(r.data);
      })
      .catch(() => {});
    api.retriedPosts(group.id).then(setRetried).catch(() => {});
    try {
      const res = await api.listPosts(group.id, weekStart, weekEnd);
      showedSaved = true;
      setPosts(res.data);
      setOffline(res.offline ? res.error ?? "Postiz is offline" : null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [group.id, weekStart, weekEnd]);

  useEffect(() => {
    load();
  }, [load]);

  const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getTime() + i * DAY));
  const byDay = (d: Date) =>
    posts
      .filter((p) => new Date(p.publishDate).toDateString() === d.toDateString())
      .sort((a, b) => a.publishDate.localeCompare(b.publishDate));

  async function remove(p: Post) {
    if (!confirm("Delete this post from the schedule?")) return;
    try {
      await api.deletePost(group.id, p.id);
      load();
    } catch (e) {
      setError(String(e));
    }
  }

  async function retry(p: Post) {
    if (!confirm(`Send this post to ${platformName(p.integration.providerIdentifier)} again now?`)) return;
    setRetrying(p.id);
    setError(null);
    try {
      await api.retryPost(group.id, p.id);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setRetrying(null);
    }
  }

  const fmtRange = `${weekStart.toLocaleDateString(undefined, { day: "numeric", month: "short" })} – ${weekEnd.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;

  return (
    <section className="schedule-view">
      <header className="view-head">
        <div>
          <h1>Schedule</h1>
          <p className="muted">{group.name}</p>
        </div>
        <div className="row">
          <button onClick={() => setWeekStart(new Date(weekStart.getTime() - 7 * DAY))}>‹</button>
          <button onClick={() => setWeekStart(startOfWeek(new Date()))}>This week</button>
          <button onClick={() => setWeekStart(new Date(weekStart.getTime() + 7 * DAY))}>›</button>
          <span className="range">{fmtRange}</span>
          <button onClick={load} disabled={loading}>
            {loading ? "Loading…" : "Refresh"}
          </button>
          <button className="primary" onClick={() => setComposing(true)}>
            New post
          </button>
        </div>
      </header>

      {offline && <div className="banner warn">Showing the last saved copy. {offline}</div>}
      {error && <div className="banner error">{error}</div>}

      {composing && (
        <NewPostForm
          group={group}
          initialFile={composeFile}
          onClose={() => setComposing(false)}
          onCreated={() => {
            setComposing(false);
            load();
          }}
        />
      )}

      <div className="week">
        {days.map((d) => {
          const items = byDay(d);
          const today = d.toDateString() === new Date().toDateString();
          return (
            <div key={d.toISOString()} className={today ? "day today" : "day"}>
              <div className="day-head">{d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })}</div>
              {items.length === 0 && <div className="day-empty">Nothing scheduled</div>}
              {items.map((p) => (
                <article key={p.id} className={`post state-${p.state.toLowerCase()}`}>
                  <div className="post-top">
                    <span className="time">
                      {new Date(p.publishDate).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <span className={`chip ${p.integration.providerIdentifier ?? ""}`}>
                      {platformName(p.integration.providerIdentifier)}
                    </span>
                  </div>
                  <div className="acct">{p.integration.name}</div>
                  <p className="caption">{p.content.replace(/<[^>]+>/g, "").slice(0, 120) || <em>No caption</em>}</p>
                  <div className="post-foot">
                    <span className="state">{STATE_LABEL[p.state] ?? p.state}</span>
                    {p.releaseURL && (
                      <button className="link" onClick={() => openUrl(p.releaseURL!)}>
                        View
                      </button>
                    )}
                    {p.state === "ERROR" &&
                      (retried.includes(p.id) ? (
                        <span className="muted">Retried</span>
                      ) : (
                        <button className="link" onClick={() => retry(p)} disabled={retrying === p.id}>
                          {retrying === p.id ? "Sending…" : "Retry"}
                        </button>
                      ))}
                    {(p.state === "QUEUE" || p.state === "DRAFT") && (
                      <button className="link" onClick={() => remove(p)}>
                        Delete
                      </button>
                    )}
                  </div>
                  {p.error && <div className="post-error">{p.error}</div>}
                </article>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
