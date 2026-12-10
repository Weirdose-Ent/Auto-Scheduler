import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from captions import build_captions, frames_to_timecode, split_block, to_srt  # noqa: E402


class SplitBlock(unittest.TestCase):
    def test_covers_whole_block_without_gaps(self):
        words = split_block("i was going from city", 100, 150)
        self.assertEqual([w.text for w in words], ["i", "was", "going", "from", "city"])
        self.assertEqual(words[0].start, 100)
        self.assertEqual(words[-1].end, 150)
        for a, b in zip(words, words[1:]):
            self.assertEqual(a.end, b.start)

    def test_longer_words_get_more_frames(self):
        words = split_block("a outnumbered", 0, 40)
        self.assertGreater(words[1].duration, words[0].duration)

    def test_too_few_frames_merges_words(self):
        words = split_block("one two three four", 0, 2)
        self.assertEqual(sum(len(w.text.split()) for w in words), 4)
        self.assertTrue(all(w.duration >= 1 for w in words))


class BuildCaptions(unittest.TestCase):
    def test_groups_words_and_applies_case(self):
        caps = build_captions([("Hello, World. This is", 0, 40)], words_per_caption=2, case="upper",
                              remove_punctuation=True)
        self.assertEqual([c.text for c in caps], ["HELLO WORLD", "THIS IS"])

    def test_does_not_join_across_a_pause(self):
        caps = build_captions([("one", 0, 10), ("two", 30, 40)], words_per_caption=2)
        self.assertEqual([c.text for c in caps], ["one", "two"])

    def test_no_overlaps_after_min_frames(self):
        caps = build_captions([("a b c d", 0, 4)], words_per_caption=1, min_frames=3)
        for a, b in zip(caps, caps[1:]):
            self.assertLessEqual(a.end, b.start)

    def test_splits_at_sentence_end(self):
        caps = build_captions([("Done. Well said", 0, 30)], words_per_caption=2, remove_punctuation=True)
        self.assertEqual([c.text for c in caps], ["Done", "Well", "said"])

    def test_keeps_apostrophes(self):
        caps = build_captions([("don't stop!", 0, 20)], remove_punctuation=True)
        self.assertEqual([c.text for c in caps], ["don't", "stop"])


class Formats(unittest.TestCase):
    def test_srt(self):
        caps = build_captions([("hi there", 90000, 90025)], words_per_caption=2)
        srt = to_srt(caps, 25, offset=90000)
        self.assertIn("00:00:00,000 --> 00:00:01,000", srt)
        self.assertIn("hi there", srt)

    def test_timecode(self):
        self.assertEqual(frames_to_timecode(90000, 25), "01:00:00:00")
        self.assertEqual(frames_to_timecode(90000 + 125, 25), "01:00:05:00")
        self.assertEqual(frames_to_timecode(108000 + 31, 29.97), "01:00:01:01")


if __name__ == "__main__":
    unittest.main()
