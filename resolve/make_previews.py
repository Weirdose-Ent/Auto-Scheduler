"""Draws a preview image of every caption style, for the app's style picker.

    python3 make_previews.py --out ../src/assets/captions [--background frame.png] [--safe-zones]

Each style gets <name>.jpg (the caption over a frame) and <name>.png (just the
caption, transparent and cropped close). Without --background it draws a stand-in frame (a person against a soft,
out-of-focus room), so the previews can be made anywhere.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import random

from PIL import Image, ImageDraw, ImageFilter

import caption_render as cr

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLE = "honestly this is the part nobody tells you about".split()


def style_files() -> list[str]:
    files = [os.path.join(HERE, "styles", "default.json")]
    files += sorted(glob.glob(os.path.join(HERE, "styles", "presets", "*.json")))
    return files


def stand_in_frame(seed: int = 7) -> Image.Image:
    W, H = 1080, 1920
    rnd = random.Random(seed)
    top, bottom = (38, 52, 64), (120, 84, 58)
    ramp = Image.linear_gradient("L").resize((W, H))  # 0 at the top to 255 at the bottom
    img = Image.composite(Image.new("RGB", (W, H), bottom), Image.new("RGB", (W, H), top), ramp)
    bokeh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(bokeh)
    for _ in range(26):
        r = rnd.randint(40, 130)
        x, y = rnd.randint(-50, W + 50), rnd.randint(0, int(H * 0.7))
        warm = rnd.random() < 0.6
        col = (255, 196, 120, rnd.randint(40, 90)) if warm else (150, 200, 255, rnd.randint(30, 70))
        d.ellipse([x - r, y - r, x + r, y + r], fill=col)
    img = Image.alpha_composite(img.convert("RGBA"), bokeh.filter(ImageFilter.GaussianBlur(18)))
    person = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    p = ImageDraw.Draw(person)
    skin, shirt = (196, 150, 122, 255), (34, 36, 44, 255)
    p.rounded_rectangle([170, 1180, 910, 2100], radius=260, fill=shirt)  # shoulders
    p.rectangle([470, 1000, 610, 1230], fill=(176, 132, 106, 255))  # neck
    p.ellipse([360, 560, 720, 1080], fill=skin)  # head
    p.pieslice([350, 520, 730, 900], 180, 360, fill=(40, 30, 26, 255))  # hair
    person = person.filter(ImageFilter.GaussianBlur(3))
    rim = person.getchannel("A").filter(ImageFilter.GaussianBlur(14))
    glow = Image.new("RGBA", (W, H), (255, 214, 170, 0))
    glow.putalpha(rim.point(lambda v: int(v * 0.35)))
    img.alpha_composite(glow, (8, -6))
    img.alpha_composite(person)
    return img.convert("RGB")


def cached_frame() -> Image.Image:
    """The stand-in frame, kept in the temp folder so previews come back fast."""
    import tempfile

    path = os.path.join(tempfile.gettempdir(), "auto-scheduler-preview-frame-v1.jpg")
    try:
        return Image.open(path).convert("RGB")
    except OSError:
        img = stand_in_frame()
        try:
            img.save(path, quality=92)
        except OSError:
            pass
        return img


def sample_words(style: dict) -> list[str]:
    n = int(style.get("words_per_caption", 3))
    start = 4 if n <= 2 else 0  # one-word styles show a nicer word than "honestly"
    return SAMPLE[start:start + n]


def plain_image(style: dict, words: list[str] | None = None, scale: float = 0.6) -> Image.Image:
    """Just the caption, on a transparent background and cropped close around it,
    for the picker's plain view (no stand-in video behind the words)."""
    words = words or sample_words(style)
    style = {k: v for k, v in style.items() if k != "panel"}  # the dark side fade is a background too
    active = min(1, len(words) - 1) if cr.highlights(style) else None
    img = cr.render_frame(style, words, active)
    box = img.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    if not box:
        return Image.new("RGBA", (8, 8), (0, 0, 0, 0))
    pad = 24
    l, t, r, b = box
    img = img.crop((max(0, l - pad), max(0, t - pad), min(img.width, r + pad), min(img.height, b + pad)))
    return img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)


def draw_safe_zones(img: Image.Image) -> Image.Image:
    out = img.convert("RGBA")
    layer = Image.new("RGBA", out.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    l, t, r, b = cr.SAFE
    shade = (255, 60, 60, 70)
    d.rectangle([0, 0, out.width, t], fill=shade)
    d.rectangle([0, b, out.width, out.height], fill=shade)
    d.rectangle([r, t, out.width, b], fill=shade)
    d.rectangle([0, t, l, b], fill=shade)
    d.rectangle([l, t, r, b], outline=(255, 255, 255, 160), width=3)
    out.alpha_composite(layer)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--background")
    ap.add_argument("--safe-zones", action="store_true", help="Shade the areas the apps cover.")
    ap.add_argument("--width", type=int, default=360, help="Width of the saved previews.")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    bg = Image.open(args.background) if args.background else cached_frame()
    for path in style_files():
        style = json.load(open(path, encoding="utf-8"))
        name = os.path.splitext(os.path.basename(path))[0]
        if style.get("stand_in") and not args.background:
            # Uses a font from someone's own computer: the app draws this preview
            # on each computer instead, with the real font where it's installed.
            print("skip (computer's own font)", name)
            continue
        words = sample_words(style)
        frame = cr.preview(style, bg, words, active=min(1, len(words) - 1))
        if args.safe_zones:
            frame = draw_safe_zones(frame)
        h = int(args.width * 1920 / 1080)
        frame.convert("RGB").resize((args.width, h), Image.LANCZOS).save(
            os.path.join(args.out, f"{name}.jpg"), quality=86)
        plain_image(style, words).save(os.path.join(args.out, f"{name}.png"), optimize=True)
        print("preview", name)


if __name__ == "__main__":
    main()
