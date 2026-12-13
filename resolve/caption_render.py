"""Draws captions as transparent 1080x1920 PNGs, one per caption step.

The "overlay" caption styles (styles/*.json with "mode": "overlay") are drawn
here with Pillow and the free fonts in fonts/, then laid over the short in
Resolve as still images. Drawing them ourselves gives what Text+ can't do from
a script: the word being said in another colour or on a box, words still to
come dimmed, a block of lines in mixed fonts down the left side, and so on.
The same code draws the preview images the app shows for each style.

Needs Pillow (`py -3 -m pip install pillow`). Without it the pipeline falls
back to plain Text+ captions in the style's colours.
"""

from __future__ import annotations

import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from caption_styles import rgba, set_case
from captions import Caption

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, "fonts")

# Where the apps' own buttons and text sit on a 1080x1920 frame. Captions are
# kept inside this box (left, top, right, bottom) so TikTok, Reels, Shorts and
# Facebook don't cover them: roughly the top 250 px (account name, search), the
# bottom 500 px (caption, music, buttons) and the right 180 px (like/share rail).
SAFE = (60, 250, 900, 1420)

_font_cache: dict[tuple, ImageFont.FreeTypeFont] = {}


def font(name: str, size: int, weight: str | None = None, fallback: str | None = None) -> ImageFont.FreeTypeFont:
    """A font by file name in fonts/ (or full path), or by family name and weight,
    looked up in fonts/ and the fonts installed on this computer. Falls back to
    `fallback` (a font file or family), else Montserrat, when the family isn't on this computer."""
    key = (name, int(size), weight, fallback)
    if key in _font_cache:
        return _font_cache[key]
    path = name if os.path.isabs(name) else os.path.join(FONTS, name)
    if os.path.isfile(path):
        f = ImageFont.truetype(path, int(size))
    else:
        import font_index

        e = font_index.find(name, weight)
        if e is None and fallback:
            f = font(fallback, size)
            _font_cache[key] = f
            return f
        e = e or font_index.find("Montserrat", weight or "ExtraBold")
        if e is None:
            f = ImageFont.truetype(os.path.join(FONTS, "Montserrat-ExtraBold.ttf"), int(size))
        else:
            f = ImageFont.truetype(e["path"], int(size), index=int(e.get("index", 0)))
            if e.get("variation"):
                try:
                    f.set_variation_by_name(e["variation"])
                except (OSError, ValueError):
                    pass
    _font_cache[key] = f
    return f


def font_for(spec: dict, size: int, style: dict | None = None) -> ImageFont.FreeTypeFont:
    """The font for a style (or one line of a left block): `font` plus optional `weight`."""
    style = style or spec
    name = spec.get("font") or style.get("font", "Montserrat-ExtraBold.ttf")
    weight = spec.get("weight") if spec.get("font") else style.get("weight")
    # A font from someone's own computer may be missing on a teammate's: use the
    # style's stand-in (a free font that ships with the app) there.
    fallback = spec.get("stand_in") or style.get("stand_in")
    return font(name, size, weight, fallback)


def font_available(name: str, weight: str | None = None) -> bool:
    if os.path.isfile(name if os.path.isabs(name) else os.path.join(FONTS, name)):
        return True
    import font_index

    return font_index.find(name, weight) is not None


# --------------------------------------------------------------------------
# Words
# --------------------------------------------------------------------------

def word_width(text: str, f: ImageFont.FreeTypeFont, tracking: float = 0) -> float:
    if not tracking:
        return f.getlength(text)
    return sum(f.getlength(ch) for ch in text) + tracking * max(0, len(text) - 1)


def draw_word(draw: ImageDraw.ImageDraw, x: float, baseline: float, text: str, f, fill,
              stroke: int = 0, stroke_fill=None, tracking: float = 0, bounce: dict | None = None) -> None:
    kw = {"font": f, "fill": fill, "anchor": "ls"}
    if stroke:
        kw.update(stroke_width=int(stroke), stroke_fill=stroke_fill)
    if bounce:
        _draw_bouncy(draw, x, baseline, text, f, kw, tracking, bounce)
        return
    if not tracking:
        draw.text((x, baseline), text, **kw)
        return
    for ch in text:
        draw.text((x, baseline), ch, **kw)
        x += f.getlength(ch) + tracking


