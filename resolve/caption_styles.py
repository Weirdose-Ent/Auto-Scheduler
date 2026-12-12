"""Caption styles: finding them and the parts that don't need Pillow.

Styles are JSON files: styles/default.json (the house style), styles/<group>.json
(a group's own style, made with extract_style.py) and styles/presets/*.json (the
built-in looks to pick from in Make shorts).
"""

from __future__ import annotations

import glob
import json
import os
import string

HERE = os.path.dirname(os.path.abspath(__file__))
STYLES = os.path.join(HERE, "styles")


def rgba(color, opacity: float = 1.0) -> tuple[int, int, int, int]:
    """'#RRGGBB', '#RRGGBBAA' or [r, g, b] (0-1) to an RGBA tuple."""
    if isinstance(color, (list, tuple)):
        r, g, b = (int(round(c * 255)) for c in color[:3])
        a = 255
    else:
        c = color.strip().lstrip("#")
        if len(c) in (3, 4):  # short form, #FC0
            c = "".join(ch * 2 for ch in c)
        r, g, b = int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
        a = int(c[6:8], 16) if len(c) == 8 else 255
    return (r, g, b, int(round(a * opacity)))


def set_case(text: str, case: str) -> str:
    if case == "upper":
        return text.upper()
    if case == "lower":
        return text.lower()
    if case == "title":
        return string.capwords(text)
    return text


def textplus_fallback(style: dict) -> dict:
    """A plain Text+ version of an overlay style, used when Pillow is missing."""
    fallback = dict(style)
    fallback["mode"] = "textplus"
    fallback["font"] = style.get("fallback_font", "Open Sans")
    fallback["font_style"] = style.get("fallback_font_style", "Bold")
    color = style.get("color", "#FFFFFF")
    fallback["color"] = [c / 255 for c in rgba(color)[:3]]
    stroke = style.get("stroke") or {}
    fallback["outline"] = {
        "enabled": bool(stroke.get("width")),
        "color": [c / 255 for c in rgba(stroke.get("color", "#000000"))[:3]],
        "thickness": 0.05,
    }
    ax, ay = style.get("anchor", [0.5, 0.68])
    fallback["center"] = [ax, 1 - ay]
    fallback["size"] = 0.08
    return fallback


def preset_files() -> list[str]:
    return sorted(glob.glob(os.path.join(STYLES, "presets", "*.json")))


def load(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)
