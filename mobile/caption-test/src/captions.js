// Canvas version of the overlay captions in resolve/caption_render.py, plus the
// phrase timing from resolve/captions.py (in seconds instead of frames).

const SAFE = [60, 250, 900, 1420];
export const W = 1080, H = 1920;

const newCanvas = (w = W, h = H) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const fileFamily = (file) => file.replace(/\.ttf$/, "");
const WEIGHTS = { Regular: 400, Medium: 500, SemiBold: 600, Bold: 700, ExtraBold: 800, Black: 900 };

// ---- Fonts ---------------------------------------------------------------

/** The CSS font for a style or line: a file in fonts/, or a family with a weight. */
function fontFace(spec, style = spec) {
  const src = spec.font ? spec : style;
  const name = src.font || "Montserrat-ExtraBold.ttf";
  const weight = src.weight || "Regular";
  if (name.endsWith(".ttf")) return { family: fileFamily(name), file: name, weight: 400 };
  if (name === "Gluten") return { family: "Gluten", file: "Gluten-Variable.ttf", weight: WEIGHTS[weight], range: "100 900" };
  if (name === "Chivo Mono") return { family: "Chivo Mono", file: "ChivoMono-Variable.ttf", weight: WEIGHTS[weight], range: "100 900" };
  if (name === "Gochi Hand") return { family: "Gochi Hand", file: "GochiHand-Regular.ttf", weight: 400 };
  if (name === "Poppins") return { family: `Poppins-${weight}`, file: `Poppins-${weight}.ttf`, weight: 400 };
  // Not a font that ships with the app (MV Boli): use the style's stand-in.
  const stand = spec.stand_in || style.stand_in || "Montserrat-ExtraBold.ttf";
  return { family: fileFamily(stand), file: stand, weight: 400 };
}

const loaded = new Map();
export async function loadFonts(style) {
  const faces = [style, ...(style.lines || [])].map((s) => fontFace(s, style));
  await Promise.all(faces.map((f) => {
    if (!loaded.has(f.family)) {
      const face = new FontFace(f.family, `url("fonts/${f.file}")`, f.range ? { weight: f.range } : {});
      loaded.set(f.family, face.load().then((x) => document.fonts.add(x)));
    }
    return loaded.get(f.family);
  }));
}

const measurer = newCanvas(8, 8).getContext("2d");
function makeFont(spec, size, style) {
  const f = fontFace(spec, style);
  const css = `${f.weight} ${Math.trunc(size)}px "${f.family}"`;
  measurer.font = css;
  const m = measurer.measureText("H");
  return { css, size: Math.trunc(size), ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent };
}
const textLen = (t, f) => ((measurer.font = f.css), measurer.measureText(t).width);
const wordWidth = (t, f, tracking) =>
  tracking ? [...t].reduce((n, c) => n + textLen(c, f), 0) + tracking * Math.max(0, [...t].length - 1) : textLen(t, f);

// ---- Drawing -------------------------------------------------------------

export function rgba(color, opacity = 1) {
  let c = color.replace("#", "");
  if (c.length < 6) c = [...c].map((x) => x + x).join("");
  const v = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
  const a = c.length === 8 ? parseInt(c.slice(6, 8), 16) / 255 : 1;
  return `rgba(${v.join(",")},${a * opacity})`;
}

const setCase = (t, c) =>
  c === "upper" ? t.toUpperCase() : c === "lower" ? t.toLowerCase() : c === "title" ? t.toLowerCase().replace(/(^|\s)\S/g, (x) => x.toUpperCase()) : t;

function wobble(key) {
  // A steady pseudo-random pair in -1..1 for each letter of each word.
  let h = 2166136261;
  for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  const next = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ (h >>> 13)), ((h >>> 0) / 4294967295) * 2 - 1);
  return [next(), next()];
}

