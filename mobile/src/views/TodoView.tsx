import { useState } from "react";
import { Snapshot, Todo } from "../snapshot";
import { shortDate } from "../format";

export default function TodoView({ snap }: { snap: Snapshot }) {
  const [showDone, setShowDone] = useState(false);
  const timeline = new Map(snap.timeline.map((t) => [t.id, t]));
  const open = snap.todos.filter((t) => !t.done).sort(byDue);
  const done = snap.todos.filter((t) => t.done);

  if (snap.todos.length === 0)
    return (
      <section>
        <h1>To-Do</h1>
        <div className="empty">No To-Dos yet. They appear here once they're added in the desktop app.</div>
      </section>
    );

  return (
    <section>
      <h1>To-Do</h1>
      <p className="muted">{open.length} open · {done.length} done</p>
      {open.map((t) => <TodoCard key={t.id} todo={t} linked={t.timelineId ? timeline.get(t.timelineId)?.title : undefined} />)}
      {done.length > 0 && (
        <button className="link-btn" onClick={() => setShowDone(!showDone)}>
          {showDone ? "Hide done" : `Show ${done.length} done`}
        </button>
      )}
      {showDone && done.map((t) => <TodoCard key={t.id} todo={t} />)}
    </section>
  );
}

function byDue(a: Todo, b: Todo) {
  return (a.due ?? "9999").localeCompare(b.due ?? "9999");
}

function TodoCard({ todo, linked }: { todo: Todo; linked?: string }) {
  const [open, setOpen] = useState(false);
  const steps = todo.steps ?? [];
  const stepsDone = steps.filter((s) => s.done).length;
  const overdue = !todo.done && todo.due && new Date(todo.due) < new Date(new Date().toDateString());
  return (
    <article className={todo.done ? "card todo done" : "card todo"}>
      <button className="todo-head" onClick={() => steps.length && setOpen(!open)} aria-expanded={steps.length ? open : undefined}>
        <span className={todo.done ? "tick on" : "tick"} aria-label={todo.done ? "Done" : "Not done"} />
        <span className="todo-title">{todo.title}</span>
        {steps.length > 0 && <span className="muted small">{stepsDone}/{steps.length}</span>}
      </button>
      <div className="todo-meta">
        {todo.due && <span className={overdue ? "due overdue" : "due"}>Due {shortDate(todo.due)}</span>}
        {todo.assignee && <span>{todo.assignee}</span>}
        {linked && <span className="linked">{linked}</span>}
      </div>
      {open && (
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={i} className={s.done ? "done" : ""}>
              <span className={s.done ? "tick sm on" : "tick sm"} />
              {s.title}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
