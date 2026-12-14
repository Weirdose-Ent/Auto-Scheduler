import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from captions import build_captions, build_phrases, to_srt  # noqa: E402
from censor import censor_text, censor_word, load_words, parse_words  # noqa: E402

WORDS = load_words()


class CensorWord(unittest.TestCase):
    def test_examples_from_the_ask(self):
        self.assertEqual(censor_word("fucked", WORDS), "f*cked")
        self.assertEqual(censor_word("dick", WORDS), "d*ck")

    def test_case_and_punctuation_stay(self):
        self.assertEqual(censor_word("FUCK!", WORDS), "F*CK!")
        self.assertEqual(censor_word("Shit,", WORDS), "Sh*t,")
        self.assertEqual(censor_word('"bitch"', WORDS), '"b*tch"')

    def test_the_swear_part_of_a_longer_word(self):
        self.assertEqual(censor_word("motherfucker", WORDS), "motherf*cker")
        self.assertEqual(censor_word("bullshit", WORDS), "bullsh*t")
        self.assertEqual(censor_word("fucking", WORDS), "f*cking")
        self.assertEqual(censor_word("dicks", WORDS), "d*cks")

    def test_clean_words_are_left_alone(self):
        for w in ["Dickens", "class", "cocktail", "assume", "passed", "Scunthorpe", "prickly", "hello"]:
            self.assertEqual(censor_word(w, WORDS), w)

    def test_never_changes_the_length(self):
        for w in ["fuck", "shitty", "cunts", "wanker", "twat"]:
            self.assertEqual(len(censor_word(w, WORDS)), len(w))
            self.assertIn("*", censor_word(w, WORDS))

    def test_word_list_rules(self):
        words = parse_words("# note\n\nFrick*\n*heck*\ngosh\n")
        self.assertEqual(words, ["frick*", "*heck*", "gosh"])
        self.assertEqual(censor_text("frickin oh heckity gosh goshes golly", words), "fr*ckin oh h*ckity g*sh g*shes golly")

    def test_no_vowel_stars_the_second_letter(self):
        self.assertEqual(censor_word("fck", ["fck"]), "f*k")

    def test_off_means_untouched(self):
        self.assertEqual(censor_text("fuck it", None), "fuck it")
        self.assertEqual(censor_text("fuck it", []), "fuck it")


class TimingStays(unittest.TestCase):
    BLOCKS = [("what the fuck is that dick doing", 100, 180), ("shit.", 200, 230)]

    def test_captions_keep_the_same_frames(self):
        plain = build_captions(self.BLOCKS, words_per_caption=1, remove_punctuation=True)
        hidden = build_captions(self.BLOCKS, words_per_caption=1, remove_punctuation=True, censor=WORDS)
        self.assertEqual([(c.start, c.end) for c in plain], [(c.start, c.end) for c in hidden])
        self.assertEqual([c.text for c in hidden], ["what", "the", "f*ck", "is", "that", "d*ck", "doing", "sh*t"])

    def test_star_survives_remove_punctuation_and_upper_case(self):
        caps = build_captions(self.BLOCKS, words_per_caption=3, case="upper", remove_punctuation=True, censor=WORDS)
        self.assertIn("F*CK", " ".join(c.text for c in caps))

    def test_phrases_keep_word_timing(self):
        plain = build_phrases(self.BLOCKS, words_per_caption=3)
        hidden = build_phrases(self.BLOCKS, words_per_caption=3, censor=WORDS)
        flat = lambda ps: [(w.start, w.end) for p in ps for w in p]  # noqa: E731
        self.assertEqual(flat(plain), flat(hidden))
        self.assertEqual(hidden[-1][0].text, "sh*t.")

    def test_srt_is_hidden_too(self):
        srt = to_srt(build_captions(self.BLOCKS, censor=WORDS), 25)
        self.assertIn("f*ck", srt)
        self.assertNotIn("fuck", srt)


if __name__ == "__main__":
    unittest.main()
