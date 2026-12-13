"""Finds fonts by family and weight: the free fonts in fonts/ plus the ones
installed on this computer, so caption styles can use a font like the ones in
past videos without shipping it.

    python3 font_index.py            # JSON list of families and their weights

The list is cached in the temp folder and rebuilt when a font folder changes.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile

from PIL import ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
BUNDLED = os.path.join(HERE, "fonts")
EXTS = (".ttf", ".otf", ".ttc")
CACHE = os.path.join(tempfile.gettempdir(), "auto-scheduler-fonts.json")
CACHE_VERSION = 2

# Names for weights, so "Bold" in a style finds "Bold", "Bold Italic" is kept apart, etc.
WEIGHT_ORDER = ["Thin", "Hairline", "ExtraLight", "UltraLight", "Light", "Regular", "Book", "Normal",
                "Medium", "SemiBold", "DemiBold", "Bold", "ExtraBold", "UltraBold", "Black", "Heavy"]


def font_dirs() -> list[str]:
    dirs = [BUNDLED]
    if sys.platform.startswith("win"):
        windir = os.environ.get("WINDIR", r"C:\Windows")
        dirs.append(os.path.join(windir, "Fonts"))
        local = os.environ.get("LOCALAPPDATA")
        if local:
            dirs.append(os.path.join(local, "Microsoft", "Windows", "Fonts"))
    elif sys.platform == "darwin":
        dirs += ["/Library/Fonts", "/System/Library/Fonts", os.path.expanduser("~/Library/Fonts")]
    else:
        dirs += ["/usr/share/fonts", "/usr/local/share/fonts", os.path.expanduser("~/.local/share/fonts"),
                 os.path.expanduser("~/.fonts")]
    return [d for d in dirs if os.path.isdir(d)]


def _files(d: str):
    for root, _, files in os.walk(d):
        for f in files:
            if f.lower().endswith(EXTS):
                yield os.path.join(root, f)


def _stamp(dirs: list[str]) -> dict:
    out = {}
    for d in dirs:
        try:
            out[d] = [os.path.getmtime(d), sum(1 for _ in _files(d))]
        except OSError:
            pass
    return out


def _scan(dirs: list[str]) -> list[dict]:
    """One entry per (family, style): {family, style, path, index, variation, bundled}."""
    entries = []
    seen = set()
    for d in dirs:
        bundled = d == BUNDLED
        for path in _files(d):
            faces = 4 if path.lower().endswith(".ttc") else 1
            for index in range(faces):
                try:
                    f = ImageFont.truetype(path, 20, index=index)
                except OSError:
                    break
                family, style = f.getname()
                if not family:
                    continue
                variations = []
                try:
                    variations = [v.decode() if isinstance(v, bytes) else v for v in f.get_variation_names()]
                except (OSError, AttributeError):
                    pass
                for var in variations or [None]:
                    st = var or style or "Regular"
                    key = (family.lower(), st.lower())
                    if key in seen:
                        continue
                    seen.add(key)
                    entries.append({"family": family, "style": st, "path": path, "index": index,
                                    "variation": var, "bundled": bundled})
    return entries


_index: list[dict] | None = None


def index() -> list[dict]:
    global _index
    if _index is not None:
        return _index
    dirs = font_dirs()
    stamp = _stamp(dirs)
    try:
        with open(CACHE, encoding="utf-8") as fh:
            cached = json.load(fh)
        if cached.get("version") == CACHE_VERSION and cached.get("stamp") == json.loads(json.dumps(stamp)):
            _index = cached["entries"]
            return _index
    except (OSError, ValueError, KeyError):
        pass
    _index = _scan(dirs)
    try:
        with open(CACHE, "w", encoding="utf-8") as fh:
            json.dump({"version": CACHE_VERSION, "stamp": stamp, "entries": _index}, fh)
    except OSError:
        pass
    return _index


def _norm(s: str) -> str:
    return "".join(ch for ch in s.lower() if ch.isalnum())


def find(family: str, weight: str | None = None) -> dict | None:
    """Best match for a family (case and spaces ignored) and weight/style name."""
    fam = _norm(family)
    faces = [e for e in index() if _norm(e["family"]) == fam]
    if not faces:
        # Families like "Montserrat Black" are stored as their own family.
        faces = [e for e in index() if _norm(e["family"]).startswith(fam)]
    if not faces:
        return None
    want = _norm(weight or "Regular")
    for e in faces:
        if _norm(e["style"]) == want:
            return e
    if want in ("regular", "normal", "book"):
        plain = [e for e in faces if "italic" not in _norm(e["style"])]
        return (plain or faces)[0]
    for e in faces:
        if want in _norm(e["style"]) and "italic" not in _norm(e["style"]):
            return e
    return faces[0]


def families() -> list[dict]:
    """[{family, styles: [...], bundled, files: {style: file in fonts/}}] sorted by name, styles in weight order."""
    by: dict[str, dict] = {}
    for e in index():
        f = by.setdefault(e["family"], {"family": e["family"], "styles": [], "bundled": e["bundled"], "files": {}})
        if e["style"] not in f["styles"]:
            f["styles"].append(e["style"])
        if e["bundled"]:
            f["files"][e["style"]] = os.path.basename(e["path"])

    def weight_key(s: str) -> tuple:
        n = _norm(s)
        hits = [(len(w), i) for i, w in enumerate(WEIGHT_ORDER) if _norm(w) in n]
        rank = max(hits)[1] if hits else 5
        return ("italic" in n, rank, s)

    for f in by.values():
        f["styles"].sort(key=weight_key)
    return sorted(by.values(), key=lambda f: f["family"].lower())


if __name__ == "__main__":
    json.dump(families(), sys.stdout)
