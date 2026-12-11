import { Snapshot, TimelineItem } from "../snapshot";
import { shortDate } from "../format";

const KIND_LABEL = { event: "Event", campaign: "Campaign", date: "Key date" } as const;

export default function TimelineView({ snap }: { snap: Snapshot }) {
  const today = new Date(new Date().toDateString());
  const items = [...snap.timeline].sort((a, b) => a.start.localeCompare(b.start));
  const current = items.filter((i) => new Date(i.end ?? i.start) >= today);
  const todosFor = (id: string) => snap.todos.filter((t) => t.timelineId === id);

  const months: { label: string; items: TimelineItem[] }[] = [];
  for (const i of current) {
    const label = new Date(i.start).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const last = months[months.length - 1];
    if (last?.label === label) last.items.push(i);
    else months.push({ label, items: [i] });
  }

  return (
    <section>
      <h1>Timeline</h1>
      {current.length === 0 && <div className="empty">No upcoming events, campaigns or dates yet.</div>}
      {months.map((m) => (
        <div key={m.label} className="month">
          <h2 className="day-head">{m.label}</h2>
          <ol className="timeline">
            {m.items.map((i) => {
              const live = new Date(i.start) <= new Date() && i.end && new Date(i.end) >= today;
              const todos = todosFor(i.id);
              const left = todos.filter((t) => !t.done).length;
              return (
                <li key={i.id} className={`tl-item k-${i.kind}`}>
                  <div className="tl-dot" />
                  <div className="card">
                    <div className="post-top">
                      <span className="tl-date">
                        {shortDate(i.start)}
                        {i.end && i.end.slice(0, 10) !== i.start.slice(0, 10) && ` – ${shortDate(i.end)}`}
                      </span>
                      <span className={`chip kind-${i.kind}`}>{KIND_LABEL[i.kind]}</span>
                      {live && <span className="state s-published">On now</span>}
                    </div>
                    <div className="todo-title">{i.title}</div>
                    {i.notes && <p className="caption muted">{i.notes}</p>}
                    {todos.length > 0 && (
                      <a className="small-link" href={`#/g/${encodeURIComponent(snap.group.id)}/todo`}>
                        {left === 0 ? `All ${todos.length} To-Dos done` : `${left} of ${todos.length} To-Dos left`}
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </section>
  );
}
