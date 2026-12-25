/** The same time of day `n` days later. Adding 24 hours goes wrong when the clocks change. */
export function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** Midnight on the Monday of that week. */
export function startOfWeek(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return addDays(x, -((x.getDay() + 6) % 7));
}

/** For <input type="datetime-local">. */
export function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const day = (iso: string) => new Date(`${iso}T00:00:00`);

/** "Today", "Yesterday", "Sun 27 Dec": a YYYY-MM-DD date the way people say it. */
export function friendlyDay(iso: string, today: string) {
  const n = Math.round((day(iso).getTime() - day(today).getTime()) / 86400000);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  const otherYear = iso.slice(0, 4) !== today.slice(0, 4);
  return day(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: otherYear ? "numeric" : undefined });
}

/** "23 – 27 Dec" */
export function friendlyRange(from: string, to?: string | null) {
  const f = (iso: string) => day(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return to && to !== from ? `${f(from)} – ${f(to)}` : f(from);
}
