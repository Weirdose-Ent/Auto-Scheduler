#!/usr/bin/env python3
"""Read the caption style out of a past short in DaVinci Resolve.

Looks at every Text+ title in a timeline (and inside timelines nested in it),
takes the most common font, size, colours, outline and position, and works out
how many words each caption shows and whether they're lower case or have
punctuation. Writes a style JSON for shorts_pipeline.py.

Only reads: it never changes or saves the project.

    python extract_style.py --project "My Shorts" --timeline "CaptionWords" \
        --group mygroup --name "Font Name Look" --out styles/mygroup.json

One style per group: never mix timelines from different groups' projects in one
style (the Auto Scheduler keeps each group's data separate).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from shorts_pipeline import connect  # noqa: E402

INPUTS = ["Font", "Style", "Size", "Center", "Red1", "Green1", "Blue1", "Enabled2", "Red2", "Green2",
          "Blue2", "Thickness2", "Enabled3", "LineSpacing", "CharacterSpacing"]


def text_items(project, timeline, depth=0, seen=None):
    """Yield Text+ timeline items, following nested timelines once."""
    seen = seen or set()
    if timeline.GetName() in seen or depth > 2:
        return
    seen.add(timeline.GetName())
    for track in range(1, timeline.GetTrackCount("video") + 1):
        for item in timeline.GetItemListInTrack("video", track) or []:
            if item.GetFusionCompCount():
                comp = item.GetFusionCompByIndex(1)
                tools = comp.GetToolList(False, "TextPlus") or {}
                for tool in tools.values():
                    yield tool
            mpi = item.GetMediaPoolItem()
            if mpi and mpi.GetClipProperty("Type") == "Timeline":
                nested = _timeline_by_name(project, mpi.GetName())
                if nested:
                    yield from text_items(project, nested, depth + 1, seen)


def _timeline_by_name(project, name):
    for i in range(1, project.GetTimelineCount() + 1):
        t = project.GetTimelineByIndex(i)
        if t.GetName() == name:
            return t
    return None


def most_common(values):
    values = [v for v in values if v is not None]
    if not values:
        return None
    return Counter(values).most_common(1)[0][0]


def r3(x):
    return None if x is None else round(float(x), 3)


def summarise(tools) -> dict:
    rows = []
    for tool in tools:
        row = {k: tool.GetInput(k) for k in INPUTS}
        row["text"] = tool.GetInput("StyledText") or ""
        rows.append(row)
    if not rows:
        raise SystemExit("No Text+ titles found in that timeline.")

    def pick(key):
        return most_common([r3(r[key]) if isinstance(r[key], (int, float)) else r[key] for r in rows])

    centers = [r["Center"] for r in rows if isinstance(r["Center"], dict)]
    center = most_common([(r3(c.get(1)), r3(c.get(2))) for c in centers]) or (0.5, 0.3)
    texts = [r["text"].strip() for r in rows if r["text"].strip()]
    words = [len(t.split()) for t in texts]
    letters = "".join(texts)
    has_upper = any(ch.isupper() for ch in letters)
    has_lower = any(ch.islower() for ch in letters)
    if has_upper and not has_lower:
        case = "upper"
    elif has_lower and not has_upper:
        case = "lower"
    else:
        case = "as-is"
    punct = sum(1 for t in texts if re.search(r"[.,!?;:]", t))

    return {
        "mode": "textplus",
        "words_per_caption": max(1, round(sum(words) / len(words))) if words else 1,
        "case": case,
        "remove_punctuation": punct / max(1, len(texts)) < 0.05,
        "font": pick("Font"),
        "font_style": pick("Style"),
        "size": pick("Size"),
        "color": [pick("Red1"), pick("Green1"), pick("Blue1")],
        "outline": {
            "enabled": bool(pick("Enabled2")),
            "color": [pick("Red2"), pick("Green2"), pick("Blue2")],
            "thickness": pick("Thickness2"),
        },
        "shadow": {"enabled": bool(pick("Enabled3"))},
        "center": list(center),
        "line_spacing": pick("LineSpacing"),
        "character_spacing": pick("CharacterSpacing"),
        "samples": len(rows),
    }


def main(argv=None, resolve=None) -> int:
    ap = argparse.ArgumentParser(description="Make a caption style JSON from a past short in Resolve.")
    ap.add_argument("--project", required=True)
    ap.add_argument("--timeline", required=True)
    ap.add_argument("--group", required=True, help="Group id this style belongs to.")
    ap.add_argument("--name", help="Display name (default: the group id).")
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)

    resolve = resolve or connect()
    pm = resolve.GetProjectManager()
    project = pm.LoadProject(args.project)
    if not project:
        raise SystemExit(f"Project not found: {args.project}")
    timeline = _timeline_by_name(project, args.timeline)
    if not timeline:
        raise SystemExit(f"Timeline not found: {args.timeline}")

    style = {"name": args.name or args.group, "group": args.group}
    style.update(summarise(list(text_items(project, timeline))))
    style["chars_per_line"] = 18
    style["lines"] = 1
    style["min_frames"] = 2
    style["source"] = {"project": args.project, "timeline": args.timeline}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(style, f, indent=2)
    print(json.dumps(style, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
