"""Which way up a phone video plays.

Phones often save a portrait video as a sideways (landscape) picture plus a note in
the file saying "turn this 90 degrees". This reads that note from MP4/MOV files, so
a portrait phone clip is never mistaken for a landscape one.
"""

from __future__ import annotations

import os
import struct

_CONTAINERS = {b"moov", b"trak"}


def _boxes(f, start: int, end: int):
    """(type, body start, body end) of each MP4 box between two file offsets."""
    pos = start
    while pos + 8 <= end:
        f.seek(pos)
        size, kind = struct.unpack(">I4s", f.read(8))
        head = 8
        if size == 1:
            size, head = struct.unpack(">Q", f.read(8))[0], 16
        elif size == 0:
            size = end - pos
        if size < head or pos + size > end:
            return
        yield kind, pos + head, pos + size
        pos += size


def _track_sizes(f, start: int, end: int):
    """(width, height, turned sideways) of each track that has a picture."""
    for kind, body, stop in _boxes(f, start, end):
        if kind in _CONTAINERS:
            yield from _track_sizes(f, body, stop)
        elif kind == b"tkhd":
            f.seek(body)
            data = f.read(stop - body)
            tail = 52 if data[:1] == b"\x01" else 40  # version 1 has 64-bit times
            a, b, _, c, d = struct.unpack(">5i", data[tail:tail + 20])
            w, h = struct.unpack(">2I", data[tail + 36:tail + 44])
            if w and h:
                yield w >> 16, h >> 16, a == 0 and d == 0 and b != 0 and c != 0


def as_shown(path: str, width: int, height: int) -> tuple[int, int]:
    """The clip's size the way it plays, given the size Resolve reports for it."""
    try:
        with open(path, "rb") as f:
            tracks = list(_track_sizes(f, 0, os.path.getsize(path)))
    except (OSError, struct.error):
        return width, height
    if not tracks:
        return width, height
    w, h, sideways = tracks[0]
    if sideways and (h > w) != (width > height):
        return height, width
    return width, height
