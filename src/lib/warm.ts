import { api, OverviewItem, Post } from "../api";
import { addDays, startOfWeek } from "./dates";
import { getKept, setKept } from "./kept";
import { loadPlanner } from "./planner";
import { loadTeam } from "./team";

export const postsKey = (groupId: string, weekStart: Date) => `${groupId}:week:${weekStart.toDateString()}`;
export const overviewKey = (groupId: string, days: number) => `${groupId}:overview:${days}`;

/** Reads what the main screens show from this computer at launch, so each opens already filled in. */
export function warmScreens(groupId: string) {
  loadPlanner(groupId).catch(() => {});
  loadTeam(groupId).catch(() => {});
  const week = startOfWeek(new Date());
  api
    .listPosts(groupId, week, new Date(addDays(week, 7).getTime() - 1), true)
    .then((r) => {
      if (r.data.length && !getKept(postsKey(groupId, week))) setKept<Post[]>(postsKey(groupId, week), r.data);
    })
    .catch(() => {});
  api
    .analyticsOverview(groupId, 30)
    .then((items) => {
      if (!getKept(overviewKey(groupId, 30))) setKept<OverviewItem[]>(overviewKey(groupId, 30), items);
    })
    .catch(() => {});
}
