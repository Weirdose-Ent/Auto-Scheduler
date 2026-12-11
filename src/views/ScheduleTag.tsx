/** "Schedule this" on a To-Do or Timeline item, or when it's already scheduled, when it goes out. */
export default function ScheduleTag({ postAt, onSchedule, onOpen }: { postAt?: string | null; onSchedule: () => void; onOpen: () => void }) {
  if (postAt) {
    const d = new Date(postAt);
    const label = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) + " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    return (
      <button className="sched-tag on" onClick={onOpen} title="Open in Schedule">
        Scheduled · {label}
      </button>
    );
  }
  return (
    <button className="sched-tag" onClick={onSchedule}>
      Schedule this
    </button>
  );
}
