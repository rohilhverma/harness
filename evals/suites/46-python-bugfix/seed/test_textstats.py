import unittest

from textstats import average_word_length, word_count


class WordCountTest(unittest.TestCase):
    def test_single_spaces(self):
        self.assertEqual(word_count("one two three"), 3)

    def test_repeated_spaces(self):
        self.assertEqual(word_count("one  two"), 2)

    def test_newlines(self):
        self.assertEqual(word_count("line one\nline two"), 4)

    def test_empty(self):
        self.assertEqual(word_count(""), 0)


class AverageWordLengthTest(unittest.TestCase):
    def test_ignores_extra_spaces(self):
        self.assertEqual(average_word_length("ab  abcd"), 3.0)

    def test_empty(self):
        self.assertEqual(average_word_length(""), 0.0)


if __name__ == "__main__":
    unittest.main()
