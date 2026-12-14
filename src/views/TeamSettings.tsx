import { Fragment, useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, Group, Team } from "../api";
import { COLOURS, colourVar, loadTeam, setTeam } from "../lib/team";

/** Settings → Team: who's in the group (each with a colour) and the group's projects. */
export default function TeamSettings({ group }: { group: Group | null }) {
  const [team, setDraft] = useState<Team | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!group) return;
    loadTeam(group.id)
      .then(setDraft)
      .catch((e) => setMsg({ kind: "error", text: String(e) }));
  }, [group]);

  if (!group) return <div className="panel"><p className="muted">Add a group first.</p></div>;
  if (!team) return <div className="panel"><p className="muted">Getting the team…</p></div>;

  const set = (patch: Partial<Team>) => {
    setDraft({ ...team, ...patch });
    setMsg(null);
  };
  const setPerson = (i: number, patch: Partial<Team["people"][number]>) =>
    set({ people: team.people.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const setProject = (i: number, patch: Partial<Team["projects"][number]>) =>
    set({ projects: team.projects.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const nextColour = () => COLOURS.find((c) => !team.people.some((p) => p.color === c)) ?? "grey";

  async function save() {
    if (!group || !team) return;
    setBusy(true);
    try {
      const saved = await api.saveTeam(group.id, team);
      setTeam(group.id, saved);
      setDraft(saved);
      setMsg({ kind: "ok", text: `Saved. Everyone in ${group.name} gets it the next time their app syncs.` });
    } catch (e) {
      setMsg({ kind: "error", text: String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel team-settings">
      <h2>People</h2>
      <p className="muted">Each person's colour shows on the To-Dos they're doing.</p>
      <div className="team-list">
        {team.people.map((p, i) => (
          <div key={i} className="team-row">
            <span className="person-badge big" style={{ background: colourVar(p.color) }} aria-hidden>
              {p.name.trim()[0]?.toUpperCase() ?? "?"}
            </span>
            <input value={p.name} onChange={(e) => setPerson(i, { name: e.target.value })} placeholder="Name" aria-label="Name" />
            <div className="swatches" role="radiogroup" aria-label={`${p.name || "Their"} colour`}>
              {COLOURS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={p.color === c}
                  aria-label={c}
                  title={c[0].toUpperCase() + c.slice(1)}
                  className={p.color === c ? "swatch-btn on" : "swatch-btn"}
                  style={{ background: colourVar(c) }}
                  onClick={() => setPerson(i, { color: c })}
                />
              ))}
            </div>
            <button className="link" onClick={() => set({ people: team.people.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="row">
        <button onClick={() => set({ people: [...team.people, { id: "", name: "", color: nextColour() }] })}>+ Add someone</button>
      </div>

      <h2 className="spaced">Projects</h2>
      <p className="muted">Keep different pieces of work apart. Pick a project at the top of Schedule, To-Do or Timeline to see just that one.</p>
      <div className="team-list">
        {team.projects.length === 0 && <p className="muted">No projects yet.</p>}
        {team.projects.map((p, i) => (
          <div key={i} className={p.archived ? "team-row archived" : "team-row"}>
            <input value={p.name} onChange={(e) => setProject(i, { name: e.target.value })} placeholder="e.g. Winter drop" aria-label="Project name" />
            <label className="check">
              <input type="checkbox" checked={!!p.archived} onChange={(e) => setProject(i, { archived: e.target.checked })} />
              Finished
            </label>
            <button className="link" onClick={() => set({ projects: team.projects.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="row">
        <button onClick={() => set({ projects: [...team.projects, { id: "", name: "" }] })}>+ Add a project</button>
      </div>

      {msg && <div className={`banner ${msg.kind}`}>{msg.text}</div>}
      <div className="row end">
        <button className="primary" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>

      <details className="advanced">
        <summary>Advanced</summary>
        <p className="note">
          The team is kept as a JSON file in this group's folder and shared through the group's calendar. You can edit the file by
          hand; the app picks up the change next time it syncs. Colours: {COLOURS.join(", ")}.
        </p>
        <p className="note">Shared-calendar sign-in for each person, so their reminders only cover their own To-Dos:</p>
        <div className="kv">
          {team.people.map((p, i) => (
            <Fragment key={i}>
              <span>{p.name || "New person"}</span>
              <input
                value={p.login ?? ""}
                onChange={(e) => setPerson(i, { login: e.target.value })}
                placeholder="e.g. JemW"
                aria-label={`${p.name} calendar sign-in`}
              />
            </Fragment>
          ))}
        </div>
        <p className="note">
          Phone site email for each person. Only the people listed here can open this group on view.weirdose.com, so other
          groups' people never see it. Use the email they sign in to the phone site with.
        </p>
        <div className="kv">
          {team.people.map((p, i) => (
            <Fragment key={i}>
              <span>{p.name || "New person"}</span>
              <input
                type="email"
                value={p.email ?? ""}
                onChange={(e) => setPerson(i, { email: e.target.value })}
                placeholder="name@example.com"
                aria-label={`${p.name} phone site email`}
              />
            </Fragment>
          ))}
        </div>
        <div className="row">
          <button onClick={async () => revealItemInDir(await api.teamFile(group.id))}>Show the team file</button>
        </div>
      </details>
    </div>
  );
}
