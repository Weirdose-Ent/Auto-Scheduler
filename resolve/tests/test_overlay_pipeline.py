"""The overlay caption path against a stand-in for Resolve's API (no Resolve needed)."""
import os
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

try:
    import PIL  # noqa: F401
    import shorts_pipeline as sp
except ImportError:  # Pillow missing
    sp = None


class FakeItem:
    def __init__(self, info):
        self.info, self.props = info, {}

    def SetClipProperty(self, k, v):
        self.props[k] = v
        return True


class FakePool:
    def __init__(self):
        self.imported, self.appended = [], []

    def GetRootFolder(self):
        return "root"

    def AddSubFolder(self, root, name):
        return "bin"

    def SetCurrentFolder(self, f):
        return True

    def ImportMedia(self, items):
        self.imported.append(items)
        return [FakeItem(items[0])]

    def AppendToTimeline(self, infos):
        self.appended.append(infos)
        return infos


class FakeTimeline:
    def GetName(self):
        return "clip 9x16"

    def AddTrack(self, kind):
        return True

    def GetTrackCount(self, kind):
        return 2

    def GetSetting(self, key):
        return "25"


@unittest.skipIf(sp is None, "Pillow not installed")
class OverlayPipeline(unittest.TestCase):
    def test_captions_go_in_as_one_sequence_at_the_timeline_rate(self):
        out = tempfile.mkdtemp()
        pl = sp.Pipeline.__new__(sp.Pipeline)
        pl.args = types.SimpleNamespace(out=out, width=1080, height=1920)
        pl.style = sp.load_style(os.path.join(sp.HERE, "styles", "presets", "classic-highlight.json"))
        pl.media_pool = FakePool()
        pl.project = types.SimpleNamespace(SetCurrentTimeline=lambda t: True)
        caps = pl.place_overlay(FakeTimeline(), [("so this is the part", 100, 150), ("anyway", 300, 340)])
        self.assertEqual([c.text for c in caps], ["so this is", "the part", "anyway"])

        (imp,) = pl.media_pool.imported
        self.assertTrue(imp[0]["FilePath"].endswith("cap_%06d.png"))
        n = imp[0]["EndIndex"] + 1
        self.assertEqual(n, 340 - 100)  # first caption start to last caption end, one file per frame
        seq_dir = os.path.dirname(imp[0]["FilePath"])
        self.assertEqual(len([f for f in os.listdir(seq_dir) if f.startswith("cap_")]), n)

        (append,) = pl.media_pool.appended
        self.assertEqual(len(append), 1)
        self.assertEqual((append[0]["startFrame"], append[0]["endFrame"], append[0]["recordFrame"]), (0, n, 100))
        self.assertEqual(append[0]["mediaPoolItem"].props["FPS"], "25")

        # The pause between 150 and 300 is the transparent blank, captions are not.
        blank = os.path.join(os.path.dirname(seq_dir), "blank.png")
        same = os.path.samefile(os.path.join(seq_dir, f"cap_{200 - 100:06d}.png"), blank)
        self.assertTrue(same)
        self.assertFalse(os.path.samefile(os.path.join(seq_dir, "cap_000000.png"), blank))


if __name__ == "__main__":
    unittest.main()
