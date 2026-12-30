import { useEffect, useRef, useState } from "react";
import { Project, Snapshot } from "../snapshot";
import { Editor } from "../edit";
import { todayKey } from "../format";

// Which project To-Do and Timeline show: "" is all, "none" is items with no
// project. Same rule as the desktop app (src/lib/team.ts).
export const inProject = (filter: string, project?: string | null) => !filter || (filter === "none" ? !project : project === filter);

/** The project a new item starts in: the one being looked at, if any. */
export const defaultProject = (filter: string) => (filter && filter !== "none" ? filter : null);

/** Copies from before the app sent project names only have ids, which are made from the names. */
const nameFromId = (id: string) => (id.charAt(0).toUpperCase() + id.slice(1)).replace(/-/g, " ");

/** The projects to offer. A finished one stays only while it still has something open. */
export function projectsOf(snap: Snapshot, edit: Editor | null): Project[] {
  const known = new Map<string, Project>();
  for (const p of [...(snap.projects ?? []), ...(edit?.projects ?? [])]) known.set(p.id, p);
  const today = todayKey();
  const using = [...snap.todos.filter((t) => !t.done), ...snap.timeline.filter((i) => (i.end ?? i.start).slice(0, 10) >= today)].flatMap((x) => (x.project ? [x.project] : []));
  const extra = [...new Set(using)].filter((id) => !known.has(id)).sort();
  return [...[...known.values()].filter((p) => !p.archived || using.includes(p.id)), ...extra.map((id) => ({ id, name: nameFromId(id) }))];
}

/** Remembered on this phone for each group, and shared by To-Do and Timeline. */
export function useProject(groupId: string, projects: Project[]): [string, (v: string) => void] {
  const key = `project:${groupId}`;
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  });
  const set = (v: string) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      // Private browsing: it lasts until the screen changes.
    }
  };
  // A project that's gone would hide everything with no way to tell why.
  const there = projects.length > 0 && (value === "none" || projects.some((p) => p.id === value));
  return [there ? value : "", set];
}

export function ProjectPills({ projects, value, onChange, count }: { projects: Project[]; value: string; onChange: (v: string) => void; count: (filter: string) => number }) {
  const row = useRef<HTMLDivElement>(null);
  // Brings the chosen one into view when the row is longer than the screen.
  useEffect(() => {
    const el = row.current;
    const on = el?.querySelector<HTMLElement>(".on");
    if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
  }, [value]);
  if (!projects.length) return null;
  return (
    <div className="filters projects" role="group" aria-label="Project" ref={row}>
      {[{ id: "", name: "All" }, ...projects, { id: "none", name: "No project" }].map((p) => (
        <button key={p.id} className={value === p.id ? "pill on" : "pill"} aria-pressed={value === p.id} onClick={() => onChange(p.id)}>
          {p.name} <span className="n">{count(p.id)}</span>
        </button>
      ))}
    </div>
  );
}
