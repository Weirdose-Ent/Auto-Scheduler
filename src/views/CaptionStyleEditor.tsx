import { useEffect, useMemo, useRef, useState } from "react";
import { api, CaptionStyle, FontFamily, Group } from "../api";
import { CensorToggle } from "./CensorWords";

/** Caption style JSON, as in resolve/styles (overlay mode). Loose on purpose: styles carry extra keys. */
type Style = Record<string, any>;
type Line = { font?: string; weight?: string; size?: number; color?: string; case?: string; tracking?: number };

let fontCache: Promise<FontFamily[]> | null = null;
const loadFonts = () => (fontCache ??= api.captionFonts().catch((e) => {
  fontCache = null;
  throw e;
}));

/** A bundled font file name (Anton-Regular.ttf) to its family and weight, so every font shows in the same list. */
function toFamily(spec: Line, fonts: FontFamily[]): Line {
  if (!spec.font || !/\.(ttf|otf)$/i.test(spec.font)) return spec;
  for (const f of fonts)
    for (const [style, file] of Object.entries(f.files ?? {}))
      if (file === spec.font) return { ...spec, font: f.family, weight: style };
  return spec;
}

const CASES = [
  ["as-is", "As spoken"],
  ["upper", "CAPITALS"],
  ["lower", "lower case"],
  ["title", "Title Case"],
];

