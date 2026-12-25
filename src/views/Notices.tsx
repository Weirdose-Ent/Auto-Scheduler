import { useEffect, useRef } from "react";
import { Question, QUESTION } from "../lib/ask";
import { useKept } from "../lib/kept";
import { dismiss, Toast, TOASTS } from "../lib/toast";

/** The app's own "Are you sure?" box and the short messages at the bottom of the window. */
export default function Notices() {
  const [question] = useKept<Question | null>(QUESTION);
  const [toasts = []] = useKept<Toast[]>(TOASTS);
  return (
    <>
      {question && <Ask key={question.title} q={question} />}
      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span>{t.text}</span>
            {t.undo && (
              <button
                onClick={() => {
                  t.undo!();
                  dismiss(t.id);
                }}
              >
                Undo
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function Ask({ q }: { q: Question }) {
  const ref = useRef<HTMLDialogElement>(null);
  // showModal keeps the keyboard inside the box and closes it on Esc.
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="ask"
      aria-labelledby="ask-title"
      onCancel={(e) => {
        e.preventDefault();
        q.answer(false);
      }}
      onClick={(e) => e.target === ref.current && q.answer(false)}
    >
      <div className="ask-body">
        <h2 id="ask-title">{q.title}</h2>
        {q.body && <p>{q.body}</p>}
        <div className="row end">
          <button autoFocus={q.danger} onClick={() => q.answer(false)}>
            {q.no ?? "Cancel"}
          </button>
          <button autoFocus={!q.danger} className={q.danger ? "primary destructive" : "primary"} onClick={() => q.answer(true)}>
            {q.yes}
          </button>
        </div>
      </div>
    </dialog>
  );
}
