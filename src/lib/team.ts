import { useEffect, useSyncExternalStore } from "react";
import { api, Person, Project, Team } from "../api";

/** The colours a person can have (styles.css has a light and a dark shade of each). */
export const COLOURS = ["blue", "pink", "red", "orange", "amber", "green", "teal", "purple", "grey"] as const;
export const colourVar = (c?: string | null) => `var(--person-${c && (COLOURS as readonly string[]).includes(c) ? c : "grey"})`;

// One copy of each group's team, shared by every screen.
const teams: Record<string, Team> = {};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export async function loadTeam(groupId: string) {
  teams[groupId] = await api.getTeam(groupId);
  emit();
  return teams[groupId];
}

export function setTeam(groupId: string, team: Team) {
  teams[groupId] = team;
  emit();
}

/** The group's people and projects; loads once, then updates everywhere when saved or synced. */
export function useTeam(groupId: string): Team | null {
  const team = useSyncExternalStore(subscribe, () => teams[groupId] ?? null);
  useEffect(() => {
    if (!teams[groupId]) loadTeam(groupId).catch(() => {});
  }, [groupId]);
  return team;
}

/** Finds who a To-Do is for: by id, or by name for older To-Dos that hold a typed name. */
export function personFor(team: Team | null, who?: string | null): Person | undefined {
  if (!who || !team) return undefined;
  const w = who.trim().toLowerCase();
  return team.people.find((p) => p.id === who || p.name.toLowerCase() === w);
}

export const projectName = (team: Team | null, id?: string | null) => (id ? team?.projects.find((p) => p.id === id)?.name : undefined);
export const openProjects = (team: Team | null): Project[] => (team?.projects ?? []).filter((p) => !p.archived);

// Which project the Schedule, To-Do and Timeline show: "" is all, "none" is items with no project.
const key = (groupId: string) => `project:${groupId}`;
export function useProjectFilter(groupId: string): [string, (v: string) => void] {
  const value = useSyncExternalStore(subscribe, () => localStorage.getItem(key(groupId)) ?? "");
  return [
    value,
    (v: string) => {
      localStorage.setItem(key(groupId), v);
      emit();
    },
  ];
}

export const inProject = (filter: string, project?: string | null) => !filter || (filter === "none" ? !project : project === filter);

/** The project a new item or post starts in: the one being looked at, if any. */
export const defaultProject = (filter: string) => (filter && filter !== "none" ? filter : null);

/** A post's project: set on the post itself, or taken from the To-Do or Timeline item it was made from. */
export function postProjectId(
  team: Team | null,
  postId: string,
  linked: { postId?: string | null; project?: string | null }[],
): string | null {
  return team?.postProjects?.[postId] ?? linked.find((x) => x.postId === postId)?.project ?? null;
}
