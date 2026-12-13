"""Draws one preview of a caption style, for the style editor in the app.

    python3 caption_preview.py style.json out.jpg [--width 360]
    python3 caption_preview.py style.json out.png --plain

--plain draws just the caption on a transparent background, cropped close.

Prints a JSON line: {"ok": true} or {"ok": false, "missing_font": "..."}.
"""

from __future__ import annotations

import argparse
import json
import sys

import caption_render as cr
import make_previews as mp


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("style")
    ap.add_argument("out")
    ap.add_argument("--width", type=int, default=360)
    ap.add_argument("--plain", action="store_true", help="Just the words, transparent, cropped close.")
    args = ap.parse_args()
    with open(args.style, encoding="utf-8") as f:
        style = json.load(f)
    words = mp.sample_words(style)
    if args.plain:
        mp.plain_image(style, words).save(args.out, format="PNG")
    else:
        frame = cr.preview(style, mp.cached_frame(), words, active=min(1, len(words) - 1))
        h = int(args.width * 1920 / 1080)
        frame.convert("RGB").resize((args.width, h), mp.Image.LANCZOS).save(args.out, format="JPEG", quality=86)
    info = {"ok": True}
    specs = [style] + list(style.get("lines") or [])
    for spec in specs:
        name = spec.get("font")
        if name and not cr.font_available(name, spec.get("weight")):
            info["missing_font"] = name
    json.dump(info, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
