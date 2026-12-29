import { ReactNode, useEffect, useRef, useState } from "react";

/** A form that slides up from the bottom. `onSave` throwing keeps it open with the reason. */
export default function Sheet({ title, onClose, onSave, saveLabel = "Save", canSave = true, onDelete, deleteAsk, children }: {
  title: string;
  onClose: () => void;
  onSave: () => Promise<void>;
  saveLabel?: string;
  canSave?: boolean;
  onDelete?: () => Promise<void>;
  /** What the second tap on Delete confirms. */
  deleteAsk?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setAsking(false);
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="sheet form-sheet" aria-label={title} onCancel={(e) => busy && e.preventDefault()} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave && !busy) run(onSave);
        }}
      >
        <header className="sheet-head">
          <button type="button" className="link-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <h2>{title}</h2>
          <button type="submit" className="link-btn strong" disabled={!canSave || busy}>{busy ? "Saving…" : saveLabel}</button>
        </header>
        <div className="sheet-fields">
          {error && <div className="banner danger" role="alert">{error}</div>}
          {children}
          {onDelete && (
            <button type="button" className={asking ? "delete-btn sure" : "delete-btn"} disabled={busy} onClick={() => (asking ? run(onDelete) : setAsking(true))}>
              {asking ? (deleteAsk ?? "Tap again to delete") : "Delete"}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** The round button that adds something. */
export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="add-btn" onClick={onClick} aria-label={label}>
      <svg viewBox="0 0 24 24" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
    </button>
  );
}

export const EditIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" /></svg>
);
