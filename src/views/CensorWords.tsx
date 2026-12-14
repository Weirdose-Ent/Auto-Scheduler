import { useEffect, useRef, useState } from "react";
// The built-in list, shared with the shorts script (resolve/censor_words.txt).
import BUILT_IN from "../../resolve/censor_words.txt?raw";

/**
 * "Hide swear words": captions show f*ck instead of the full word. On unless
 * turned off. The word list is this computer's; empty = the built-in one.
 */
export const censorPrefs = {
  on: () => localStorage.getItem("captionCensor") !== "0",
  setOn: (on: boolean) => localStorage.setItem("captionCensor", on ? "1" : "0"),
  /** The user's own list, or null for the built-in one. */
  words: () => localStorage.getItem("captionCensorWords"),
  setWords: (text: string | null) =>
    text === null ? localStorage.removeItem("captionCensorWords") : localStorage.setItem("captionCensorWords", text),
  /** What a run sends: nothing when off, the user's lines, or null for the built-in list. */
  forRun: (): { censor: boolean; censorWords?: string[] } => {
    if (!censorPrefs.on()) return { censor: false };
    const own = censorPrefs.words();
    return own === null ? { censor: true } : { censor: true, censorWords: own.split(/\r?\n/) };
  },
};

/** The on/off switch, used beside the caption looks and in Settings → Shorts. */
export function CensorToggle({ disabled, onEditWords }: { disabled?: boolean; onEditWords?: () => void }) {
  const [on, setOn] = useState(censorPrefs.on());
  return (
    <div className="censor-toggle">
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => {
            censorPrefs.setOn(e.target.checked);
            setOn(e.target.checked);
          }}
        />
        Hide swear words
      </label>
      {onEditWords && (
        <button
          className="link small"
          onClick={() => {
            sessionStorage.setItem("openCensorWords", "1");
            onEditWords();
          }}
        >
          Edit words
        </button>
      )}
    </div>
  );
}

/** Settings → Shorts: the words to hide, one per line. */
export function CensorWordList() {
  const [text, setText] = useState(censorPrefs.words() ?? BUILT_IN);
  const [saved, setSaved] = useState<string | null>(null);
  const own = censorPrefs.words() !== null;
  const changed = text !== (censorPrefs.words() ?? BUILT_IN);
  // "Edit words" on Make shorts opens the list straight away.
  const ref = useRef<HTMLDetailsElement>(null);
  const [open] = useState(() => sessionStorage.getItem("openCensorWords") === "1");
  useEffect(() => {
    if (!open) return;
    sessionStorage.removeItem("openCensorWords");
    ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [open]);
  return (
    <details ref={ref} open={open || undefined} className="advanced censor-words" id="censor-words">
      <summary>Words to hide {own ? "(your own list)" : "(built-in list)"}</summary>
      <p className="note">
        One word per line. The first vowel becomes a star and the word keeps its timing. <code>fuck*</code> also hides fucked and
        fucking; <code>*fuck*</code> also hides it inside a longer word. A plain word also hides its plural.
      </p>
      <textarea
        value={text}
        rows={12}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          setSaved(null);
        }}
        aria-label="Words to hide"
      />
      <div className="row">
        <button
          className="primary small"
          disabled={!changed}
          onClick={() => {
            censorPrefs.setWords(text.trim() === BUILT_IN.trim() ? null : text);
            setSaved("Saved");
          }}
        >
          Save words
        </button>
        {own && (
          <button
            className="small"
            onClick={() => {
              censorPrefs.setWords(null);
              setText(BUILT_IN);
              setSaved("Back to the built-in list");
            }}
          >
            Use the built-in list
          </button>
        )}
        {saved && <span className="muted">{saved}</span>}
      </div>
    </details>
  );
}
