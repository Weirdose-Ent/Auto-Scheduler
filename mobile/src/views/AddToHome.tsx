import { useEffect, useRef } from "react";
import { alreadyAsked, installNow, markAsked, useInstall } from "../install";

const ShareIcon = () => (
  <svg viewBox="0 0 24 24" className="inline-icon" aria-hidden>
    <path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2" />
  </svg>
);

/** A button at the end of the page, and a pop-up that shows by itself the first time. */
export default function AddToHome() {
  const { phone, oneTap } = useInstall();
  const sheet = useRef<HTMLDialogElement>(null);

  // iPhone: once they've had a look. Android: as soon as one tap will do it.
  const ready = phone === "iphone" || oneTap;
  useEffect(() => {
    if (!ready || alreadyAsked()) return;
    const t = setTimeout(() => {
      markAsked();
      if (!sheet.current?.open) sheet.current?.showModal();
    }, 2500);
    return () => clearTimeout(t);
  }, [ready]);

  if (phone === "none") return null;
  const close = () => sheet.current?.close();

  async function add() {
    close();
    await installNow().catch(() => {});
  }

  return (
    <>
      <button className="add-home" onClick={() => (oneTap ? add() : sheet.current?.showModal())}>
        Add to Home Screen
      </button>
      {/* A tap on the dialog itself, not its content, is a tap outside the card. */}
      <dialog ref={sheet} className="sheet" aria-labelledby="add-home-title" onClick={(e) => e.target === e.currentTarget && close()}>
        <div className="sheet-body">
          <img src="icon-192.png" alt="" width="64" height="64" />
          <h2 id="add-home-title">Add Daily Dose to your Home Screen</h2>
          {oneTap ? (
            <p className="muted">Open it with one tap, like any other app.</p>
          ) : phone === "iphone" ? (
            <ol>
              <li>Tap <ShareIcon /> <strong>Share</strong>. If you can't see it, tap <strong>•••</strong> first.</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
              <li>Tap <strong>Add</strong>.</li>
            </ol>
          ) : (
            <ol>
              <li>Open your browser's menu (<strong>⋮</strong> or <strong>☰</strong>).</li>
              <li>Tap <strong>Add to Home screen</strong> or <strong>Install</strong>.</li>
            </ol>
          )}
          {oneTap && <button className="button" onClick={add}>Add to Home Screen</button>}
          <button className={oneTap ? "link-btn" : "button"} onClick={close}>{oneTap ? "Not now" : "Got it"}</button>
        </div>
      </dialog>
    </>
  );
}
