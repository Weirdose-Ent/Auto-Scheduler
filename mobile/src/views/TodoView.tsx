import { useState } from "react";
import { Snapshot, Todo, TodoStep } from "../snapshot";
import { shortDate, todayKey } from "../format";
import { changed, Editor, nameOf } from "../edit";
import { defaultProject, inProject, ProjectPills, projectsOf, useProject } from "./Projects";
import Sheet, { AddButton, EditIcon, Field } from "./Sheet";

export default function TodoView({ snap, edit }: { snap: Snapshot; edit: Editor | null }) {
  const [showDone, setShowDone] = useState(false);
  const [mine, setMine] = useState(false);
  const [editing, setEditing] = useState<Todo | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timeline = new Map(snap.timeline.map((t) => [t.id, t]));
  const projects = projectsOf(snap, edit);
  const [project, setProject] = useProject(snap.group.id, projects);
  const whose = mine && edit?.me ? snap.todos.filter((t) => t.assignee === edit.me) : snap.todos;
  const todos = whose.filter((t) => inProject(project, t.project));
  const open = todos.filter((t) => !t.done).sort(byDue);
  const done = todos.filter((t) => t.done);

  const run = (work: Promise<void>) => {
    setError(null);
    work.catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  const card = (t: Todo) => (
    <TodoCard
      key={t.id}
      todo={t}
      project={project ? undefined : projects.find((p) => p.id === t.project)?.name}
      linked={t.timelineId ? timeline.get(t.timelineId)?.title : undefined}
      onTick={edit ? () => run(edit.saveTodo(t.id, { done: !t.done })) : undefined}
      onStep={edit ? (s, index) => run(edit.saveTodo(t.id, { tickStep: { index, title: s.title, done: !s.done } })) : undefined}
      onEdit={edit ? () => setEditing(t) : undefined}
    />
  );

  return (
    <section>
      <h1>To-Do</h1>
      {error && <div className="banner danger" role="alert">{error}</div>}
      {snap.todos.length === 0 ? (
        <div className="empty">No To-Dos yet.</div>
      ) : (
        <>
          <ProjectPills projects={projects} value={project} onChange={setProject} count={(p) => whose.filter((t) => !t.done && inProject(p, t.project)).length} />
          {edit?.me ? (
            <div className="filters" role="group" aria-label="Whose">
              <button className={mine ? "pill" : "pill on"} aria-pressed={!mine} onClick={() => setMine(false)}>Everyone</button>
              <button className={mine ? "pill on" : "pill"} aria-pressed={mine} onClick={() => setMine(true)}>Mine</button>
            </div>
          ) : (
            <p className="muted">{open.length} open · {done.length} done</p>
          )}
          {open.length === 0 && <div className="empty">{todos.length || !project ? "All clear." : "No To-Dos here yet."}</div>}
          {open.map(card)}
          {done.length > 0 && (
            <button className="link-btn" onClick={() => setShowDone(!showDone)}>
              {showDone ? "Hide done" : `Show ${done.length} done`}
            </button>
          )}
          {showDone && done.map(card)}
        </>
      )}
      {edit && <AddButton label="New To-Do" onClick={() => setEditing("new")} />}
      {edit && editing && <TodoForm todo={editing === "new" ? null : editing} snap={snap} edit={edit} startIn={defaultProject(project)} onClose={() => setEditing(null)} />}
    </section>
  );
}

function byDue(a: Todo, b: Todo) {
  return (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.title.localeCompare(b.title);
}

function TodoCard({ todo, project, linked, onTick, onStep, onEdit }: {
  todo: Todo;
  project?: string;
  linked?: string;
  onTick?: () => void;
  onStep?: (s: TodoStep, index: number) => void;
  onEdit?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const steps = todo.steps ?? [];
  const stepsDone = steps.filter((s) => s.done).length;
  const overdue = !todo.done && todo.due && todo.due.slice(0, 10) < todayKey();
  const more = steps.length > 0 || !!todo.notes;
  return (
    <article className={todo.done ? "card todo done" : "card todo"}>
      <div className="todo-row">
        <button className="tick-btn" role="checkbox" aria-checked={todo.done} aria-label={todo.title} disabled={!onTick} onClick={onTick}>
          <span className={todo.done ? "tick on" : "tick"} />
        </button>
        <button className="todo-head" onClick={() => (more ? setOpen(!open) : onEdit?.())} aria-expanded={more ? open : undefined}>
          <span className="todo-title">{todo.title}</span>
          {steps.length > 0 && <span className="muted small">{stepsDone}/{steps.length}</span>}
        </button>
        {onEdit && <button className="icon-btn quiet" onClick={onEdit} aria-label={`Edit ${todo.title}`}><EditIcon /></button>}
      </div>
      <div className="todo-meta">
        {todo.due && <span className={overdue ? "due overdue" : "due"}>Due {shortDate(todo.due)}</span>}
        {todo.assignee && <span>{todo.assignee}</span>}
        {project && <span className="in-project">{project}</span>}
        {linked && <span className="linked">{linked}</span>}
      </div>
      {open && todo.notes && <p className="notes">{todo.notes}</p>}
      {open && steps.length > 0 && (
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={i} className={s.done ? "done" : ""}>
              <button className="step-btn" role="checkbox" aria-checked={s.done} disabled={!onStep} onClick={() => onStep?.(s, i)}>
                <span className={s.done ? "tick sm on" : "tick sm"} />
                {s.title}
              </button>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

function TodoForm({ todo, snap, edit, startIn, onClose }: { todo: Todo | null; snap: Snapshot; edit: Editor; startIn: string | null; onClose: () => void }) {
  const [before] = useState(() => ({
    title: todo?.title ?? "",
    due: todo?.due?.slice(0, 10) ?? null,
    // The list shows names; what's saved is the person's id.
    assignee: edit.people.find((p) => p.name === todo?.assignee)?.id ?? todo?.assignee ?? null,
    notes: todo?.notes ?? "",
    steps: todo?.steps ?? [],
    timelineId: todo?.timelineId ?? null,
    project: todo ? todo.project ?? null : startIn,
  }));
  const [t, setT] = useState(before);
  const set = (patch: Partial<typeof t>) => setT((x) => ({ ...x, ...patch }));
  const setStep = (i: number, title: string) => set({ steps: t.steps.map((s, j) => (j === i ? { ...s, title } : s)) });
  const known = !t.assignee || edit.people.some((p) => p.id === t.assignee);

  async function save() {
    const changes = todo ? changed(before, t) : t;
    if (Object.keys(changes).length) await edit.saveTodo(todo?.id ?? null, changes);
  }

  return (
    <Sheet title={todo ? "Edit To-Do" : "New To-Do"} onClose={onClose} onSave={save} canSave={!!t.title.trim()} onDelete={todo ? () => edit.remove("todo", todo.id) : undefined}>
      <Field label="Title">
        <input autoFocus={!todo} value={t.title} maxLength={300} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Film the teaser" />
      </Field>
      <Field label="Due">
        <input type="date" value={t.due ?? ""} onChange={(e) => set({ due: e.target.value || null })} />
      </Field>
      <div className="field" role="group" aria-label="Who's doing it">
        <span>Who's doing it</span>
        <div className="people">
          {[...edit.people, ...(known ? [] : [{ id: t.assignee!, name: nameOf(edit.people, t.assignee)!, color: "grey" }])].map((p) => (
            <button key={p.id} type="button" className={t.assignee === p.id ? `pill on p-${p.color}` : `pill p-${p.color}`} aria-pressed={t.assignee === p.id} onClick={() => set({ assignee: t.assignee === p.id ? null : p.id })}>
              {p.name}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span>Steps</span>
        {t.steps.map((s, i) => (
          <div key={i} className="step-edit">
            <input value={s.title} maxLength={300} aria-label={`Step ${i + 1}`} placeholder={`Step ${i + 1}`} onChange={(e) => setStep(i, e.target.value)} />
            <button type="button" className="icon-btn quiet" aria-label={`Remove step ${i + 1}`} onClick={() => set({ steps: t.steps.filter((_, j) => j !== i) })}>
              <svg viewBox="0 0 24 24" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
        ))}
        <button type="button" className="link-btn left" onClick={() => set({ steps: [...t.steps, { title: "", done: false }] })}>+ Add step</button>
      </div>
      {snap.timeline.length > 0 && (
        <Field label="Part of">
          <select value={t.timelineId ?? ""} onChange={(e) => set({ timelineId: e.target.value || null })}>
            <option value="">Nothing</option>
            {snap.timeline.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
          </select>
        </Field>
      )}
      <ProjectField edit={edit} value={t.project} onChange={(project) => set({ project })} />
      <Field label="Notes">
        <textarea rows={3} value={t.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
    </Sheet>
  );
}

export function ProjectField({ edit, value, onChange }: { edit: Editor; value: string | null; onChange: (id: string | null) => void }) {
  if (!edit.projects.length) return null;
  return (
    <Field label="Project">
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">None</option>
        {edit.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        {value && !edit.projects.some((p) => p.id === value) && <option value={value}>A finished project</option>}
      </select>
    </Field>
  );
}
