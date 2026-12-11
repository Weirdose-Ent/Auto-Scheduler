import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from faces import choose_layout  # noqa: E402


class ChooseLayout(unittest.TestCase):
    def test_no_data_follows(self):
        self.assertEqual(choose_layout(None), "follow")
        self.assertEqual(choose_layout([]), "follow")

    def test_one_person_follows(self):
        self.assertEqual(choose_layout([1, 1, 2, 1, 0]), "follow")

    def test_two_people_most_of_the_time_goes_wide(self):
        self.assertEqual(choose_layout([2, 2, 1, 2, 3]), "wide")

    def test_no_faces_follows(self):
        self.assertEqual(choose_layout([0, 0, 0]), "follow")


if __name__ == "__main__":
    unittest.main()