def _draw_bouncy(draw, x, baseline, text, f, kw, tracking, bounce: dict) -> None:
    """Hand-lettered look: each letter tilted and lifted a little differently.
    The wobble comes from the word and letter, so a word looks the same in every
    frame it's on screen."""
    import random

    angle = float(bounce.get("angle", 6))
    lift = float(bounce.get("lift", 0.06)) * f.size
    pad = int(kw.get("stroke_width", 0)) + int(f.size * 0.3)
    ascent, descent = f.getmetrics()
    canvas = draw._image
    for i, ch in enumerate(text):
        w = f.getlength(ch)
        if ch.strip():
            rnd = random.Random(f"{text.lower()}:{i}")
            cw, chh = int(w + 2 * pad), int(ascent + descent + 2 * pad)
            tile = Image.new("RGBA", (cw, chh), (0, 0, 0, 0))
            ImageDraw.Draw(tile).text((pad, pad + ascent), ch, **kw)
            tile = tile.rotate(rnd.uniform(-angle, angle), resample=Image.BICUBIC, center=(cw / 2, pad + ascent * 0.6))
            dy = rnd.uniform(-lift, lift)
            canvas.alpha_composite(tile, (int(round(x - pad)), int(round(baseline - ascent - pad + dy))))
        x += w + tracking


def rounded_box(draw: ImageDraw.ImageDraw, box, radius: int, fill) -> None:
    draw.rounded_rectangle([int(v) for v in box], radius=int(radius), fill=fill)


def add_shadow(canvas: Image.Image, layer: Image.Image, shadow: dict) -> None:
    """Paste a soft shadow of `layer` (its alpha) under where it will go."""
    if not shadow or not shadow.get("enabled", True):
        return
    color = rgba(shadow.get("color", "#000000"), float(shadow.get("opacity", 0.6)))
    alpha = layer.getchannel("A")
    blur = float(shadow.get("blur", 10))
    if blur:
        alpha = alpha.filter(ImageFilter.GaussianBlur(blur))
    alpha = alpha.point(lambda v: int(v * color[3] / 255))
    solid = Image.new("RGBA", canvas.size, color[:3] + (0,))
    solid.putalpha(alpha)
    dx, dy = shadow.get("offset", [0, 6])
    canvas.alpha_composite(solid, (int(dx), int(dy)))


# --------------------------------------------------------------------------
# Layouts
# --------------------------------------------------------------------------

