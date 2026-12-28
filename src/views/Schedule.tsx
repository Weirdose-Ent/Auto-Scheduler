import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, draftFromItem, draftFromTodo, Group, isoDay, Post, PostDraft, platformName } from "../api";
import EditPostForm from "./EditPostForm";
import NewPostForm from "./NewPostForm";
import { ask } from "../lib/ask";
import { addDays, startOfWeek } from "../lib/dates";
import { useRetryWhile } from "../lib/retry";
import { getKept, useKept } from "../lib/kept";
import { clearForm, hasWork } from "../lib/newPost";
import { colourVar, inProject, loadTeam, personFor, postProjectId, useProjectFilter, useTeam } from "../lib/team";
import { loadPlanner, usePlanner } from "../lib/planner";
import { groupPosts, plainCaption } from "../lib/postGroups";
import { postsKey } from "../lib/warm";
import { ProjectFilter } from "./TeamBits";
import BestTimes, { useBestHours } from "./BestTimes";
import { MenuButton, MenuItem } from "./Menu";
import { PlatformIcon } from "./PlatformIcon";
import TopBar, { Period } from "./TopBar";

const DAY = 24 * 60 * 60 * 1000;

/** The last "open New post" request acted on, so coming back to this screen doesn't repeat it. */
let handledCompose = 0;

const NO_POSTS: Post[] = [];

const keepWriting = async (groupId: string) =>
  hasWork(groupId) &&
  !(await ask({ title: "Start a different post?", body: "You're in the middle of another one, and it will be lost.", yes: "Start this one", no: "Keep writing", danger: true }));