function Num({ label, value, min, max, step = 1, onChange, unit }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string }) {
  return (
    <label className="field ed-field">
      <span>
        {label} <b>{Number.isInteger(step) ? value : value.toFixed(2)}{unit ?? ""}</b>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Colour({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : "#ffffff";
  return (
    <label className="field ed-field ed-colour">
      <span>{label}</span>
      <span className="ed-colour-row">
        <input type="color" value={hex} onChange={(e) => onChange(e.target.value.toUpperCase())} />
        <input type="text" value={value} onChange={(e) => onChange(e.target.value)} maxLength={9} />
      </span>
    </label>
  );
}

function FontPicker({ fonts, spec, onChange }: { fonts: FontFamily[]; spec: Line; onChange: (s: Line) => void }) {
  const fam = fonts.find((f) => f.family.toLowerCase() === (spec.font ?? "").toLowerCase());
  const weights = fam?.styles ?? [];
  const mine = fonts.filter((f) => !f.bundled);
  const ours = fonts.filter((f) => f.bundled);
  return (
    <>
      <label className="field ed-field">
        <span>Font</span>
        <select
          value={fam?.family ?? spec.font ?? ""}
          onChange={(e) => {
            const f = fonts.find((x) => x.family === e.target.value);
            const keep = f?.styles.includes(spec.weight ?? "") ? spec.weight : f?.styles.find((s) => !/italic/i.test(s)) ?? f?.styles[0];
            onChange({ ...spec, font: e.target.value, weight: keep });
          }}
        >
          {!fam && spec.font && <option value={spec.font}>{spec.font} (not on this computer)</option>}
          <optgroup label="Comes with the app (free)">
            {ours.map((f) => (
              <option key={f.family} value={f.family}>
                {f.family}
              </option>
            ))}
          </optgroup>
          {mine.length > 0 && (
            <optgroup label="On this computer">
              {mine.map((f) => (
                <option key={f.family} value={f.family}>
                  {f.family}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <label className="field ed-field">
        <span>Weight</span>
        <select value={spec.weight ?? weights[0] ?? ""} onChange={(e) => onChange({ ...spec, weight: e.target.value })} disabled={weights.length < 2}>
          {weights.length === 0 && <option value="">Regular</option>}
          {weights.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

/** One part of the editor that opens and closes, with a short note of what it's set to. */
function Section({ title, hint, open, children }: { title: string; hint?: React.ReactNode; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="ed-section" open={open}>
      <summary>
        <span className="ed-section-title">{title}</span>
        {hint && <span className="ed-section-hint">{hint}</span>}
      </summary>
      <div className="ed-section-body">{children}</div>
    </details>
  );
}

const Swatch = ({ c }: { c?: string }) => (c ? <i className="ed-swatch" style={{ background: c }} /> : null);

/**
 * Change everything about a caption look (font, weight, size, words per row,
 * colours, highlight, outline, card, position) with a live preview, then save
 * it as your own style.
 */
export default function CaptionStyleEditor({
  group,
  from,
  onSaved,
  onDeleted,
  onClose,
  plain,
}: {
  group: Group;
  from: CaptionStyle;
  /** Show the preview as just the words (true) or over a video frame. */
  plain: boolean;
  onSaved: (s: CaptionStyle) => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}) {
  const [fonts, setFonts] = useState<FontFamily[]>([]);
  const [style, setStyle] = useState<Style | null>(null);
  const [name, setName] = useState(from.kind === "custom" ? from.name : `My ${from.name}`);
  const [preview, setPreview] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    Promise.all([api.captionStyleJson(group.id, from.id), loadFonts().catch(() => [] as FontFamily[])])
      .then(([s, f]) => {
        if (!live) return;
        setFonts(f);
        let st: Style = { ...s, mode: "overlay" };
        if (from.kind === "group" || s.mode !== "overlay") st = fromTextPlus(s);
        st = { ...st, ...toFamily(st, f) };
        if (Array.isArray(st.lines)) st.lines = st.lines.map((l: Line) => toFamily(l, f));
        setStyle(st);
      })
      .catch((e) => setError(String(e)));
    return () => {
      live = false;
    };
  }, [group.id, from.id, from.kind]);

  // Live preview, a moment after the last change.
  useEffect(() => {
    if (!style) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const n = ++seq.current;
      api
        .previewCaptionStyle(style, plain)
        .then((p) => {
          if (n !== seq.current) return;
          setPreview(p.image);
          setMissing(p.missingFont ?? null);
          setError(null);
        })
        .catch((e) => n === seq.current && setError(String(e)));
    }, 220);
    return () => window.clearTimeout(timer.current);
  }, [style, plain]);

  const set = (patch: Style) => setStyle((s) => ({ ...(s ?? {}), ...patch }));
  const sub = (key: string, patch: Style) => setStyle((s) => ({ ...(s ?? {}), [key]: { ...((s ?? {})[key] ?? {}), ...patch } }));
  const isBlock = style?.layout === "left_block";
  const hl = style?.highlight ?? { mode: "none" };
  const card = style?.box ? (style.box.per_line ? "rows" : "phrase") : "none";

  async function save() {
    if (!style) return;
    setBusy(true);
    try {
      const saved = await api.saveCaptionStyle(name, { ...style, description: describe(style) });
      onSaved(saved);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.deleteCaptionStyle(from.id);
      onDeleted(from.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const lines: Line[] = useMemo(() => (Array.isArray(style?.lines) ? style!.lines : []), [style]);

  const head = (
    <div className="ed-head">
      <button className="link" onClick={onClose}>
        ← All styles
      </button>
      <h2>Customise · {from.name}</h2>
    </div>
  );
  if (!style)
    return (
      <div className="style-editor">
        {head}
        {error ? <div className="banner error">{error}</div> : <p className="muted">Opening the style…</p>}
      </div>
    );

  const textHint = isBlock
    ? `${lines.length} row style${lines.length === 1 ? "" : "s"}`
    : `${style.font ?? "Montserrat"}${style.weight ? " " + style.weight : ""} · ${style.size ?? 90}px`;
  const wordsHint = `${style.words_per_caption ?? 3} at a time`;
  const colourHint = (
    <>
      <Swatch c={isBlock ? lines[0]?.color ?? style.color : style.color ?? "#FFFFFF"} />
      {hl.mode && hl.mode !== "none" && <Swatch c={hl.color} />}
      {hl.mode === "karaoke" ? "karaoke" : hl.mode === "box" ? "word on a box" : hl.mode === "color" ? "highlighted word" : "no highlight"}
    </>
  );
  const outlineHint = [
    (style.stroke?.width ?? 0) > 0 && !isBlock ? `${style.stroke.width}px outline` : null,
    style.shadow?.enabled !== false && (style.shadow?.opacity ?? 0) > 0 ? "shadow" : null,
    card !== "none" && !isBlock ? "card" : null,
    isBlock && (style.panel?.opacity ?? 0) > 0 ? "dark fade" : null,
  ]
    .filter(Boolean)
    .join(", ") || "none";
  const posHint = `${Math.round((isBlock ? style.anchor_y ?? 0.5 : (style.anchor ?? [0.5, 0.68])[1]) * 100)}% down`;

  return (
    <div className="style-editor">
      {head}
      <div className={plain ? "ed-body plain" : "ed-body"}>
        <div className={plain ? "ed-preview plain" : "ed-preview"}>
          {preview ? <img src={preview} srcSet={plain ? `${preview} 2x` : undefined} alt="Preview of the caption style" /> : <div className="ed-preview-blank">Drawing preview…</div>}
          {missing && <small className="muted">“{missing}” isn't on this computer, so the preview uses Montserrat.</small>}
        </div>
        <div className="ed-controls">
          {!isBlock && (
            <Section title="Text" hint={textHint} open>
              <div className="ed-grid">
                <FontPicker fonts={fonts} spec={style} onChange={(s) => set({ font: s.font, weight: s.weight })} />
                <Num label="Size" value={style.size ?? 90} min={36} max={240} onChange={(v) => set({ size: v })} unit="px" />
                <label className="field ed-field">
                  <span>Letters</span>
                  <select value={style.case ?? "as-is"} onChange={(e) => set({ case: e.target.value })}>
                    {CASES.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <Num label="Letter spacing" value={style.tracking ?? 0} min={-4} max={20} onChange={(v) => set({ tracking: v })} />
                <label className="check ed-check">
                  <input type="checkbox" checked={!!style.remove_punctuation} onChange={(e) => set({ remove_punctuation: e.target.checked })} />
                  Hide punctuation
                </label>
                <label className="check ed-check">
                  <input type="checkbox" checked={!!style.bounce} onChange={(e) => set({ bounce: e.target.checked ? { angle: 7, lift: 0.07 } : undefined })} />
                  Bouncy letters (hand-lettered)
                </label>
              </div>
            </Section>
          )}

          {isBlock && (
            <Section title="Rows" hint={textHint} open>
              <small className="muted">Each row has its own font.</small>
              {lines.map((l, i) => (
                <div className="ed-grid ed-row" key={i}>
                  <FontPicker fonts={fonts} spec={l} onChange={(s) => set({ lines: lines.map((x, j) => (j === i ? { ...x, font: s.font, weight: s.weight } : x)) })} />
                  <Num label="Size" value={l.size ?? 120} min={30} max={240} onChange={(v) => set({ lines: lines.map((x, j) => (j === i ? { ...x, size: v } : x)) })} unit="px" />
                  <Colour label="Colour" value={l.color ?? style.color ?? "#FFFFFF"} onChange={(v) => set({ lines: lines.map((x, j) => (j === i ? { ...x, color: v } : x)) })} />
                  <label className="field ed-field">
                    <span>Letters</span>
                    <select value={l.case ?? "as-is"} onChange={(e) => set({ lines: lines.map((x, j) => (j === i ? { ...x, case: e.target.value } : x)) })}>
                      {CASES.map(([v, t]) => (
                        <option key={v} value={v}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>
                  {lines.length > 1 && (
                    <button className="link" onClick={() => set({ lines: lines.filter((_, j) => j !== i) })}>
                      Remove row style
                    </button>
                  )}
                </div>
              ))}
              {lines.length < 5 && (
                <button className="small" onClick={() => set({ lines: [...lines, { ...(lines[lines.length - 1] ?? { font: "Anton", size: 120 }) }] })}>
                  Add a row style
                </button>
              )}
            </Section>
          )}

          <Section title="Words" hint={wordsHint}>
            <div className="ed-grid">
              <Num label="Words on screen" value={style.words_per_caption ?? 3} min={1} max={10} onChange={(v) => set({ words_per_caption: v })} />
              <label className="field ed-field">
                <span>Words per row</span>
                <select value={String(style.words_per_line ?? 0)} onChange={(e) => set({ words_per_line: Number(e.target.value) || (isBlock ? 2 : 0) })}>
                  {!isBlock && <option value="0">Automatic</option>}
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              {!isBlock && <Num label="Rows at most" value={style.max_lines ?? 2} min={1} max={4} onChange={(v) => set({ max_lines: v })} />}
              <Num label="Characters at most" value={style.max_chars ?? 0} min={0} max={60} onChange={(v) => set({ max_chars: v })} unit={style.max_chars ? "" : " (no limit)"} />
            </div>
            <CensorToggle />
            <p className="note">Applies to every look. The list of words is in Shorts settings.</p>
          </Section>

          <Section title="Colour and highlight" hint={colourHint}>
            <div className="ed-grid">
              {!isBlock && <Colour label="Text colour" value={style.color ?? "#FFFFFF"} onChange={(v) => set({ color: v, colors_cycle: undefined })} />}
              <label className="field ed-field">
                <span>Highlight the word being said</span>
                <select value={hl.mode ?? "none"} onChange={(e) => sub("highlight", { mode: e.target.value, color: hl.color ?? "#FFD60A", text_color: hl.text_color ?? (e.target.value === "box" ? "#111111" : undefined) })}>
                  <option value="none">No highlight</option>
                  <option value="color">Change its colour</option>
                  {!isBlock && <option value="box">Put it on a box</option>}
                  <option value="karaoke">Karaoke (words to come are dimmed)</option>
                </select>
              </label>
              {hl.mode && hl.mode !== "none" && <Colour label={hl.mode === "box" ? "Box colour" : "Highlight colour"} value={hl.color ?? "#FFD60A"} onChange={(v) => sub("highlight", { color: v })} />}
              {hl.mode === "box" && <Colour label="Text on the box" value={hl.text_color ?? "#FFFFFF"} onChange={(v) => sub("highlight", { text_color: v })} />}
              {!isBlock && hl.mode && hl.mode !== "none" && <Num label="Highlighted word grows" value={hl.scale ?? 1} min={1} max={1.3} step={0.02} onChange={(v) => sub("highlight", { scale: v })} unit="×" />}
              {hl.mode === "karaoke" && <Num label="Words to come" value={hl.upcoming_opacity ?? 0.4} min={0.1} max={0.9} step={0.05} onChange={(v) => sub("highlight", { upcoming_opacity: v })} unit=" opacity" />}
            </div>
          </Section>

          <Section title="Outline, shadow and card" hint={outlineHint}>
            <div className="ed-grid">
              {!isBlock && (
                <>
                  <Num label="Outline" value={style.stroke?.width ?? 0} min={0} max={24} onChange={(v) => sub("stroke", { width: v, color: style.stroke?.color ?? "#000000" })} unit="px" />
                  {(style.stroke?.width ?? 0) > 0 && <Colour label="Outline colour" value={style.stroke?.color ?? "#000000"} onChange={(v) => sub("stroke", { color: v })} />}
                </>
              )}
              <Num
                label="Shadow"
                value={style.shadow?.enabled === false ? 0 : style.shadow?.opacity ?? 0}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => sub("shadow", { enabled: v > 0, opacity: v, blur: style.shadow?.blur ?? 10, offset: style.shadow?.offset ?? [0, 6] })}
              />
              {!isBlock && (
                <label className="field ed-field">
                  <span>Card behind the words</span>
                  <select
                    value={card}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === "none") set({ box: undefined });
                      else set({ box: { color: style.box?.color ?? (v === "rows" ? "#FFFFFF" : "#000000"), opacity: style.box?.opacity ?? (v === "rows" ? 1 : 0.5), radius: v === "rows" ? 10 : 28, pad: v === "rows" ? [22, 14] : [36, 22], per_line: v === "rows" } });
                    }}
                  >
                    <option value="none">None</option>
                    <option value="phrase">One card behind it all</option>
                    <option value="rows">A tag behind each row</option>
                  </select>
                </label>
              )}
              {card !== "none" && !isBlock && (
                <>
                  <Colour label="Card colour" value={style.box?.color ?? "#000000"} onChange={(v) => sub("box", { color: v })} />
                  <Num label="Card opacity" value={style.box?.opacity ?? 0.5} min={0.1} max={1} step={0.05} onChange={(v) => sub("box", { opacity: v })} />
                </>
              )}
              {isBlock && (
                <>
                  <Num label="Dark fade" value={style.panel?.opacity ?? 0} min={0} max={1} step={0.05} onChange={(v) => sub("panel", { opacity: v, color: style.panel?.color ?? "#0B0B0F", width: style.panel?.width ?? 0.78 })} />
                  <label className="check ed-check">
                    <input type="checkbox" checked={!!style.accent_bar} onChange={(e) => set({ accent_bar: e.target.checked ? { color: hl.color ?? "#C6FF3D", width: 8 } : undefined })} />
                    Coloured bar beside the words
                  </label>
                  {style.accent_bar && <Colour label="Bar colour" value={style.accent_bar.color} onChange={(v) => sub("accent_bar", { color: v })} />}
                </>
              )}
            </div>
          </Section>

          <Section title="Position" hint={posHint}>
            <div className="ed-grid">
              {isBlock ? (
                <Num label="Height on screen" value={style.anchor_y ?? 0.5} min={0.2} max={0.75} step={0.01} onChange={(v) => set({ anchor_y: v })} />
              ) : (
                <>
                  <Num label="Height on screen" value={(style.anchor ?? [0.5, 0.68])[1]} min={0.15} max={0.75} step={0.01} onChange={(v) => set({ anchor: [(style.anchor ?? [0.5])[0], v] })} />
                  <Num label="Width it can use" value={style.max_width ?? 0.78} min={0.4} max={0.78} step={0.01} onChange={(v) => set({ max_width: v })} />
                  <Num label="Tilt" value={style.rotate ?? 0} min={-10} max={10} onChange={(v) => set({ rotate: v })} unit="°" />
                  {style.rotate ? (
                    <label className="check ed-check">
                      <input type="checkbox" checked={!!style.rotate_alternate} onChange={(e) => set({ rotate_alternate: e.target.checked })} />
                      Tilt the other way every other caption
                    </label>
                  ) : null}
                </>
              )}
            </div>
            <small className="muted">Captions always stay clear of the TikTok, Reels, Shorts and Facebook buttons.</small>
          </Section>
        </div>
      </div>
      {error && <div className="banner error">{error}</div>}
      <div className="options ed-save">
        <label className="field narrow">
          <span>Style name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this style" />
        </label>
        <button className="primary" onClick={save} disabled={busy || !name.trim()}>
          {from.kind === "custom" && name === from.name ? "Save changes" : "Save as my style"}
        </button>
        {from.kind === "custom" && (
          <button onClick={remove} disabled={busy}>
            Delete this style
          </button>
        )}
      </div>
    </div>
  );
}

/** A Text+ style (from extract_style.py) as an editable overlay style. */
function fromTextPlus(s: Style): Style {
  const hex = (c?: number[]) =>
    "#" + (c ?? [1, 1, 1]).slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
  return {
    name: s.name,
    mode: "overlay",
    layout: "lines",
    words_per_caption: s.words_per_caption ?? 1,
    case: s.case ?? "as-is",
    remove_punctuation: !!s.remove_punctuation,
    min_frames: 6,
    font: s.font,
    weight: s.font_style,
    size: Math.round((s.size ?? 0.09) * 1100),
    color: hex(s.color),
    stroke: s.outline?.enabled ? { color: hex(s.outline.color), width: Math.round((s.outline.thickness ?? 0.05) * 180) } : { width: 0 },
    shadow: { opacity: 0.35, offset: [0, 8], blur: 10 },
    anchor: [s.center?.[0] ?? 0.5, 1 - (s.center?.[1] ?? 0.3)],
    max_width: 0.8,
    max_lines: 1,
  };
}

/** A one-line description for a saved style, from its settings. */
function describe(s: Style): string {
  const font = s.layout === "left_block" ? (s.lines ?? []).map((l: Line) => l.font).filter(Boolean).join(", ") : `${s.font}${s.weight ? " " + s.weight : ""}`;
  const words = `${s.words_per_caption ?? 3} word${(s.words_per_caption ?? 3) === 1 ? "" : "s"} at a time`;
  const hl = s.highlight?.mode && s.highlight.mode !== "none" ? `, ${s.highlight.mode === "karaoke" ? "karaoke" : "highlighted"} word` : "";
  return `${font}, ${words}${hl}.`;
}
