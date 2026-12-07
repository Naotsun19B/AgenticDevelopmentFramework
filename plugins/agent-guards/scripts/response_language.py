"""Language decisions of the guards that keep an agent answering in the person's language.

Three things are decided here, each from a text alone: which language a person's
message is written in, whether a text holds any Japanese, and whether a reply
reads as English prose. Reading a session's record and answering a harness are
left to the modules that import this one.

The harness hook modules decide the first of them in ``core/language.ts``. The two
are held to the same answers by the cases in ``tests/language-vectors.json``,
which both test suites run. Change a pattern here and there together.
"""

from __future__ import annotations

import re
from typing import Final

# The person writes Japanese.
LANGUAGE_JAPANESE: Final = "ja"

# The person writes English.
LANGUAGE_ENGLISH: Final = "en"

# Hiragana, katakana, and the CJK unified ideographs with their extension A.
_JAPANESE_CHARACTER: Final = re.compile("[぀-ヿ㐀-䶿一-鿿]")

# A run of Latin letters long enough to be a word rather than a stray symbol.
_LATIN_WORD: Final = re.compile(r"[A-Za-z]{2,}")

# Markup a harness wraps around what the person typed, or adds next to it. Removed with its
# content: none of it is the person's own prose.
_HARNESS_BLOCK: Final = re.compile(
    r"<(system-reminder|ide_selection|ide_opened_file|command-name|command-message|command-args|"
    r"local-command-stdout|local-command-stderr|pasted_content)\b[^>]*>.*?</\1[^>]*>",
    re.DOTALL,
)

# A line a harness writes into the person's turn by itself.
_HARNESS_LINE: Final = re.compile(r"^\[Request interrupted[^\]]*\]\s*$", re.MULTILINE)

# A fenced block of code.
_FENCED_CODE: Final = re.compile(r"```.*?```", re.DOTALL)

# Code inside a line.
_INLINE_CODE: Final = re.compile(r"`[^`\n]*`")

# A quoted line.
_QUOTE_LINE: Final = re.compile(r"^\s*>.*$", re.MULTILINE)

# A mention of a file.
_FILE_MENTION: Final = re.compile(r'@"[^"]*"|@\S+')

# A command at the very start of a message, with the rest of its line (its arguments). Claude Code and
# Antigravity start a command with a slash; Codex starts a skill with a dollar sign ("$workflow:status").
_LEADING_COMMAND_LINE: Final = re.compile(r"^\s*[/$][\w:-]+([^\n]*)")

# An argument word that is a path, a quoted value or an identifier rather than prose: it holds a
# digit or a symbol, or a capital inside the word. Command buttons pass paths and feature names such
# as "B-092-FreeRoam", whose Latin letters say nothing about the language the person writes in.
_IDENTIFIER_LIKE: Final = re.compile(r"[\d_\-/\\:.@\"']|[a-z][A-Z]")

# The target of a link, with the bracket that closes the link's text.
_LINK_TARGET: Final = re.compile(r"\]\([^)]*\)")

# An address on the web.
_WEB_ADDRESS: Final = re.compile(r"https?://\S+")

# Anything that holds a path separator.
_PATH_LIKE: Final = re.compile(r"\S*[/\\]\S*")

# A reply without Japanese is English prose only when it holds at least this many words. A bare
# path or a one-word answer stays below it.
_MINIMUM_LATIN_WORDS: Final = 3


def person_prose_of(text: str) -> str:
    """Return a person's message without the parts that do not show which language they write in.

    Removed are what a harness added, pasted blocks, code, quotes, file mentions
    and a leading command.
    """
    prose = text
    for pattern in (_HARNESS_BLOCK, _HARNESS_LINE, _FENCED_CODE, _INLINE_CODE, _QUOTE_LINE, _FILE_MENTION):
        prose = pattern.sub(" ", prose)

    return _LEADING_COMMAND_LINE.sub(lambda command_match: " " + _words_of_arguments(command_match.group(1)), prose).strip()


def _words_of_arguments(command_arguments: str) -> str:
    """Return the arguments of a leading command without the words that are paths or identifiers."""
    return " ".join(word for word in command_arguments.split() if not _IDENTIFIER_LIKE.search(word))


def detect_person_language(text: str) -> str | None:
    """Return the language of a message a person wrote, or None when nothing is left to judge by."""
    prose = person_prose_of(text)
    if _JAPANESE_CHARACTER.search(prose):
        return LANGUAGE_JAPANESE

    return (LANGUAGE_ENGLISH if _LATIN_WORD.search(prose) else None)


def has_japanese(text: str) -> bool:
    """Return whether a text holds at least one Japanese character."""
    return _JAPANESE_CHARACTER.search(text) is not None


def reply_prose_of(text: str) -> str:
    """Return an agent's reply without code, link targets, web addresses and paths.

    A reply in Japanese rightly carries a lot of them, so they say nothing about its language.
    """
    prose = text
    for pattern, replacement in (
        (_FENCED_CODE, " "),
        (_INLINE_CODE, " "),
        (_LINK_TARGET, "]"),
        (_WEB_ADDRESS, " "),
        (_PATH_LIKE, " "),
    ):
        prose = pattern.sub(replacement, prose)

    return prose


def is_english_reply(text: str) -> bool:
    """Return whether a reply's prose has no Japanese and enough Latin words to be English prose."""
    prose = reply_prose_of(text)
    if has_japanese(prose):
        return False

    return len(_LATIN_WORD.findall(prose)) >= _MINIMUM_LATIN_WORDS
