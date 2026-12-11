import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, draftFromTodo, Group, isoDay, PostDraft, STEP_ACTIONS, TimelineItem, Todo, TodoStep } from "../api";
import ScheduleTag from "./ScheduleTag";
import { usePlannerSync } from "../lib/usePlannerSync";
import { colourVar, defaultProject, inProject, personFor, projectName, useProjectFilter, useTeam } from "../lib/team";
import { PersonBadge, PersonPicker, ProjectFilter, ProjectSelect } from "./TeamBits";
import { Team } from "../api";

const blank = (project: string | null = null): Todo => ({ id: "", title: "", done: false, due: null, assignee: null, notes: null, steps: [], timelineId: null, project });

type Filter = "open" | "today" | "done";

export default function Todos({
  group,
  onNavigate,
  onSchedule,
}: {
  group: Group;
  onNavigate: (to: string) => void;
  onSchedule: (d: PostDraft) => void;
}) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [filter, setFilter] = useState<Filter>("open");
  const [editing, setEditing] = useState<Todo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const team = useTeam(group.id);
  const [project] = useProjectFilter(group.id);

  const load = useCallback(async () => {
    try {
      setTodos(await api.listTodos(group.id));
      setTimeline(await api.listTimeline(group.id));
    } catch (e) {
      setError(String(e));
    }
  }, [group.id]);

  useEffect(() => {
    load();
  }, [load]);
  const sync = usePlannerSync(group.id, load);

  async function save(t: Todo) {
    setError(null);
    try {
      await api.saveTodo(group.id, t);
      await load();
      sync.syncSoon();
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }

  async function remove(t: Todo) {
    if (!confirm(`Delete "${t.title}"?`)) return;
    await api.deleteTodo(group.id, t.id);
    setEditing(null);
    load();
    sync.syncSoon();
  }

  function runStep(step: TodoStep) {
    if (!step.action) return;
    if (step.action.startsWith("https://")) openUrl(step.action);
    else onNavigate(step.action);
  }

  const today = isoDay(new Date());
  const shown = todos
    .filter((t) => inProject(project, t.project))
    .filter((t) => (filter === "done" ? t.done : !t.done))
    .filter((t) => filter !== "today" || (t.due != null && t.due <= today))
    .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.title.localeCompare(b.title));
  const itemName = (id?: string | null) => timeline.find((i) => i.id === id)?.title;

  return (
    <section>
      <header className="view-head">
        <div>
          <h1>To-Do</h1>
          <p className={sync.failed ? "muted warn-text" : "muted"}>
            {group.name} · {sync.label}
          </p>
        </div>
        <div className="row">
          <ProjectFilter groupId={group.id} onManage={() => onNavigate("settings:team")} />
          <div className="segmented" role="tablist">
            {(["open", "today", "done"] as Filter[]).map((f) => (
              <button key={f} role="tab" aria-selected={f === filter} className={f === filter ? "on" : ""} onClick={() => setFilter(f)}>
                {f === "open" ? "Open" : f === "today" ? "Due today" : "Done"}
              </button>
            ))}
          </div>
          <button className="primary" onClick={() => setEditing(blank(defaultProject(project)))}>
            New To-Do
          </button>
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}
      {editing && (
        <TodoForm
          todo={editing}
          timeline={timeline}
          team={team}
          onCancel={() => setEditing(null)}
          onSave={async (t) => {
            if (await save(t)) setEditing(null);
          }}
          onDelete={editing.id ? () => remove(editing) : undefined}
        />
      )}

      {shown.length === 0 && !editing && (
        <div className="empty">
          <h2>{filter === "done" ? "Nothing ticked off yet" : "All clear"}</h2>
          <p>{filter === "done" ? "Finished To-Dos show here." : "Add a To-Do, and give it steps that open the right screen."}</p>
        </div>
      )}

      <ul className="todo-list">
        {shown.map((t) => {
          const overdue = !t.done && t.due != null && t.due < today;
          const doneSteps = t.steps.filter((s) => s.done).length;
          const who = personFor(team, t.assignee);
          return (
            <li key={t.id} className={t.done ? "todo done" : "todo"} style={{ ["--who" as string]: who ? colourVar(who.color) : "transparent" }}>
              <label className="check big">
                <input type="checkbox" checked={t.done} onChange={() => save({ ...t, done: !t.done })} />
                <span className="todo-title">{t.title}</span>
              </label>
              <div className="todo-meta">
                {t.due && <span className={overdue ? "due overdue" : "due"}>{t.due === today ? "Today" : t.due}</span>}
                {t.assignee && <PersonBadge person={who} name={t.assignee} />}
                {!project && projectName(team, t.project) && <span className="chip">{projectName(team, t.project)}</span>}
                {itemName(t.timelineId) && <span className="chip">{itemName(t.timelineId)}</span>}
                {t.steps.length > 0 && (
                  <span className="muted">
                    {doneSteps}/{t.steps.length} steps
                  </span>
                )}
                {(!t.done || t.postAt) && <ScheduleTag postAt={t.postAt} onSchedule={() => onSchedule(draftFromTodo(t))} onOpen={() => onNavigate("schedule")} />}
                <button className="link" onClick={() => setEditing(t)}>
                  Edit
                </button>
              </div>
              {t.steps.length > 0 && !t.done && (
                <ol className="steps">
                  {t.steps.map((s, i) => (
                    <li key={i}>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={s.done}
                          onChange={() => save({ ...t, steps: t.steps.map((x, j) => (j === i ? { ...x, done: !x.done } : x)) })}
                        />
                        <span className={s.done ? "struck" : ""}>{s.title}</span>
                      </label>
                      {s.action && (
                        <button className="link" onClick={() => runStep(s)}>
                          Open {STEP_ACTIONS.find((a) => a.id === s.action)?.label ?? "link"} →
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TodoForm({
  todo,
  timeline,
  team,
  onSave,
  onCancel,
  onDelete,
}: {
  todo: Todo;
  timeline: TimelineItem[];
  team: Team | null;
  onSave: (t: Todo) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [t, setT] = useState<Todo>(todo);
  const set = (patch: Partial<Todo>) => setT((x) => ({ ...x, ...patch }));
  const setStep = (i: number, patch: Partial<TodoStep>) => set({ steps: t.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>{todo.id ? "Edit To-Do" : "New To-Do"}</h2>
        <button className="link" onClick={onCancel}>
          Close
        </button>
      </div>
      <label className="field">
        <span>Title</span>
        <input autoFocus value={t.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Film the teaser" />
      </label>
      <div className="row">
        <label className="field">
          <span>Due</span>
          <input type="date" value={t.due ?? ""} onChange={(e) => set({ due: e.target.value || null })} />
        </label>
        <label className="field">
          <span>Project</span>
          <ProjectSelect team={team} value={t.project} onChange={(project) => set({ project })} />
        </label>
        <label className="field">
          <span>Part of</span>
          <select value={t.timelineId ?? ""} onChange={(e) => set({ timelineId: e.target.value || null })}>
            <option value="">Nothing</option>
            {timeline.map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="field">
        <span>Who's doing it</span>
        <PersonPicker team={team} value={t.assignee} onChange={(assignee) => set({ assignee })} />
      </div>
      <div className="field">
        <span>Steps</span>
        {t.steps.map((s, i) => (
          <div key={i} className="row step-edit">
            <input value={s.title} onChange={(e) => setStep(i, { title: e.target.value })} placeholder={`Step ${i + 1}`} />
            <select value={s.action ?? ""} onChange={(e) => setStep(i, { action: e.target.value || null })}>
              <option value="">No link</option>
              {STEP_ACTIONS.map((a) => (
                <option key={a.id} value={a.id}>
                  Opens {a.label}
                </option>
              ))}
            </select>
            <button className="link" onClick={() => set({ steps: t.steps.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <div>
          <button onClick={() => set({ steps: [...t.steps, { title: "", done: false, action: null }] })}>+ Add step</button>
        </div>
      </div>
      <label className="field">
        <span>Notes</span>
        <textarea rows={2} value={t.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
      </label>
      <div className="row end">
        {onDelete && (
          <button className="danger" onClick={onDelete}>
            Delete
          </button>
        )}
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={() => onSave(t)} disabled={!t.title.trim()}>
          Save
        </button>
      </div>
    </div>
  );
}