def _lines_layout(style: dict, words: list[str], active: int | None, seq: int, size) -> Image.Image:
    """Centred lines: classic, karaoke, box highlight, punch, editorial."""
    W, H = size
    case = style.get("case", "as-is")
    words = [set_case(w, case) for w in words]
    base_size = int(style.get("size", 90))
    f = font_for(style, base_size)
    tracking = float(style.get("tracking", 0))
    space = f.getlength(" ") * float(style.get("word_spacing", 1.0)) + tracking
    max_w = W * float(style.get("max_width", 0.78))
    max_lines = int(style.get("max_lines", 2))

    per_row = int(style.get("words_per_line", 0) or 0)
    if per_row > 0:
        # Fixed words per row: shrink the text until the widest row fits.
        rows = [list(range(i, min(i + per_row, len(words)))) for i in range(0, len(words), per_row)]
        if len(rows) > max_lines:
            rows = rows[: max_lines - 1] + [sum(rows[max_lines - 1:], [])]

        def row_w(ix):
            return sum(word_width(words[i], f, tracking) for i in ix) + space * (len(ix) - 1)

        widest = max(row_w(r) for r in rows)
        if widest > max_w:
            base_size = int(base_size * max_w / widest)
            f = font_for(style, base_size)
            space = f.getlength(" ") * float(style.get("word_spacing", 1.0)) + tracking
    else:
        rows = None

    # Very long single words shrink to fit the width.
    widest = max((word_width(w, f, tracking) for w in words), default=0)
    if widest > max_w:
        base_size = int(base_size * max_w / widest)
        f = font_for(style, base_size)
        space = f.getlength(" ") * float(style.get("word_spacing", 1.0)) + tracking

    # Greedy line breaking.
    lines: list[list[int]] = [[]]
    width = 0.0
    for i, w in enumerate(words):
        ww = word_width(w, f, tracking)
        if lines[-1] and width + space + ww > max_w and len(lines) < max_lines:
            lines.append([])
            width = 0.0
        width += (space if lines[-1] else 0) + ww
        lines[-1].append(i)

    if rows is not None:
        lines = rows
    elif len(lines) == 2:
        # Two lines read best when they're about the same length: pick the break
        # with the narrowest longer line (top line may be the longer one).
        idx = lines[0] + lines[1]

        def line_w(ix):
            return sum(word_width(words[i], f, tracking) for i in ix) + space * (len(ix) - 1)

        best = min(range(1, len(idx)), key=lambda k: (max(line_w(idx[:k]), line_w(idx[k:])), -k))
        if line_w(idx[:best]) <= max_w and line_w(idx[best:]) <= max_w:
            lines = [idx[:best], idx[best:]]

    ascent, descent = f.getmetrics()
    cap = ascent * 0.72  # visual height of capitals, close enough for centring
    line_h = (ascent + descent) * float(style.get("line_spacing", 1.05))
    block_h = cap + line_h * (len(lines) - 1)
    ax, ay = style.get("anchor", [0.5, 0.68])
    cx, cy = W * ax, H * ay
    top = cy - block_h / 2
    # Keep the block inside the safe area.
    top = max(SAFE[1], min(top, SAFE[3] - block_h))

    hl = style.get("highlight") or {}
    mode = hl.get("mode", "none") if active is not None else "none"
    color = style.get("color", "#FFFFFF")
    cycle = style.get("colors_cycle")
    if cycle:
        color = cycle[seq % len(cycle)]
    stroke = style.get("stroke") or {}
    sw = int(stroke.get("width", 0))
    sfill = rgba(stroke.get("color", "#000000")) if sw else None

    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    text_layer = Image.new("RGBA", size, (0, 0, 0, 0))
    box_layer = Image.new("RGBA", size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(box_layer)
    td = ImageDraw.Draw(text_layer)

    # An outline grows each word by its width on both sides, and an enlarged active
    # word grows into its neighbours: leave room for both so words never touch.
    space += 2 * sw
    grow = float(hl.get("scale", 1.0)) if mode in ("color", "karaoke", "box") else 1.0
    f_big = font_for(style, int(base_size * grow)) if grow > 1 else f
    placed = []  # (index, x, baseline, width, line)
    for li, line in enumerate(lines):
        widths = [word_width(words[i], f_big if i == active else f, tracking) for i in line]
        total = sum(widths) + space * (len(line) - 1)
        x = cx - total / 2
        baseline = top + cap + li * line_h
        for i, ww in zip(line, widths):
            placed.append((i, x, baseline, ww, li))
            x += ww + space

    # Background box behind the whole phrase, or behind each line.
    box = style.get("box")
    if box:
        px, py = box.get("pad", [32, 20])
        fill = rgba(box.get("color", "#000000"), float(box.get("opacity", 0.55)))
        if box.get("per_line"):
            for li in range(len(lines)):
                ws = [p for p in placed if p[4] == li]
                x0 = ws[0][1]
                x1 = ws[-1][1] + ws[-1][3]
                b = ws[0][2]
                rounded_box(bd, (x0 - px, b - cap - py, x1 + px, b + descent * 0.4 + py), box.get("radius", 12), fill)
        else:
            x0 = min(p[1] for p in placed)
            x1 = max(p[1] + p[3] for p in placed)
            rounded_box(bd, (x0 - px, top - py, x1 + px, top + block_h + descent * 0.4 + py), box.get("radius", 28), fill)

    scale = float(hl.get("scale", 1.0))
    for i, x, baseline, ww, _ in placed:
        word = words[i]
        fill = rgba(color)
        wf = f
        wx = x
        is_active = i == active
        if mode == "karaoke" and active is not None and i > active:
            fill = rgba(color, float(hl.get("upcoming_opacity", 0.45)))
        if is_active and mode in ("color", "karaoke", "box"):
            if scale != 1.0:
                wf = f_big  # its slot was measured at this size
            if mode == "box":
                px, py = hl.get("pad", [18, 8])
                rounded_box(bd, (wx - px, baseline - cap * (scale if scale > 1 else 1) - py,
                                 wx + ww + px, baseline + descent * 0.35 + py),
                            hl.get("radius", 16), rgba(hl.get("color", "#4F46E5")))
                fill = rgba(hl.get("text_color", color))
            else:
                fill = rgba(hl.get("color", "#FFD60A"))
        word_sw = 0 if (is_active and mode == "box" and not hl.get("keep_stroke")) else sw
        draw_word(td, wx, baseline, word, wf, fill, word_sw, sfill, tracking, style.get("bounce"))

    angle = float(style.get("rotate", 0))
    if style.get("rotate_alternate"):
        angle = angle if seq % 2 == 0 else -angle
    if angle:
        box_layer = box_layer.rotate(angle, resample=Image.BICUBIC, center=(cx, cy))
        text_layer = text_layer.rotate(angle, resample=Image.BICUBIC, center=(cx, cy))

    add_shadow(canvas, box_layer if box else text_layer, style.get("shadow"))
    canvas.alpha_composite(box_layer)
    canvas.alpha_composite(text_layer)
    return canvas


def _left_block_layout(style: dict, words: list[str], active: int | None, seq: int, size) -> Image.Image:
    """A block of stacked lines down the left side, each line in its own font."""
    W, H = size
    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    panel = style.get("panel")
    if panel:
        # A dark wash from the left edge that fades out, so the text reads on any shot.
        pw = int(W * float(panel.get("width", 0.7)))
        base = rgba(panel.get("color", "#000000"), float(panel.get("opacity", 0.6)))
        grad = Image.new("RGBA", (pw, 1))
        solid = float(panel.get("solid", 0.55))
        for x in range(pw):
            t = x / pw
            a = 1.0 if t < solid else max(0.0, 1 - (t - solid) / (1 - solid))
            a = a * a * (3 - 2 * a)  # smooth fall-off
            grad.putpixel((x, 0), base[:3] + (int(base[3] * a),))
        canvas.alpha_composite(grad.resize((pw, H)), (0, 0))

    per_line = max(1, int(style.get("words_per_line", 2)))
    groups = [list(range(i, min(i + per_line, len(words)))) for i in range(0, len(words), per_line)]
    specs = style.get("lines") or [{"font": style.get("font", "Anton-Regular.ttf"), "size": 140}]
    left = W * float(style.get("x", 0.07))
    max_w = W * float(style.get("max_width", 0.6))
    gap = float(style.get("line_gap", 18))
    hl = style.get("highlight") or {}
    mode = hl.get("mode", "none") if active is not None else "none"

    rows = []
    for gi, idxs in enumerate(groups):
        spec = specs[(gi + seq * int(style.get("rotate_fonts", 0))) % len(specs)]
        case = spec.get("case", style.get("case", "as-is"))
        texts = [set_case(words[i], case) for i in idxs]
        tracking = float(spec.get("tracking", 0))
        sz = int(spec.get("size", 120))
        f = font_for(spec, sz)
        line = " ".join(texts)
        w = word_width(line, f, tracking)
        if w > max_w:
            sz = max(24, int(sz * max_w / w))
            f = font_for(spec, sz)
        ascent, descent = f.getmetrics()
        rows.append({"idx": idxs, "texts": texts, "font": f, "spec": spec, "tracking": tracking,
                     "cap": ascent * 0.72, "descent": descent})

    total = sum(r["cap"] for r in rows) + gap * (len(rows) - 1)
    cy = H * float(style.get("anchor_y", 0.5))
    y = max(SAFE[1], min(cy - total / 2, SAFE[3] - total))

    text_layer = Image.new("RGBA", size, (0, 0, 0, 0))
    td = ImageDraw.Draw(text_layer)
    accent = style.get("accent_bar")
    for r in rows:
        baseline = y + r["cap"]
        x = left
        f = r["font"]
        spec = r["spec"]
        space = f.getlength(" ") + r["tracking"]
        for i, t in zip(r["idx"], r["texts"]):
            fill = rgba(spec.get("color", style.get("color", "#FFFFFF")))
            if mode == "karaoke" and i > active:
                fill = rgba(spec.get("color", style.get("color", "#FFFFFF")), float(hl.get("upcoming_opacity", 0.4)))
            if i == active and mode in ("color", "karaoke"):
                fill = rgba(hl.get("color", "#C6FF3D"))
            draw_word(td, x, baseline, t, f, fill, int(spec.get("stroke", 0)),
                      rgba(spec.get("stroke_color", "#000000")), r["tracking"], spec.get("bounce") or style.get("bounce"))
            x += word_width(t, f, r["tracking"]) + space
        y = baseline + gap
    if accent:
        # A thin coloured rule beside the block.
        ad = ImageDraw.Draw(canvas)
        top = max(SAFE[1], min(cy - total / 2, SAFE[3] - total))
        ad.rectangle([left - 28, top, left - 28 + int(accent.get("width", 8)), top + total],
                     fill=rgba(accent.get("color", "#C6FF3D")))
    add_shadow(canvas, text_layer, style.get("shadow"))
    canvas.alpha_composite(text_layer)
    return canvas


LAYOUTS = {"lines": _lines_layout, "left_block": _left_block_layout}


def blank_image(size: tuple[int, int]) -> Image.Image:
    """A fully transparent frame, for the gaps between captions."""
    return Image.new("RGBA", size, (0, 0, 0, 0))


def render_frame(style: dict, words: list[str], active: int | None = None, seq: int = 0,
                 size: tuple[int, int] = (1080, 1920)) -> Image.Image:
    """One caption image: `words` on screen, `active` the index being said (or None)."""
    layout = LAYOUTS.get(style.get("layout", "lines"), _lines_layout)
    if not words:
        return Image.new("RGBA", size, (0, 0, 0, 0))
    return layout(style, words, active, seq, size)


# --------------------------------------------------------------------------
# From phrases to image steps
# --------------------------------------------------------------------------

def highlights(style: dict) -> bool:
    return (style.get("highlight") or {}).get("mode", "none") != "none"


def steps(style: dict, phrases: list[list[Caption]]) -> list[tuple[list[str], int | None, int, int, int]]:
    """(words, active index, start, end, phrase number) for each image to draw.

    Styles that highlight the spoken word get one image per word; the others
    one image per phrase.
    """
    out = []
    for n, ph in enumerate(phrases):
        words = [w.text for w in ph]
        if highlights(style):
            for i, w in enumerate(ph):
                out.append((words, i, w.start, w.end, n))
        else:
            out.append((words, None, ph[0].start, ph[-1].end, n))
    return out


def _letters(n: int) -> str:
    """0 -> 'aaaa', 1 -> 'aaab' ... File names without digits, so Resolve doesn't
    import the captions as one image sequence."""
    s = ""
    for _ in range(4):
        n, r = divmod(n, 26)
        s = chr(97 + r) + s
    return s


def write_images(style: dict, phrases: list[list[Caption]], folder: str,
                 size: tuple[int, int] = (1080, 1920)) -> list[tuple[str, int, int]]:
    """Draw every step to `folder`. Returns (path, start, end) per image."""
    os.makedirs(folder, exist_ok=True)
    out = []
    for k, (words, active, start, end, n) in enumerate(steps(style, phrases)):
        if end <= start:
            continue
        path = os.path.join(folder, f"caption-{_letters(k)}.png")
        render_frame(style, words, active, n, size).save(path, optimize=False, compress_level=1)
        out.append((path, start, end))
    return out


def preview(style: dict, background: Image.Image, words: list[str], active: int | None = 1,
            seq: int = 0) -> Image.Image:
    """The style over a background frame, for the app's style picker."""
    frame = background.convert("RGBA").resize((1080, 1920))
    frame.alpha_composite(render_frame(style, words, active if highlights(style) else None, seq))
    return frame


if __name__ == "__main__":  # pragma: no cover - quick visual check
    import json
    import sys

    st = json.load(open(sys.argv[1], encoding="utf-8"))
    render_frame(st, "this is how the captions look".split(), 1).save(sys.argv[2])
    print("wrote", sys.argv[2])
