import { useEffect, useState } from "react";
import { pushState, PushState, topics, Topics, turnOff, turnOn } from "../push";

export default function Notifications({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<PushState | null>(null);
  const [want, setWant] = useState<Topics>(topics);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    pushState().then(setState).catch(() => setState("unsupported"));
  }, []);

  async function run(job: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setState(await pushState().catch(() => "unsupported" as const));
      setBusy(false);
    }
  }

  function pick(patch: Partial<Topics>) {
    const next = { ...want, ...patch };
    // Nothing left to hear about is the same as off.
    if (state === "on") {
      run(async () => {
        await (next.todos || next.posts ? turnOn(next) : turnOff());
        setWant(next.todos || next.posts ? next : { todos: true, posts: true });
      });
    } else setWant(next);
  }

  return (
    <section className="card bell" aria-label="Notifications">
      <div className="bell-head">
        <h2>Notifications on this phone</h2>
        <button className="link-btn" onClick={onClose}>Close</button>
      </div>
      {state === "add-to-home" && (
        <p>On an iPhone, add Daily Dose to your Home Screen first: tap Share, then <strong>Add to Home Screen</strong>. Open it from there and tap the bell again.</p>
      )}
      {state === "unsupported" && <p>This browser can't show notifications.</p>}
      {state === "blocked" && <p>Notifications are blocked for Daily Dose. Allow them in your phone's settings, then come back here.</p>}
      {(state === "on" || state === "off") && (
        <>
          <label className="bell-row">
            <input type="checkbox" checked={want.todos} disabled={busy} onChange={(e) => pick({ todos: e.target.checked })} />
            <span>To-Dos <span className="muted small">new ones for you, due today and overdue</span></span>
          </label>
          <label className="bell-row">
            <input type="checkbox" checked={want.posts} disabled={busy} onChange={(e) => pick({ posts: e.target.checked })} />
            <span>Posts that fail to go out</span>
          </label>
          <button className="button" disabled={busy || (state === "off" && !want.todos && !want.posts)} onClick={() => run(() => (state === "on" ? turnOff() : turnOn(want)))}>
            {busy ? "Saving…" : state === "on" ? "Turn off" : "Turn on"}
          </button>
          <p className="note">{state === "on" ? "On. " : ""}They arrive between 8am and 10pm.</p>
        </>
      )}
      {error && <p className="post-error" role="alert">{error}</p>}
    </section>
  );
}