const REFRESH_MS = 5 * 60 * 1000;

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
  const [offline, setOffline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  const { todos, timeline } = usePlanner(group.id);
  /** Opens New post: for a To-Do, a time or a finished short, or (with neither) the one being written. */
  const startDraft = async (d?: PostDraft, f?: string) => {
    const keep = !(d || f) || (await keepWriting(group.id));
    setEditing(null);
    if (!keep) {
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

  const [savedPosts, setPosts] = useKept<Post[]>(postsKey(group.id, weekStart));
  const posts = savedPosts ?? NO_POSTS;
  const weekEnd = useMemo(() => new Date(addDays(weekStart, 7).getTime() - 1), [weekStart]);

  const load = useCallback(async () => {
    setError(null);
    // Show the saved copy at once, then swap in Postiz's answer when it arrives.
    let showedSaved = !!getKept(postsKey(group.id, weekStart));
    if (!showedSaved)
      api
        .listPosts(group.id, weekStart, weekEnd, true)
        .then((r) => {
          if (!showedSaved && r.data.length) setPosts(r.data);
        })
        .catch(() => {});
    api.retriedPosts(group.id).then(setRetried).catch(() => {});
    // To-Dos and the Timeline live on this computer, so these come back at once.
    loadPlanner(group.id).catch(() => {});
    try {
      const res = await api.listPosts(group.id, weekStart, weekEnd);
      showedSaved = true;
      setPosts(res.data);
      setOffline(res.offline ? res.error ?? "Postiz is offline" : null);
    } catch (e) {
      setError(String(e));
    }
  }, [group.id, weekStart, weekEnd, setPosts]);

  useRetryWhile(!!offline, load);

  // Keeps itself up to date: on opening, on coming back to the window, and every few minutes.
  useEffect(() => {
    load();
    let last = Date.now();
    const again = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 30000) return;
      last = Date.now();
      load();
    };
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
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

  const bestHours = useBestHours(group.id, team, project, linked);
  /** The day's best time, if it's still to come and nothing is going out around then. */
  function openSlot(d: Date, items: Post[]) {
    const hour = bestHours[(d.getDay() + 6) % 7];
    const at = new Date(d);
    at.setHours(hour, 0, 0, 0);
    if (at.getTime() < Date.now() + 15 * 60 * 1000) return null;
    return items.some((p) => Math.abs(new Date(p.publishDate).getTime() - at.getTime()) < 90 * 60 * 1000) ? null : { hour, at };
  }

  async function removeAll(g: Post[]) {
    if (!(await ask({ title: `Delete all ${g.length} posts?`, body: "They come off the schedule and won't go out. This can't be undone.", yes: "Delete all", danger: true }))) return;
    try {
      for (const p of g) await api.deletePost(group.id, p.id);
    } catch (e) {
      setError(String(e));
    }
    load();
  }

  function edit(p: Post) {
    setComposing(false);
    setEditing(p);
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }

  async function remove(p: Post) {
    const where = platformName(p.integration.providerIdentifier);
    if (!(await ask({ title: `Delete the ${where} post?`, body: "It comes off the schedule and won't go out. This can't be undone.", yes: "Delete", danger: true }))) return;
    try {
      await api.deletePost(group.id, p.id);
      load();
    } catch (e) {
      setError(String(e));
    }
  }

  async function retry(p: Post) {
    if (!(await ask({ title: `Send to ${platformName(p.integration.providerIdentifier)} again?`, body: "It goes out straight away.", yes: "Send now" }))) return;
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
      <TopBar
        title="Schedule"
        note={
          <Period
            label={fmtRange}
            onBack={() => setWeekStart(addDays(weekStart, -7))}
            onForward={() => setWeekStart(addDays(weekStart, 7))}
            now="This week"
            onNow={weekStart.getTime() === startOfWeek(new Date()).getTime() ? undefined : () => setWeekStart(startOfWeek(new Date()))}
          />
        }
      >
        <ProjectFilter groupId={group.id} onManage={() => onNavigate("settings:team")} />
        <button className={showBest ? "quiet on" : "quiet"} aria-pressed={showBest} onClick={() => setShowBest(!showBest)}>
          Best times
        </button>
        <button className="primary" onClick={() => startDraft(undefined)}>
          New post
        </button>
      </TopBar>

      {offline && (
        <div className="banner warn row-between">
          <span>Showing the last saved copy. {offline}</span>
          <button className="small" onClick={load}>
            Try again
          </button>
        </div>
      )}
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
          const slot = openSlot(d, items);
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
              {groupPosts(items).map((g) => (
                <PostCard
                  key={g[0].id}
                  posts={g}
                  from={g.map((p) => fromTodo(p.id)?.title).find(Boolean)}
                  retried={retried}
                  retrying={retrying}
                  onEdit={edit}
                  onRetry={retry}
                  onRemove={remove}
                  onRemoveAll={removeAll}
                />
              ))}
              {slot && (
                <button className="slot" onClick={() => pickSlot((d.getDay() + 6) % 7, slot.hour)} title="Start a post for this time">
                  + {slot.at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} best time
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const stillToCome = (p: Post) => p.state === "QUEUE" || p.state === "DRAFT";

/** One video: when it goes out, where to, and what's gone wrong if anything has. */
function PostCard({
  posts,
  from,
  retried,
  retrying,
  onEdit,
  onRetry,
  onRemove,
  onRemoveAll,
}: {
  posts: Post[];
  from?: string;
  retried: string[];
  retrying: string | null;
  onEdit: (p: Post) => void;
  onRetry: (p: Post) => void;
  onRemove: (p: Post) => void;
  onRemoveAll: (g: Post[]) => void;
}) {
  const failed = posts.filter((p) => p.state === "ERROR");
  const allPosted = posts.every((p) => p.state === "PUBLISHED");
  const state = failed.length ? "error" : allPosted ? "published" : posts[0].state === "DRAFT" ? "draft" : "queue";
  const one = (p: Post) => platformName(p.integration.providerIdentifier);
  const item = (p: Post, onPick: () => void, danger = false): MenuItem => ({
    key: p.id,
    label: `${one(p)}${p.integration.name ? ` · ${p.integration.name}` : ""}`,
    icon: <PlatformIcon id={p.integration.providerIdentifier} />,
    danger,
    onPick,
  });
  const removable = posts.filter(stillToCome);
  const where = posts.map((p) => `${one(p)}: ${p.integration.name ?? ""}`).join("\n");

  return (
    <article className={`post state-${state}`}>
      <div className="post-top">
        <span className="time">{new Date(posts[0].publishDate).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
        <span className="platform-icons" title={where}>
          {posts.map((p) => (
            <PlatformIcon key={p.id} id={p.integration.providerIdentifier} />
          ))}
        </span>
      </div>
      <p className="caption" title={plainCaption(posts[0])}>
        {plainCaption(posts[0]).slice(0, 120) || <em>No caption</em>}
      </p>
      {from && <div className="from-todo">↳ {from}</div>}
      {state === "draft" && <span className="state">Draft</span>}
      {failed.map((p) => (
        <div key={p.id} className="post-error">
          <strong>{one(p)} failed.</strong> {p.error}{" "}
          {retried.includes(p.id) ? (
            <span className="muted">Retried</span>
          ) : (
            <button className="link" onClick={() => onRetry(p)} disabled={retrying === p.id}>
              {retrying === p.id ? "Sending…" : "Retry"}
            </button>
          )}
        </div>
      ))}
      <div className="post-foot">
        <MenuButton label="View" items={posts.filter((p) => p.releaseURL).map((p) => item(p, () => openUrl(p.releaseURL!)))} />
        <MenuButton label="Edit" items={posts.filter((p) => stillToCome(p) || (p.state === "ERROR" && !retried.includes(p.id))).map((p) => item(p, () => onEdit(p)))} />
        <MenuButton
          label="Delete"
          items={[
            ...removable.map((p) => item(p, () => onRemove(p), true)),
            ...(removable.length > 1 ? [{ key: "all", label: `All ${removable.length}`, danger: true, onPick: () => onRemoveAll(removable) }] : []),
          ]}
        />
      </div>
    </article>
  );
}
