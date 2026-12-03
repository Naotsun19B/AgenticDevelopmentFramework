"""Tests of the language decisions. They run without any harness.

The cases are read from ``language-vectors.json``, which the tests of
``core/language.ts`` run as well, so that both implementations give the same answers.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from typing import Any, Final

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

# The cases both implementations are held to.
VECTORS_PATH: Final = Path(__file__).resolve().parent / "language-vectors.json"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import response_language  # noqa: E402


def _load_cases(group_name: str) -> list[dict[str, Any]]:
    """Return the cases of one group of the shared file."""
    return json.loads(VECTORS_PATH.read_text(encoding="utf-8"))[group_name]


class PersonLanguageTests(unittest.TestCase):
    """Which language a message the person typed is written in."""

    def test_shared_cases(self) -> None:
        """Every shared case gets the language the file names, or none."""
        cases = _load_cases("personLanguage")
        self.assertGreater(len(cases), 20)
        for case in cases:
            with self.subTest(case["name"]):
                self.assertEqual(response_language.detect_person_language(case["text"]), case["language"])

    def test_prose_is_what_remains_after_removal(self) -> None:
        """What a harness added, code and a leading command are removed, and the rest is kept."""
        text = "/workflow:implement <system-reminder>note</system-reminder> `code` 次のタスク"
        self.assertEqual(response_language.person_prose_of(text), "次のタスク")


class EnglishReplyTests(unittest.TestCase):
    """Whether an agent's reply reads as English prose."""

    def test_shared_cases(self) -> None:
        """Every shared case is judged the way the file says."""
        cases = _load_cases("englishReply")
        self.assertGreater(len(cases), 8)
        for case in cases:
            with self.subTest(case["name"]):
                self.assertEqual(response_language.is_english_reply(case["text"]), case["isEnglish"])

    def test_three_words_are_enough(self) -> None:
        """The smallest reply that counts as English prose has three words."""
        self.assertFalse(response_language.is_english_reply("All done"))
        self.assertTrue(response_language.is_english_reply("All done now"))

    def test_japanese_anywhere_in_the_prose_keeps_the_reply(self) -> None:
        """One Japanese character outside code is enough to leave a reply alone."""
        self.assertFalse(response_language.is_english_reply("The build passed. 以上です。"))


class JapaneseCharacterTests(unittest.TestCase):
    """What counts as a Japanese character."""

    def test_scripts_that_count(self) -> None:
        """Hiragana, katakana and ideographs count; Latin letters, digits and full-width symbols do not."""
        for text in ("あ", "ア", "漢", "㐂"):
            with self.subTest(text):
                self.assertTrue(response_language.has_japanese(text))

        for text in ("abc", "123", "！？", "䷀", ""):
            with self.subTest(text):
                self.assertFalse(response_language.has_japanese(text))


if __name__ == "__main__":
    unittest.main()