function drawText(ctx, x, y, text, fill, stroke, strokeFill) {
  if (stroke) {
    ctx.lineWidth = stroke * 2;
    ctx.lineJoin = "round";
    ctx.strokeStyle = strokeFill;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function drawWord(ctx, x, baseline, text, f, fill, stroke, strokeFill, tracking, bounce) {
  ctx.font = f.css;
  ctx.textBaseline = "alphabetic";
  if (!bounce && !tracking) return drawText(ctx, x, baseline, text, fill, stroke, strokeFill);
  [...text].forEach((ch, i) => {
    const w = textLen(ch, f);
    if (bounce) {
      const [a, l] = wobble(`${text.toLowerCase()}:${i}`);
      ctx.save();
      // PIL turns letters around their middle; positive angles go the other way in canvas.
      ctx.translate(x + w / 2, baseline - f.ascent * 0.4 + l * (bounce.lift ?? 0.06) * f.size);
      ctx.rotate((-a * (bounce.angle ?? 6) * Math.PI) / 180);
      drawText(ctx, -w / 2, f.ascent * 0.4, ch, fill, stroke, strokeFill);
      ctx.restore();
    } else drawText(ctx, x, baseline, ch, fill, stroke, strokeFill);
    x += w + tracking;
  });
}

function roundBox(ctx, x0, y0, x1, y1, r, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
  ctx.fill();
}

/** Lay `layer` on `ctx`, with the style's soft shadow under it when asked. */
function lay(ctx, layer, shadow) {
  ctx.save();
  if (shadow && shadow.enabled !== false) {
    ctx.shadowColor = rgba(shadow.color || "#000000", shadow.opacity ?? 0.6);
    ctx.shadowBlur = (shadow.blur ?? 10) * 2;
    [ctx.shadowOffsetX, ctx.shadowOffsetY] = shadow.offset || [0, 6];
  }
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
}

function linesLayout(style, rawWords, active, seq) {
  const words = rawWords.map((w) => setCase(w, style.case));
  let size = style.size ?? 90;
  let f = makeFont(style, size);
  const tracking = style.tracking ?? 0;
  const spaceFor = () => textLen(" ", f) * (style.word_spacing ?? 1) + tracking;
  let space = spaceFor();
  const maxW = W * (style.max_width ?? 0.78);
  const maxLines = style.max_lines ?? 2;
  const lineW = (ix) => ix.reduce((n, i) => n + wordWidth(words[i], f, tracking), 0) + space * (ix.length - 1);
  const shrink = (widest) => {
    if (widest <= maxW) return;
    size = Math.trunc((size * maxW) / widest);
    f = makeFont(style, size);
    space = spaceFor();
  };

  let rows = null;
  const perRow = style.words_per_line ?? 0;
  if (perRow > 0) {
    rows = [];
    words.forEach((_, i) => (i % perRow ? rows[rows.length - 1].push(i) : rows.push([i])));
    if (rows.length > maxLines) rows = [...rows.slice(0, maxLines - 1), rows.slice(maxLines - 1).flat()];
    shrink(Math.max(...rows.map(lineW)));
  }
  shrink(Math.max(...words.map((w) => wordWidth(w, f, tracking))));

  let lines = [[]];
  let width = 0;
  words.forEach((w, i) => {
    const ww = wordWidth(w, f, tracking);
    if (lines.at(-1).length && width + space + ww > maxW && lines.length < maxLines) {
      lines.push([]);
      width = 0;
    }
    width += (lines.at(-1).length ? space : 0) + ww;
    lines.at(-1).push(i);
  });
  if (rows) lines = rows;
  else if (lines.length === 2) {
    const idx = lines.flat();
    let best = null;
    for (let k = 1; k < idx.length; k++) {
      const longest = Math.max(lineW(idx.slice(0, k)), lineW(idx.slice(k)));
      if (!best || longest <= best.longest) best = { k, longest };
    }
    if (best.longest <= maxW) lines = [idx.slice(0, best.k), idx.slice(best.k)];
  }

  const cap = f.ascent * 0.72;
  const lineH = (f.ascent + f.descent) * (style.line_spacing ?? 1.05);
  const blockH = cap + lineH * (lines.length - 1);
  const [ax, ay] = style.anchor || [0.5, 0.68];
  const cx = W * ax, cy = H * ay;
  const top = Math.max(SAFE[1], Math.min(cy - blockH / 2, SAFE[3] - blockH));

  const hl = style.highlight || {};
  const mode = active === null ? "none" : hl.mode || "none";
  const lit = ["color", "karaoke", "box"].includes(mode);
  const color = style.colors_cycle ? style.colors_cycle[seq % style.colors_cycle.length] : style.color || "#FFFFFF";
  const sw = Math.trunc(style.stroke?.width ?? 0);
  const sfill = sw ? rgba(style.stroke.color || "#000000") : null;

  const boxes = newCanvas(), text = newCanvas();
  const bd = boxes.getContext("2d"), td = text.getContext("2d");
  let angle = style.rotate ?? 0;
  if (style.rotate_alternate && seq % 2) angle = -angle;
  if (angle) for (const c of [bd, td]) {
    c.translate(cx, cy);
    c.rotate((-angle * Math.PI) / 180);
    c.translate(-cx, -cy);
  }

  space += 2 * sw;
  const scale = hl.scale ?? 1;
  const big = lit && scale > 1 ? makeFont(style, size * scale) : f;
  const placed = [];
  lines.forEach((line, li) => {
    const widths = line.map((i) => wordWidth(words[i], i === active ? big : f, tracking));
    let x = cx - (widths.reduce((a, b) => a + b, 0) + space * (line.length - 1)) / 2;
    line.forEach((i, k) => {
      placed.push({ i, x, base: top + cap + li * lineH, w: widths[k], li });
      x += widths[k] + space;
    });
  });

  const box = style.box;
  if (box) {
    const [px, py] = box.pad || [32, 20];
    const fill = rgba(box.color || "#000000", box.opacity ?? 0.55);
    const groups = box.per_line ? lines.map((_, li) => placed.filter((p) => p.li === li)) : [placed];
    for (const g of groups) {
      const x0 = Math.min(...g.map((p) => p.x)), x1 = Math.max(...g.map((p) => p.x + p.w));
      const y0 = box.per_line ? g[0].base - cap : top;
      const y1 = box.per_line ? g[0].base : top + blockH;
      roundBox(bd, x0 - px, y0 - py, x1 + px, y1 + f.descent * 0.4 + py, box.radius ?? (box.per_line ? 12 : 28), fill);
    }
  }

  for (const p of placed) {
    const on = lit && p.i === active;
    let fill = rgba(color);
    if (mode === "karaoke" && p.i > active) fill = rgba(color, hl.upcoming_opacity ?? 0.45);
    if (on && mode === "box") {
      const [px, py] = hl.pad || [18, 8];
      roundBox(bd, p.x - px, p.base - cap * Math.max(1, scale) - py, p.x + p.w + px, p.base + f.descent * 0.35 + py, hl.radius ?? 16, rgba(hl.color || "#4F46E5"));
      fill = rgba(hl.text_color || color);
    } else if (on) fill = rgba(hl.color || "#FFD60A");
    const wsw = on && mode === "box" && !hl.keep_stroke ? 0 : sw;
    drawWord(td, p.x, p.base, words[p.i], on ? big : f, fill, wsw, sfill, tracking, style.bounce);
  }

  const out = newCanvas(), ctx = out.getContext("2d");
  lay(ctx, boxes, box ? style.shadow : null);
  lay(ctx, text, box ? null : style.shadow);
  return out;
}

function leftBlockLayout(style, words, active, seq) {
  const out = newCanvas(), ctx = out.getContext("2d");
  const panel = style.panel;
  if (panel) {
    const pw = W * (panel.width ?? 0.7), solid = panel.solid ?? 0.55, op = panel.opacity ?? 0.6;
    const g = ctx.createLinearGradient(0, 0, pw, 0);
    for (let k = 0; k <= 24; k++) {
      const t = k / 24;
      let a = t < solid ? 1 : Math.max(0, 1 - (t - solid) / (1 - solid));
      a = a * a * (3 - 2 * a);
      g.addColorStop(t, rgba(panel.color || "#000000", op * a));
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, pw, H);
  }
  const per = Math.max(1, style.words_per_line ?? 2);
  const specs = style.lines || [{ font: "Anton-Regular.ttf", size: 140 }];
  const left = W * (style.x ?? 0.07), maxW = W * (style.max_width ?? 0.6), gap = style.line_gap ?? 18;
  const hl = style.highlight || {}, mode = active === null ? "none" : hl.mode || "none";
  const rows = [];
  for (let i = 0; i < words.length; i += per) {
    const idx = words.slice(i, i + per).map((_, k) => i + k);
    const spec = specs[(rows.length + seq * (style.rotate_fonts ?? 0)) % specs.length];
    const texts = idx.map((k) => setCase(words[k], spec.case || style.case));
    const tracking = spec.tracking ?? 0;
    let f = makeFont(spec, spec.size ?? 120, style);
    const w = wordWidth(texts.join(" "), f, tracking);
    if (w > maxW) f = makeFont(spec, Math.max(24, Math.trunc((f.size * maxW) / w)), style);
    rows.push({ idx, texts, f, spec, tracking, cap: f.ascent * 0.72 });
  }
  const total = rows.reduce((n, r) => n + r.cap, 0) + gap * (rows.length - 1);
  const top = Math.max(SAFE[1], Math.min(H * (style.anchor_y ?? 0.5) - total / 2, SAFE[3] - total));
  const text = newCanvas(), td = text.getContext("2d");
  let y = top;
  for (const r of rows) {
    const base = y + r.cap;
    let x = left;
    r.idx.forEach((i, k) => {
      const c = r.spec.color || style.color || "#FFFFFF";
      let fill = rgba(c);
      if (mode === "karaoke" && i > active) fill = rgba(c, hl.upcoming_opacity ?? 0.4);
      if (i === active && (mode === "color" || mode === "karaoke")) fill = rgba(hl.color || "#C6FF3D");
      drawWord(td, x, base, r.texts[k], r.f, fill, r.spec.stroke ?? 0, rgba(r.spec.stroke_color || "#000000"), r.tracking, r.spec.bounce || style.bounce);
      x += wordWidth(r.texts[k], r.f, r.tracking) + textLen(" ", r.f) + r.tracking;
    });
    y = base + gap;
  }
  if (style.accent_bar) {
    ctx.fillStyle = rgba(style.accent_bar.color || "#C6FF3D");
    ctx.fillRect(left - 28, top, style.accent_bar.width ?? 8, total);
  }
  lay(ctx, text, style.shadow);
  return out;
}

export function renderFrame(style, words, active = null, seq = 0) {
  if (!words.length) return newCanvas();
  return (style.layout === "left_block" ? leftBlockLayout : linesLayout)(style, words, active, seq);
}

// ---- Words to phrases ----------------------------------------------------

const PAUSE = 0.35; // a longer silence than this starts a new caption
const HOLD = 0.25; // keep the last word up this long into a silence

const stripPunct = (w) => w.replace(/[^\p{L}\p{N}_'’-]+/gu, "");
const endsSentence = (w) => /[.!?]["')\]]*$/.test(w);

export function censorWord(word, list) {
  const m = word.match(/\p{L}(?:\p{L}|['’])*/u);
  if (!m) return word;
  const core = m[0].toLowerCase().replaceAll("’", "'");
  for (const entry of list) {
    const root = entry.replaceAll("*", "");
    const lead = entry.startsWith("*"), trail = entry.endsWith("*");
    const at = lead && trail ? core.indexOf(root) : trail ? (core.startsWith(root) ? 0 : -1) : lead ? (core.endsWith(root) ? core.lastIndexOf(root) : -1) : [root, root + "s", root + "es"].includes(core) ? 0 : -1;
    if (!root || at < 0) continue;
    let pick = root.search(/[aeiou]/);
    if (pick < 0) pick = root.indexOf("y");
    if (pick < 0) pick = Math.min(1, root.length - 1);
    const i = m.index + at + pick;
    return word.slice(0, i) + "*" + word.slice(i + 1);
  }
  return word;
}

/** Timed words -> phrases of timed words, the way the desktop pipeline groups
 *  them. Lyrics also carry a `line`, and a caption never runs into the next one. */
export function buildPhrases(words, style, censor = null) {
  const n = Math.max(1, style.words_per_caption ?? 3), maxChars = style.max_chars ?? 0;
  const groups = [];
  let cur = [];
  for (const w of words) {
    if (cur.length) {
      const prev = cur.at(-1);
      const chars = [...cur, w].reduce((a, x) => a + x.text.length, 0) + cur.length;
      if (cur.length >= n || w.start - prev.end > PAUSE || endsSentence(prev.text) || w.line !== prev.line || (maxChars && chars > maxChars)) {
        groups.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);

  const out = [];
  for (const g of groups) {
    const ph = g
      .map((w) => {
        let text = style.remove_punctuation ? stripPunct(w.text) : w.text;
        if (censor) text = censorWord(text, censor);
        return { ...w, text };
      })
      .filter((w) => w.text);
    if (!ph.length) continue;
    for (let i = 0; i < ph.length - 1; i++) ph[i].end = ph[i + 1].start;
    out.push(ph);
  }
  // Hold each phrase a moment, but never into the next one.
  out.forEach((ph, i) => {
    const last = ph.at(-1);
    last.end = Math.max(last.end + HOLD, ph[0].start + 0.2);
    if (out[i + 1]) last.end = Math.max(last.start + 0.03, Math.min(last.end, out[i + 1][0].start));
  });
  return out;
}

/** One entry per picture to draw: { words, active, start, end, seq }. */
export function steps(style, phrases) {
  const each = (style.highlight?.mode ?? "none") !== "none";
  return phrases.flatMap((ph, seq) => {
    const words = ph.map((w) => w.text);
    return each
      ? ph.map((w, active) => ({ words, active, start: w.start, end: w.end, seq }))
      : [{ words, active: null, start: ph[0].start, end: ph.at(-1).end, seq }];
  });
}
