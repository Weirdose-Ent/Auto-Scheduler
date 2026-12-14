import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, draftFromItem, draftFromTodo, Group, isoDay, Post, PostDraft, platformName, TimelineItem, Todo } from "../api";
import NewPostForm from "./NewPostForm";
import { colourVar, inProject, personFor, postProjectId, useProjectFilter, useTeam } from "../lib/team";
import { ProjectFilter } from "./TeamBits";
import BestTimes from "./BestTimes";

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
  composeDraft,
  onNavigate,
}: {
  group: Group;
  onNavigate: (to: string) => void;
  composeNonce?: number;
  composeFile?: string;
  composeDraft?: PostDraft;
}) {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [posts, setPosts] = useState<Post[]>([]);
  const [offline, setOffline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [composing, setComposing] = useState(composeNonce > 0);
  const [draft, setDraft] = useState<PostDraft | undefined>(composeDraft);
  useEffect(() => {
    if (composeNonce > 0) {
      setDraft(composeDraft);
      setComposing(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composeNonce]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const startDraft = (d?: PostDraft) => {
    setDraft(d);
    setComposing(false);
    // remount the form so it picks up the new draft
    setTimeout(() => setComposing(true), 0);
  };
  const team = useTeam(group.id);
  const [project] = useProjectFilter(group.id);
  const [retried, setRetried] = useState<string[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [showBest, setShowBest] = useState(() => localStorage.getItem("schedule.bestTimes") !== "hidden");
  useEffect(() => localStorage.setItem("schedule.bestTimes", showBest ? "shown" : "hidden"), [showBest]);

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
    // To-Dos and the Timeline live on this computer, so these come back at once.
    api.listTodos(group.id).then(setTodos).catch(() => {});
    api.listTimeline(group.id).then(setTimeline).catch(() => {});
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
  const linked = useMemo(() => [...todos, ...timeline], [todos, timeline]);
  const byDay = (d: Date) =>
    posts
      .filter((p) => new Date(p.publishDate).toDateString() === d.toDateString())
      .filter((p) => inProject(project, postProjectId(team, p.id, linked)))
      .sort((a, b) => a.publishDate.localeCompare(b.publishDate));
  const todosOn = (d: Date) => todos.filter((t) => t.due === isoDay(d) && inProject(project, t.project));
  const fromTodo = (postId: string) => todos.find((t) => t.postId === postId) ?? timeline.find((i) => i.postId === postId);

  // Campaigns, events and dates that touch this week, placed across the day columns.
  const firstDay = isoDay(weekStart);
  const lastDay = isoDay(new Date(weekStart.getTime() + 6 * DAY));
  const dayIndex = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - weekStart.getTime()) / DAY);
  const band = timeline
    .filter((i) => inProject(project, i.project))
    .filter((i) => i.start <= lastDay && (i.end ?? i.start) >= firstDay)
    .map((i) => ({ item: i, from: Math.max(0, dayIndex(i.start)), to: Math.min(6, dayIndex(i.end ?? i.start)) }));

  // A heatmap slot: that weekday and hour in the week on screen, or the next one if it has passed.
  function pickSlot(day: number, hour: number) {
    let at = new Date(weekStart.getTime() + day * DAY);
    at.setHours(hour, 0, 0, 0);
    while (at.getTime() < Date.now() + 15 * 60 * 1000) at = new Date(at.getTime() + 7 * DAY);
    startDraft({ caption: "", date: isoDay(at), time: `${String(hour).padStart(2, "0")}:00`, project: project && project !== "none" ? project : null });
  }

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
          <ProjectFilter groupId={group.id} onManage={() => onNavigate("settings:team")} />
          <button onClick={() => setWeekStart(new Date(weekStart.getTime() - 7 * DAY))}>‹</button>
          <button onClick={() => setWeekStart(startOfWeek(new Date()))}>This week</button>
          <button onClick={() => setWeekStart(new Date(weekStart.getTime() + 7 * DAY))}>›</button>
          <span className="range">{fmtRange}</span>
          <button className={showBest ? "on-toggle" : ""} aria-pressed={showBest} onClick={() => setShowBest(!showBest)}>
            Best times
          </button>
          <button onClick={load} disabled={loading}>
            {loading ? "Loading…" : "Refresh"}
          </button>
          <button className="primary" onClick={() => startDraft(undefined)}>
            New post
          </button>
        </div>
      </header>

      {offline && <div className="banner warn">Showing the last saved copy. {offline}</div>}
      {error && <div className="banner error">{error}</div>}

      {composing && (
        <NewPostForm
          group={group}
          initialFile={draft ? undefined : composeFile}
          draft={draft}
          onClose={() => setComposing(false)}
          onCreated={() => {
            setComposing(false);
            load();
          }}
        />
      )}

      {showBest && <BestTimes group={group} team={team} project={project} linked={linked} onPick={pickSlot} />}

      {band.length > 0 && (
        <div className="week-band">
          {band.map(({ item, from, to }) => (
            <button
              key={item.id}
              className={`band-item kind-${item.kind}${item.postAt ? " scheduled" : ""}`}
              style={{ gridColumn: `${from + 1} / ${to + 2}` }}
              title={item.postAt ? "Already scheduled" : "Make a post for this"}
              onClick={() => !item.postAt && startDraft(draftFromItem(item))}
            >
              {item.title}
              {item.postAt && <span aria-hidden> ✓</span>}
            </button>
          ))}
        </div>
      )}

      <div className="week">
        {days.map((d) => {
          const items = byDay(d);
          const today = d.toDateString() === new Date().toDateString();
          return (
            <div key={d.toISOString()} className={today ? "day today" : "day"}>
              <div className="day-head">{d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })}</div>
              {todosOn(d).map((t) => (
                <button
                  key={t.id}
                  style={{ ["--who" as string]: personFor(team, t.assignee) ? colourVar(personFor(team, t.assignee)!.color) : undefined }}
                  className={`todo-chip${personFor(team, t.assignee) ? " has-who" : ""}${t.done ? " done" : ""}${t.postId ? " scheduled" : ""}`}
                  title={`${t.postId ? "Already scheduled" : t.done ? "Done" : "Make a post for this To-Do"}${personFor(team, t.assignee) ? ` · ${personFor(team, t.assignee)!.name}` : ""}`}
                  onClick={() => !t.postId && !t.done && startDraft(draftFromTodo(t))}
                >
                  <span className="dot-ring" aria-hidden />
                  <span className="todo-chip-title">{t.title}</span>
                  {!t.postId && !t.done && <span className="plus">+ Post</span>}
                </button>
              ))}
              {items.length === 0 && todosOn(d).length === 0 && <div className="day-empty">Nothing scheduled</div>}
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
                  {fromTodo(p.id) && <div className="from-todo">↳ {fromTodo(p.id)!.title}</div>}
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
