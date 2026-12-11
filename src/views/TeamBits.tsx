import { Person, Team } from "../api";
import { colourVar, openProjects, personFor, useProjectFilter, useTeam } from "../lib/team";

/** A person's colour with their initial; the name shows on hover and to screen readers. */
export function PersonBadge({ person, name, size = "small" }: { person?: Person; name?: string | null; size?: "small" | "big" }) {
  if (!person && !name) return null;
  const label = person?.name ?? name ?? "";
  return (
    <span className={`person-badge ${size}`} style={{ background: colourVar(person?.color) }} title={label} aria-label={label}>
      {label.trim()[0]?.toUpperCase()}
    </span>
  );
}

/** Pick who a To-Do is for: one pill per person, in their colour. */
export function PersonPicker({ team, value, onChange }: { team: Team | null; value?: string | null; onChange: (id: string | null) => void }) {
  const current = personFor(team, value);
  const typed = value && !current ? value : null;
  return (
    <div className="person-picker" role="radiogroup" aria-label="Who">
      <button type="button" role="radio" aria-checked={!value} className={!value ? "on" : ""} onClick={() => onChange(null)}>
        Nobody yet
      </button>
      {(team?.people ?? []).map((p) => (
        <button
          key={p.id}
          type="button"
          role="radio"
          aria-checked={current?.id === p.id}
          className={current?.id === p.id ? "on" : ""}
          style={{ ["--pc" as string]: colourVar(p.color) }}
          onClick={() => onChange(p.id)}
        >
          <span className="swatch" aria-hidden />
          {p.name}
        </button>
      ))}
      {typed && (
        <button type="button" role="radio" aria-checked className="on">
          {typed}
        </button>
      )}
    </div>
  );
}

/** "All projects ▾" at the top of Schedule, To-Do and Timeline. */
export function ProjectFilter({ groupId, onManage }: { groupId: string; onManage: () => void }) {
  const team = useTeam(groupId);
  const [filter, setFilter] = useProjectFilter(groupId);
  const projects = openProjects(team);
  const archived = (team?.projects ?? []).filter((p) => p.archived && p.id === filter);
  return (
    <label className="project-filter" title="Show one project">
      <span className="sr-only">Project</span>
      <select
        value={filter}
        onChange={(e) => {
          if (e.target.value === "__manage") onManage();
          else setFilter(e.target.value);
        }}
      >
        <option value="">All projects</option>
        {[...projects, ...archived].map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        {projects.length > 0 && <option value="none">No project</option>}
        <option value="__manage">{projects.length ? "Edit projects…" : "Add a project…"}</option>
      </select>
    </label>
  );
}

/** A project dropdown for forms. */
export function ProjectSelect({ team, value, onChange }: { team: Team | null; value?: string | null; onChange: (id: string | null) => void }) {
  const projects = openProjects(team);
  const gone = value && !projects.some((p) => p.id === value) ? team?.projects.find((p) => p.id === value) : undefined;
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">No project</option>
      {[...projects, ...(gone ? [gone] : [])].map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}
