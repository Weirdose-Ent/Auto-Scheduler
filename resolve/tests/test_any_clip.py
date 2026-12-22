"""Portrait, square and landscape clips through the pipeline, with a stand-in for Resolve."""
import os
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import shorts_pipeline as sp  # noqa: E402
from orientation import as_shown  # noqa: E402

UPRIGHT = (1, 0, 0, 1)
TURNED = (0, 1, -1, 0)  # "play this turned 90 degrees"


def _box(kind, body):
    return struct.pack(">I4s", len(body) + 8, kind) + body


def _mp4(w, h, turn, version=0):
    a, b, c, d = (n << 16 for n in turn)
    head = bytes([version]) + bytes(51 if version else 39)
    tkhd = head + struct.pack(">9i", a, b, 0, c, d, 0, 0, 0, 1 << 30) + struct.pack(">2I", w << 16, h << 16)
    sound = _box(b"trak", _box(b"tkhd", bytes(40) + struct.pack(">9i", 1 << 16, 0, 0, 0, 1 << 16, 0, 0, 0, 1 << 30) + bytes(8)))
    f = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
    f.write(_box(b"ftyp", b"isom0000") + _box(b"mdat", bytes(100)) + _box(b"moov", sound + _box(b"trak", _box(b"tkhd", tkhd))))
    f.close()
    return f.name


class AsShown(unittest.TestCase):
    def check(self, path, reported, expected):
        self.addCleanup(lambda: os.path.exists(path) and os.remove(path))
        self.assertEqual(as_shown(path, *reported), expected)

    def test_sideways_phone_clip_is_portrait(self):
        self.check(_mp4(1920, 1080, TURNED), (1920, 1080), (1080, 1920))
        self.check(_mp4(1920, 1080, TURNED, version=1), (1920, 1080), (1080, 1920))

    def test_not_turned_twice_when_resolve_already_did(self):
        self.check(_mp4(1920, 1080, TURNED), (1080, 1920), (1080, 1920))

    def test_ordinary_clip_is_left_alone(self):
        self.check(_mp4(1920, 1080, UPRIGHT), (1920, 1080), (1920, 1080))

    def test_other_or_missing_files_use_what_resolve_says(self):
        with tempfile.NamedTemporaryFile(suffix=".mxf", delete=False) as f:
            f.write(b"not an mp4 at all" * 9)
        self.check(f.name, (1920, 1080), (1920, 1080))
        self.assertEqual(as_shown("/nowhere.mp4", 10, 20), (10, 20))


class AnyClip(unittest.TestCase):
    def run_clip(self, size, layout="auto", no_reframe=False):
        item = mock.Mock()
        item.SmartReframe.return_value = True
        tl = mock.Mock()
        tl.GetSetting.return_value = "25"
        tl.GetStartFrame.return_value = 0
        tl.GetItemListInTrack.return_value = [item]
        pl = sp.Pipeline.__new__(sp.Pipeline)
        pl.fps = 25.0
        pl.style = {}
        pl.args = types.SimpleNamespace(out=tempfile.mkdtemp(), width=1080, height=1920, layout=layout,
                                        no_reframe=no_reframe, no_captions=False, no_render=True, timeout=5, blur=40)
        pl.project = mock.Mock()
        pl.project.GetTimelineCount.return_value = 0
        pl.media_pool = mock.Mock()
        pl.media_pool.ImportMedia.return_value = [mock.Mock(GetClipProperty=lambda key: size)]
        pl.media_pool.CreateTimelineFromClips.return_value = tl
        pl.make_wide = mock.Mock()
        pl.add_captions = mock.Mock(return_value=[sp.Caption("hi", 0, 10)])
        with mock.patch.object(sp, "wait_for"), mock.patch.object(sp, "count_faces", return_value=None):
            rec = pl.process("/nowhere/clip.mp4")
        self.assertEqual(rec["captions"], 1)  # whatever the shape, it gets captions
        return item.SmartReframe.called, pl.make_wide.called

    def test_landscape_is_still_reframed(self):
        self.assertEqual(self.run_clip("1920x1080"), (True, False))
        self.assertEqual(self.run_clip("1920x1080", layout="wide"), (False, True))
        self.assertEqual(self.run_clip("1920x1080", no_reframe=True), (False, False))

    def test_portrait_9x16_is_kept_as_filmed(self):
        for size in ("1080x1920", "2160x3840", "720x1280"):
            for layout in ("auto", "follow", "wide"):
                self.assertEqual(self.run_clip(size, layout=layout), (False, False), (size, layout))

    def test_other_portrait_shapes_and_square_keep_the_whole_picture(self):
        for size in ("1080x1350", "1080x1080", "1170x2532"):
            self.assertEqual(self.run_clip(size), (False, True), size)
            self.assertEqual(self.run_clip(size, no_reframe=True), (False, True), size)

    def test_fit_zoom(self):
        self.assertAlmostEqual(sp.fit_zoom(1920, 1080, 1080, 1920), 0.3164, places=4)
        self.assertAlmostEqual(sp.fit_zoom(1080, 1350, 1080, 1920), 0.7031, places=4)
        self.assertAlmostEqual(sp.fit_zoom(1080, 1920, 1080, 1920), 1.0)
        self.assertAlmostEqual(sp.fit_zoom(1080, 2400, 1080, 1920), 0.8)  # taller than 9:16


if __name__ == "__main__":
    unittest.main()
