import { useMemo } from "react";
import { api, TimelineItem, Todo } from "../api";
import { setKept, useKept } from "./kept";
import { toast } from "./toast";

/** One copy of each group's To-Dos and Timeline, shared by Schedule, To-Do and Timeline. */
const todosKey = (groupId: string) => `${groupId}:todos`;
const timelineKey = (groupId: string) => `${groupId}:timeline`;
const LEAVING = "planner:leaving";

let leaving: string[] = [];
const setLeaving = (ids: string[]) => setKept(LEAVING, (leaving = ids));

const NONE: never[] = [];

export async function loadPlanner(groupId: string) {
  const [todos, timeline] = await Promise.all([api.listTodos(groupId), api.listTimeline(groupId)]);
  setKept(todosKey(groupId), todos);
  setKept(timelineKey(groupId), timeline);
}

export function usePlanner(groupId: string) {
  const [todos] = useKept<Todo[]>(todosKey(groupId));
  const [timeline] = useKept<TimelineItem[]>(timelineKey(groupId));
  const [gone = NONE] = useKept<string[]>(LEAVING);
  return useMemo(
    () => ({
      loaded: !!todos && !!timeline,
      todos: (todos ?? NONE).filter((t) => !gone.includes(t.id)),
      timeline: (timeline ?? NONE).filter((i) => !gone.includes(i.id)),
    }),
    [todos, timeline, gone],
  );
}

const UNDO_MS = 6000;

/**
 * Takes the item off the screen now and deletes it for real once the chance to undo has
 * passed. Quitting the app before then keeps the item, which is the safe way to be wrong.
 */
export function deleteWithUndo(groupId: string, kind: "todo" | "timeline", item: { id: string; title: string }) {
  setLeaving([...leaving, item.id]);
  const back = () => setLeaving(leaving.filter((id) => id !== item.id));
  const timer = window.setTimeout(async () => {
    try {
      await (kind === "todo" ? api.deleteTodo : api.deleteTimelineItem)(groupId, item.id);
      await loadPlanner(groupId);
      back();
      api.syncPlanner(groupId).catch(() => {});
    } catch (e) {
      back();
      toast(`Couldn't delete "${item.title}". ${e}`);
    }
  }, UNDO_MS);
  toast(`Deleted "${item.title}"`, {
    ms: UNDO_MS,
    undo: () => {
      window.clearTimeout(timer);
      back();
    },
  });
}
