import { useState } from "react";
import { Snapshot, TimelineItem } from "../snapshot";
import { shortDate, todayKey } from "../format";
import { changed, Editor } from "../edit";
import { defaultProject, inProject, ProjectPills, projectsOf, useProject } from "./Projects";
import Sheet, { AddButton, EditIcon, Field } from "./Sheet";
import { ProjectField } from "./TodoView";

const KIND_LABEL = { event: "Event", campaign: "Campaign", date: "Key date" } as const;

export default function TimelineView({ snap, edit }: { snap: Snapshot; edit: Editor | null }) {
  const [editing, setEditing] = useState<TimelineItem | "new" | null>(null);
  const today = new Date(new Date().toDateString());
  const items = [...snap.timeline].sort((a, b) => a.start.localeCompare(b.start));
  const upcoming = items.filter((i) => new Date(i.end ?? i.start) >= today);
  const projects = projectsOf(snap, edit);
  const [project, setProject] = useProject(snap.group.id, projects);
  const current = upcoming.filter((i) => inProject(project, i.project));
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
      <ProjectPills projects={projects} value={project} onChange={setProject} count={(p) => upcoming.filter((i) => inProject(p, i.project)).length} />
      {current.length === 0 && <div className="empty">{project && upcoming.length ? "Nothing coming up here." : "No upcoming events, campaigns or dates yet."}</div>}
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
                      {edit && <button className="icon-btn quiet corner" onClick={() => setEditing(i)} aria-label={`Edit ${i.title}`}><EditIcon /></button>}
                    </div>
                    <div className="todo-title">{i.title}</div>
                    {i.notes && <p className="caption muted">{i.notes}</p>}
                    {todos.length > 0 && (
                      // Its To-Dos can be in another project, so make sure they'll show.
                      <a className="small-link" href={`#/g/${encodeURIComponent(snap.group.id)}/todo`} onClick={() => todos.some((t) => !inProject(project, t.project)) && setProject("")}>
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
      {edit && <AddButton label="Add to the Timeline" onClick={() => setEditing("new")} />}
      {edit && editing && <ItemForm item={editing === "new" ? null : editing} edit={edit} startIn={defaultProject(project)} todos={editing === "new" ? 0 : todosFor(editing.id).length} onClose={() => setEditing(null)} />}
    </section>
  );
}

function ItemForm({ item, edit, startIn, todos, onClose }: { item: TimelineItem | null; edit: Editor; startIn: string | null; todos: number; onClose: () => void }) {
  const [before] = useState(() => ({
    title: item?.title ?? "",
    kind: item?.kind ?? ("event" as TimelineItem["kind"]),
    start: item?.start.slice(0, 10) ?? todayKey(),
    end: item?.end?.slice(0, 10) ?? null,
    notes: item?.notes ?? "",
    project: item ? item.project ?? null : startIn,
  }));
  const [i, setI] = useState(before);
  const set = (patch: Partial<typeof i>) => setI((x) => ({ ...x, ...patch }));
  const backwards = !!i.end && i.end < i.start;

  async function save() {
    const changes = item ? changed(before, i) : i;
    if (Object.keys(changes).length) await edit.saveItem(item?.id ?? null, changes);
  }

  return (
    <Sheet
      title={item ? "Edit" : "Add to the Timeline"}
      onClose={onClose}
      onSave={save}
      canSave={!!i.title.trim() && !!i.start && !backwards}
      onDelete={item ? () => edit.remove("timeline", item.id) : undefined}
      deleteAsk={todos ? `Tap again to delete (its ${todos} To-Do${todos === 1 ? "" : "s"} will stay)` : undefined}
    >
      <div className="filters flush" role="group" aria-label="Kind">
        {(["event", "campaign", "date"] as const).map((k) => (
          <button key={k} type="button" className={i.kind === k ? "pill on" : "pill"} aria-pressed={i.kind === k} onClick={() => set({ kind: k })}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      <Field label="Title">
        <input autoFocus={!item} value={i.title} maxLength={300} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Podcast recording" />
      </Field>
      <div className="two">
        <Field label="Starts">
          <input type="date" required value={i.start} onChange={(e) => set({ start: e.target.value })} />
        </Field>
        <Field label="Ends (optional)">
          <input type="date" min={i.start} value={i.end ?? ""} onChange={(e) => set({ end: e.target.value || null })} />
        </Field>
      </div>
      {backwards && <p className="post-error">The end date is before the start.</p>}
      <ProjectField edit={edit} value={i.project} onChange={(project) => set({ project })} />
      <Field label="Notes">
        <textarea rows={3} value={i.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
    </Sheet>
  );
}
