import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, draftFromItem, draftFromTodo, Group, isoDay, Post, PostDraft, platformName, TimelineItem, Todo } from "../api";
import EditPostForm from "./EditPostForm";
import NewPostForm from "./NewPostForm";
import { addDays, startOfWeek } from "../lib/dates";
import { clearForm, hasWork } from "../lib/newPost";
import { colourVar, inProject, loadTeam, personFor, postProjectId, useProjectFilter, useTeam } from "../lib/team";
import { ProjectFilter } from "./TeamBits";
import BestTimes from "./BestTimes";

const DAY = 24 * 60 * 60 * 1000;

/** The last "open New post" request acted on, so coming back to this screen doesn't repeat it. */
let handledCompose = 0;

const keepWriting = (groupId: string) => hasWork(groupId) && !confirm("You're in the middle of another post. Start this one instead and lose that?");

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
  // A half-written post is still open when you come back to this screen.
  const [composing, setComposing] = useState(() => composeNonce <= handledCompose && hasWork(group.id));
  const [draft, setDraft] = useState<PostDraft | undefined>();
  const [file, setFile] = useState<string | undefined>();
  const [editing, setEditing] = useState<Post | null>(null);
  useEffect(() => {
    if (composeNonce <= handledCompose) return;
    handledCompose = composeNonce;
    startDraft(composeDraft, composeFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composeNonce]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  /** Opens New post: for a To-Do, a time or a finished short, or (with neither) the one being written. */
  const startDraft = (d?: PostDraft, f?: string) => {
    setEditing(null);
    if ((d || f) && !keepWriting(group.id)) {
      clearForm(group.id);
      setDraft(d);
      setFile(f);
    } else {
      setDraft(undefined);
      setFile(undefined);
    }
    setComposing(false);
    // remount the form so it picks up the new draft
    setTimeout(() => setComposing(true), 0);
  };
  const team = useTeam(group.id);
  const [project] = useProjectFilter(group.id);
  const [retried, setRetried] = useState<string[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [showBest, setShowBest] = useState(() => localStorage.getItem("schedule.showBestTimes") === "yes");
  useEffect(() => localStorage.setItem("schedule.showBestTimes", showBest ? "yes" : "no"), [showBest]);

  const weekEnd = useMemo(() => new Date(addDays(weekStart, 7).getTime() - 1), [weekStart]);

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

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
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
  const lastDay = isoDay(addDays(weekStart, 6));
  const dayIndex = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - weekStart.getTime()) / DAY);
  const band = timeline
    .filter((i) => inProject(project, i.project))
    .filter((i) => i.start <= lastDay && (i.end ?? i.start) >= firstDay)
    .map((i) => ({ item: i, from: Math.max(0, dayIndex(i.start)), to: Math.min(6, dayIndex(i.end ?? i.start)) }));

  // A heatmap slot: that weekday and hour in the week on screen, or the next one if it has passed.
  function pickSlot(day: number, hour: number) {
    let at = addDays(weekStart, day);
    at.setHours(hour, 0, 0, 0);
    while (at.getTime() < Date.now() + 15 * 60 * 1000) at = addDays(at, 7);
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
          <button onClick={() => setWeekStart(addDays(weekStart, -7))}>‹</button>
          <button onClick={() => setWeekStart(startOfWeek(new Date()))}>This week</button>
          <button onClick={() => setWeekStart(addDays(weekStart, 7))}>›</button>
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
          initialFile={file}
          draft={draft}
          onClose={() => setComposing(false)}
          onCreated={() => {
            setComposing(false);
            load();
          }}
        />
      )}

      {editing && (
        <EditPostForm
          key={editing.id}
          group={group}
          post={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            loadTeam(group.id).catch(() => {});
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
                    {(p.state === "QUEUE" || p.state === "DRAFT" || (p.state === "ERROR" && !retried.includes(p.id))) && (
                      <button
                        className="link"
                        onClick={() => {
                          setComposing(false);
                          setEditing(p);
                          document.querySelector(".content")?.scrollTo({ top: 0 });
                        }}
                      >
                        Edit
                      </button>
                    )}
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
