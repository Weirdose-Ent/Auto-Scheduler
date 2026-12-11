import { useCallback, useEffect, useMemo, useState } from "react";
import { api, Group, isoDay, KIND_LABEL, platformName, Post, TimelineItem, TimelineKind, Todo, draftFromItem, draftFromTodo, PostDraft } from "../api";
import ScheduleTag from "./ScheduleTag";
import { usePlannerSync } from "../lib/usePlannerSync";
import { colourVar, defaultProject, inProject, personFor, postProjectId, projectName, useProjectFilter, useTeam } from "../lib/team";
import { PersonBadge, ProjectFilter, ProjectSelect } from "./TeamBits";
import { Team } from "../api";

const blank = (start: string, project: string | null): TimelineItem => ({ id: "", title: "", kind: "event", start, end: null, notes: null, project });

const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);

type Row =
  | { type: "item"; item: TimelineItem }
  | { type: "todo"; todo: Todo }
  | { type: "post"; post: Post };

export default function Timeline({
  group,
  onNavigate,
  onSchedule,
}: {
  group: Group;
  onNavigate: (to: string) => void;
  onSchedule: (d: PostDraft) => void;
}) {
  const [month, setMonth] = useState(() => monthStart(new Date()));
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [postsNote, setPostsNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<TimelineItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const team = useTeam(group.id);
  const [project] = useProjectFilter(group.id);

  const first = isoDay(month);
  const last = isoDay(new Date(month.getFullYear(), month.getMonth() + 1, 0));

  const load = useCallback(async () => {
    setError(null);
    const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    api.listPosts(group.id, month, new Date(end.getTime() - 1), true).then((r) => setPosts(r.data)).catch(() => {});
    try {
      const [items, todos] = await Promise.all([api.listTimeline(group.id), api.listTodos(group.id)]);
      setItems(items);
      setTodos(todos);
    } catch (e) {
      setError(String(e));
    }
    try {
      const r = await api.listPosts(group.id, month, new Date(end.getTime() - 1));
      setPosts(r.data);
      setPostsNote(r.offline ? "Scheduled posts are from the last saved copy." : null);
    } catch {
      setPosts([]);
      setPostsNote("Scheduled posts can't be shown until a Postiz key is added for this group.");
    }
  }, [group.id, month]);

  useEffect(() => {
    load();
  }, [load]);
  const sync = usePlannerSync(group.id, load);

  const mine = items.filter((i) => inProject(project, i.project));
  const campaigns = mine.filter((i) => i.kind === "campaign" && i.start <= last && (i.end ?? i.start) >= first);

  const days = useMemo(() => {
    const map = new Map<string, Row[]>();
    const add = (day: string, row: Row) => {
      if (day < first || day > last) return;
      map.set(day, [...(map.get(day) ?? []), row]);
    };
    mine.filter((i) => i.kind !== "campaign").forEach((item) => add(item.start, { type: "item", item }));
    mine.filter((i) => i.kind === "campaign").forEach((item) => add(item.start, { type: "item", item }));
    todos.filter((t) => t.due && !t.done && inProject(project, t.project)).forEach((todo) => add(todo.due!, { type: "todo", todo }));
    posts
      .filter((p) => inProject(project, postProjectId(team, p.id, [...todos, ...items])))
      .forEach((post) => add(isoDay(new Date(post.publishDate)), { type: "post", post }));
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, todos, posts, first, last, project, team]);

  async function save(i: TimelineItem) {
    setError(null);
    try {
      await api.saveTimelineItem(group.id, i);
      setEditing(null);
      load();
      sync.syncSoon();
    } catch (e) {
      setError(String(e));
    }
  }

  async function remove(i: TimelineItem) {
    if (!confirm(`Delete "${i.title}"? Its To-Dos are kept.`)) return;
    await api.deleteTimelineItem(group.id, i.id);
    setEditing(null);
    load();
    sync.syncSoon();
  }

  const today = isoDay(new Date());
  const todosFor = (id: string) => todos.filter((t) => t.timelineId === id);

  return (
    <section>
      <header className="view-head">
        <div>
          <h1>Timeline</h1>
          <p className={sync.failed ? "muted warn-text" : "muted"}>
            {group.name} · {sync.label}
          </p>
        </div>
        <div className="row">
          <ProjectFilter groupId={group.id} onManage={() => onNavigate("settings:team")} />
          <button onClick={() => setMonth(addMonths(month, -1))}>‹</button>
          <button onClick={() => setMonth(monthStart(new Date()))}>This month</button>
          <button onClick={() => setMonth(addMonths(month, 1))}>›</button>
          <span className="range">{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
          <button className="primary" onClick={() => setEditing(blank(today >= first && today <= last ? today : first, defaultProject(project)))}>
            Add to Timeline
          </button>
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}
      {postsNote && <div className="banner warn">{postsNote}</div>}
      {editing && <ItemForm item={editing} team={team} onCancel={() => setEditing(null)} onSave={save} onDelete={editing.id ? () => remove(editing) : undefined} />}

      {campaigns.length > 0 && (
        <div className="campaigns">
          {campaigns.map((c) => (
            <button key={c.id} className="campaign" onClick={() => setEditing(c)}>
              <strong>{c.title}</strong>
              <span className="muted">
                {c.start}
                {c.end && c.end !== c.start ? ` → ${c.end}` : ""}
              </span>
              {todosFor(c.id).length > 0 && (
                <span className="muted">
                  {todosFor(c.id).filter((t) => t.done).length}/{todosFor(c.id).length} To-Dos done
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {days.length === 0 && (
        <div className="empty">
          <h2>Nothing this month yet</h2>
          <p>Add campaigns, events and important dates. To-Dos with a due date and scheduled posts show up here too.</p>
        </div>
      )}

      <div className="agenda">
        {days.map(([day, rows]) => (
          <div key={day} className={day === today ? "agenda-day today" : "agenda-day"}>
            <div className="agenda-date">
              {new Date(day + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
            </div>
            <div className="agenda-rows">
              {rows.map((r, i) =>
                r.type === "item" ? (
                  <div key={i} className="agenda-line">
                    <button className={`agenda-row kind-${r.item.kind}`} onClick={() => setEditing(r.item)}>
                      <span className="chip">{r.item.kind === "campaign" ? "Campaign starts" : KIND_LABEL[r.item.kind]}</span>
                      {r.item.title}
                      {!project && projectName(team, r.item.project) && <span className="muted"> · {projectName(team, r.item.project)}</span>}
                    </button>
                    <ScheduleTag postAt={r.item.postAt} onSchedule={() => onSchedule(draftFromItem(r.item))} onOpen={() => onNavigate("schedule")} />
                  </div>
                ) : r.type === "todo" ? (
                  <div key={i} className="agenda-line">
                    <button
                      className="agenda-row kind-todo"
                      style={{ ["--who" as string]: personFor(team, r.todo.assignee) ? colourVar(personFor(team, r.todo.assignee)!.color) : undefined }}
                      onClick={() => onNavigate("todo")}
                    >
                      <span className="chip">To-Do</span>
                      {r.todo.title}
                      {r.todo.assignee && <PersonBadge person={personFor(team, r.todo.assignee)} name={r.todo.assignee} />}
                    </button>
                    {(!r.todo.done || r.todo.postAt) && (
                      <ScheduleTag postAt={r.todo.postAt} onSchedule={() => onSchedule(draftFromTodo(r.todo))} onOpen={() => onNavigate("schedule")} />
                    )}
                  </div>
                ) : (
                  <button key={i} className={`agenda-row kind-post state-${r.post.state.toLowerCase()}`} onClick={() => onNavigate("schedule")}>
                    <span className="chip">{platformName(r.post.integration.providerIdentifier)}</span>
                    {new Date(r.post.publishDate).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} ·{" "}
                    {r.post.content.replace(/<[^>]+>/g, "").slice(0, 60) || "Post"}
                  </button>
                ),
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ItemForm({
  item,
  team,
  onSave,
  onCancel,
  onDelete,
}: {
  item: TimelineItem;
  team: Team | null;
  onSave: (i: TimelineItem) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [i, setI] = useState<TimelineItem>(item);
  const set = (patch: Partial<TimelineItem>) => setI((x) => ({ ...x, ...patch }));
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>{item.id ? "Edit" : "Add to Timeline"}</h2>
        <button className="link" onClick={onCancel}>
          Close
        </button>
      </div>
      <div className="row">
        <label className="field">
          <span>What</span>
          <input autoFocus value={i.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Winter merch drop" />
        </label>
        <label className="field">
          <span>Type</span>
          <select value={i.kind} onChange={(e) => set({ kind: e.target.value as TimelineKind })}>
            <option value="event">Event</option>
            <option value="campaign">Campaign</option>
            <option value="date">Important date</option>
          </select>
        </label>
      </div>
      <div className="row">
        <label className="field">
          <span>{i.kind === "campaign" ? "Starts" : "Date"}</span>
          <input type="date" value={i.start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label className="field">
          <span>Ends (optional)</span>
          <input type="date" value={i.end ?? ""} min={i.start} onChange={(e) => set({ end: e.target.value || null })} />
        </label>
        <label className="field">
          <span>Project</span>
          <ProjectSelect team={team} value={i.project} onChange={(project) => set({ project })} />
        </label>
      </div>
      <label className="field">
        <span>Notes</span>
        <textarea rows={2} value={i.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
      </label>
      <div className="row end">
        {onDelete && (
          <button className="danger" onClick={onDelete}>
            Delete
          </button>
        )}
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={() => onSave(i)} disabled={!i.title.trim() || !i.start}>
          Save
        </button>
      </div>
    </div>
  );
}
