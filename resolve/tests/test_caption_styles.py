import glob
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from captions import build_phrases, phrase_text  # noqa: E402
import caption_styles  # noqa: E402

try:
    import caption_render  # noqa: E402
except ImportError:  # Pillow missing
    caption_render = None

STYLE_FILES = [os.path.join(caption_styles.STYLES, "default.json")] + caption_styles.preset_files()


class PhraseTests(unittest.TestCase):
    def test_groups_words_and_keeps_word_timing(self):
        blocks = [("this is the part nobody tells you", 0, 70)]
        phrases = build_phrases(blocks, words_per_caption=3)
        self.assertEqual([[w.text for w in p] for p in phrases], [["this", "is", "the"], ["part", "nobody", "tells"], ["you"]])
        # Inside a phrase each word runs into the next, and phrases cover the block.
        for p in phrases:
            for a, b in zip(p, p[1:]):
                self.assertEqual(a.end, b.start)
        self.assertEqual(phrases[0][0].start, 0)
        self.assertEqual(phrases[-1][-1].end, 70)

    def test_breaks_at_sentence_end_pause_and_length(self):
        blocks = [("Yeah. Well okay", 0, 30), ("later on", 50, 70)]
        phrases = build_phrases(blocks, words_per_caption=5, remove_punctuation=True)
        self.assertEqual([phrase_text(p).text for p in phrases], ["Yeah", "Well okay", "later on"])
        phrases = build_phrases([("extraordinarily long words here", 0, 40)], words_per_caption=5, max_chars=16)
        self.assertTrue(all(len(phrase_text(p).text) <= 16 or len(p) == 1 for p in phrases))

    def test_min_frames_never_overlaps_next(self):
        phrases = build_phrases([("a", 0, 1), ("b", 1, 2)], words_per_caption=1, min_frames=10)
        self.assertLessEqual(phrases[0][-1].end, phrases[1][0].start)


class StyleFileTests(unittest.TestCase):
    def test_every_style_is_valid(self):
        self.assertGreaterEqual(len(STYLE_FILES), 8)
        fonts = os.path.join(os.path.dirname(HERE), "fonts")
        for path in STYLE_FILES:
            s = json.load(open(path, encoding="utf-8"))
            self.assertEqual(s["mode"], "overlay", path)
            self.assertTrue(s.get("name") and s.get("description"), path)
            for spec in [s] + s.get("lines", []):
                if "font" not in spec:
                    continue
                # A font that ships with the app, or a computer's own font with a free stand-in that ships.
                import font_index

                found = font_index.find(spec["font"], spec.get("weight"))
                shipped = os.path.isfile(os.path.join(fonts, spec["font"])) or bool(found and found["bundled"])
                stand_in = spec.get("stand_in") or s.get("stand_in")
                self.assertTrue(shipped or (stand_in and os.path.isfile(os.path.join(fonts, stand_in))), path)

    def test_textplus_fallback(self):
        s = caption_styles.load(STYLE_FILES[0])
        fb = caption_styles.textplus_fallback(s)
        self.assertEqual(fb["mode"], "textplus")
        self.assertEqual(len(fb["color"]), 3)
        self.assertAlmostEqual(fb["center"][1], 1 - s["anchor"][1])


@unittest.skipIf(caption_render is None, "Pillow not installed")
class RenderTests(unittest.TestCase):
    def test_every_style_draws_inside_the_safe_area(self):
        words = "honestly this is the part nobody tells".split()
        l, t, r, b = caption_render.SAFE
        for path in STYLE_FILES:
            s = caption_styles.load(path)
            n = int(s.get("words_per_caption", 3))
            img = caption_render.render_frame(s, words[:n], 0 if caption_render.highlights(s) else None)
            self.assertEqual(img.size, (1080, 1920))
            box = img.getchannel("A").point(lambda v: 255 if v > 128 else 0).getbbox()
            self.assertIsNotNone(box, path)
            # Text (not the left-block's fading panel) stays clear of the apps' buttons.
            if s.get("layout") != "left_block":
                self.assertGreaterEqual(box[1], t - 40, path)
                self.assertLessEqual(box[3], b + 40, path)

    def test_missing_font_uses_stand_in(self):
        s = caption_styles.load(os.path.join(caption_styles.STYLES, "presets", "mv-boli-shout.json"))
        s = dict(s, font="No Such Font Anywhere")
        f = caption_render.font_for(s, 100)
        self.assertEqual(f.getname()[0], "Permanent Marker")

    def test_words_per_row(self):
        s = caption_styles.load(os.path.join(caption_styles.STYLES, "presets", "poppins-subtitle.json"))
        img = caption_render.render_frame(s, "one two three four five six".split(), 0)
        self.assertIsNotNone(img.getbbox())

    def test_family_and_weight_from_bundled_fonts(self):
        f = caption_render.font("Poppins", 50, "Black")
        self.assertEqual(f.getname(), ("Poppins", "Black"))

    def test_letter_bounce_is_the_same_every_frame(self):
        s = caption_styles.load(os.path.join(caption_styles.STYLES, "presets", "classic-highlight.json"))
        s = dict(s, bounce={"angle": 7, "lift": 0.07})
        a = caption_render.render_frame(s, ["nobody", "tells"], 0)
        b = caption_render.render_frame(s, ["nobody", "tells"], 0)
        self.assertEqual(a.tobytes(), b.tobytes())
        self.assertIsNotNone(a.getbbox())

    def test_one_image_per_word_for_highlight_styles(self):
        phrases = build_phrases([("one two three four", 0, 40)], words_per_caption=2)
        hl = caption_styles.load(os.path.join(caption_styles.STYLES, "presets", "classic-highlight.json"))
        plain = caption_styles.load(os.path.join(caption_styles.STYLES, "presets", "editorial.json"))
        self.assertEqual(len(caption_render.steps(hl, phrases)), 4)
        self.assertEqual(len(caption_render.steps(plain, phrases)), 2)
        with tempfile.TemporaryDirectory() as d:
            out = caption_render.write_images(hl, phrases, d)
            self.assertEqual(len(out), 4)
            names = [os.path.basename(p) for p, _, _ in out]
            # No digits in the names, or Resolve would import them as one image sequence.
            self.assertFalse(any(ch.isdigit() for n in names for ch in n.replace(".png", "")))
            self.assertEqual(len(glob.glob(os.path.join(d, "*.png"))), 4)


if __name__ == "__main__":
    unittest.main()
