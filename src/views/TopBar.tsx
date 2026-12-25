import { ReactNode } from "react";

/** The same bar at the top of every screen: title and date on the left, filters and the main button on the right. */
export default function TopBar({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <header className="view-head">
      <div className="view-title">
        <h1>{title}</h1>
        {note}
      </div>
      {children && <div className="row">{children}</div>}
    </header>
  );
}

/** "21 – 27 Dec ‹ › Today" beside the title. */
export function Period({ label, onBack, onForward, onNow, now }: { label: string; onBack: () => void; onForward: () => void; onNow?: () => void; now: string }) {
  return (
    <div className="period">
      <span>{label}</span>
      <button className="ghost" aria-label="Earlier" onClick={onBack}>
        ‹
      </button>
      <button className="ghost" aria-label="Later" onClick={onForward}>
        ›
      </button>
      {onNow && (
        <button className="ghost wide" onClick={onNow}>
          {now}
        </button>
      )}
    </div>
  );
}
