"""Expand the neutral placeholders of skill and role texts for one harness.

Neutral sources never name a harness-specific tool, variable or invocation
syntax. They write ``{{adf:<kind> <argument>}}`` instead, and the deploy tool
replaces it with the form the target harness uses. Only differences of
notation are handled here; a difference of capability must be written out in
the text itself.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from python_commands import DEFAULT_PYTHON_COMMAND

# Placeholder kind: the arguments the user passed when starting the skill.
KIND_ARGUMENTS: Final = "arguments"

# Placeholder kind: a reference to another skill ("pack:skill", or "skill" for a standalone one).
KIND_SKILL: Final = "skill"

# Placeholder kind: a reference to a subagent role ("pack:role").
KIND_ROLE: Final = "role"

# Placeholder kind: the name of the harness the text is generated for.
KIND_HARNESS: Final = "harness"

# Placeholder kind: the command line that runs a script of a pack ("pack:path/of/script").
KIND_RUN: Final = "run"

# Placeholder kind: the means by which the agent asks the user to choose between options.
KIND_ASK: Final = "ask"

# Placeholder kind: the path of a shared reference document of a pack ("pack:path/of/document").
KIND_REFERENCE: Final = "reference"

# Every placeholder kind the deploy tool understands.
KNOWN_KINDS: Final = (
    KIND_ARGUMENTS,
    KIND_SKILL,
    KIND_ROLE,
    KIND_HARNESS,
    KIND_RUN,
    KIND_ASK,
    KIND_REFERENCE,
)

# Start of the command line that runs a pack script through the launcher, when the user data
# area is at its default place. The home variable is expanded by every shell the harnesses use.
DEFAULT_LAUNCHER_COMMAND: Final = 'python "$HOME/.adf/bin/adf_launch.py"'

# Directory the generated plugins of every harness are installed below, when the user data
# area is at its default place. A text names a reference document by its path below it.
DEFAULT_DISTRIBUTION_ROOT: Final = "$HOME/.adf/dist"

# Path of a reference document below the distribution root. Receives the harness, the pack
# and the path of the document in the pack's folder of references.
REFERENCE_PATH_FORMAT: Final = "{harness}/marketplace/plugins/{pack}/references/{path}"

# "{{adf:kind}}" or "{{adf:kind argument}}".
_PLACEHOLDER_PATTERN: Final = re.compile(r"\{\{adf:([a-z-]+)(?: +([^{}]+?))?\}\}")


class PlaceholderError(ValueError):
    """Raised when a placeholder cannot be expanded."""


@dataclass(frozen=True)
class Placeholder:
    """One placeholder found in a text."""

    # Kind of the placeholder, such as "skill".
    kind: str

    # Text after the kind, or an empty string when there is none.
    argument: str


@dataclass(frozen=True)
class Dialect:
    """How one harness writes the things a neutral text refers to."""

    # Harness name, which is also the directory name under "harnesses".
    harness: str

    # Text that stands for the arguments passed to the skill.
    arguments_text: str

    # Format of a reference to a pack skill. Receives "pack" and "skill".
    pack_skill_format: str

    # Format of a reference to a standalone skill. Receives "skill".
    standalone_skill_format: str

    # Format of the name a role is launched by. Receives "pack" and "role".
    role_format: str

    # What the text calls the means of asking the user to choose between options.
    ask_text: str

    # Section appended to a text that asks the user, when asking works differently from what the
    # neutral text assumes (a tool that presents options and waits). Empty when it does not.
    ask_note: str = ""

    # Start of the command line that runs a pack script: the interpreter and the launcher.
    launcher_command: str = DEFAULT_LAUNCHER_COMMAND

    # Command that starts Python on the machine the artifacts are generated for.
    python_command: str = DEFAULT_PYTHON_COMMAND

    # Directory the generated plugins of every harness are installed below.
    distribution_root: str = DEFAULT_DISTRIBUTION_ROOT

    # Whether skill names are written in snake_case, as a harness whose skill
    # names allow only lowercase letters, digits and underscores requires.
    snake_case_skill_names: bool = False


# Claude Code: skills are namespaced by plugin and receive their arguments through a variable.
CLAUDE_DIALECT: Final = Dialect(
    harness="claude",
    arguments_text="$ARGUMENTS",
    pack_skill_format="/{pack}:{skill}",
    standalone_skill_format="/{skill}",
    role_format="{pack}:{role}",
    ask_text="AskUserQuestion",
)

# Codex: a plugin's skill is listed and started as "<plugin>:<skill>". Custom agents live in one
# flat directory outside the plugin, so a role carries the pack name as a prefix.
CODEX_DIALECT: Final = Dialect(
    harness="codex",
    arguments_text="スキル起動時に渡された引数",
    pack_skill_format="${pack}:{skill}",
    standalone_skill_format="${skill}",
    role_format="{pack}-{role}",
    ask_text="ユーザーへの質問",
    ask_note=(
        "## ユーザーへの質問について\n\n"
        "この文書の「ユーザーへの質問」は、選択肢と推奨案（先頭に置いて「(推奨)」を付ける）を応答の本文に示し、"
        "ユーザーの回答を待つことを指す。質問用のツール `request_user_input` は計画モードでしか動かないので、"
        "通常のモードでは呼ばない。回答が得られるまで、質問の先の手順には進まない。\n"
    ),
)

ANTIGRAVITY_DIALECT: Final = Dialect(
    harness="antigravity",
    arguments_text="スキル起動時に渡された引数",
    pack_skill_format="/{pack}-{skill}",
    standalone_skill_format="/{skill}",
    role_format="{pack}-{role}",
    ask_text="ask_question",
    ask_note=(
        "## ユーザーへの質問について\n\n"
        "`ask_question` が使える場合は選択肢を提示する。使えない場合は応答本文に選択肢を示し、"
        "ユーザーの回答を待つ。\n"
    ),)

# Muse: a custom skill is a folder under "~/workspace/custom-skills" whose name is
# snake_case, so a pack skill is generated as "adf_<pack>_<skill>". There is no
# registry of named subagents, so a role is named by the file that holds its
# instructions; the parent agent reads it and hands the text to a subagent it
# spawns. Asking the user goes through the options widget of the chat.
MUSE_DIALECT: Final = Dialect(
    harness="muse",
    arguments_text="スキル起動時に渡された引数",
    pack_skill_format="adf_{pack}_{skill}",
    standalone_skill_format="adf_{skill}",
    role_format="{distribution_root}/muse/marketplace/plugins/{pack}/agents/{role}.md",
    ask_text="選択肢UI（muse.create_options）",
    ask_note=(
        "## ユーザーへの質問について\n\n"
        "この文書の「選択肢UI（muse.create_options）」は、`muse.create_options` で選択肢を作り、"
        "返ってきた embed_token を質問文と一緒に返信へ入れて、ユーザーの回答を待つことを指す。"
        "選択肢はユーザーがそのまま送れる短い返信文にする。回答が得られるまで、質問の先の手順には進まない。\n"
    ),
    snake_case_skill_names=True,
)

# Dialects by harness name.
DIALECTS: Final = {
    CLAUDE_DIALECT.harness: CLAUDE_DIALECT,
    CODEX_DIALECT.harness: CODEX_DIALECT,
    ANTIGRAVITY_DIALECT.harness: ANTIGRAVITY_DIALECT,
    MUSE_DIALECT.harness: MUSE_DIALECT,
}


def find_placeholders(text: str) -> list[Placeholder]:
    """Return every placeholder in a text, in order of appearance."""
    return [
        Placeholder(kind=placeholder_match.group(1), argument=(placeholder_match.group(2) or "").strip())
        for placeholder_match in _PLACEHOLDER_PATTERN.finditer(text)
    ]


def split_reference(argument: str) -> tuple[str, str]:
    """Split "pack:name" into its parts. A bare "name" yields an empty pack."""
    pack_name, separator, member_name = argument.partition(":")
    if not separator:
        return ("", pack_name)

    return (pack_name, member_name)


def expand_placeholders(text: str, dialect: Dialect) -> str:
    """Replace every placeholder in a text with the form the harness uses."""

    def replace(placeholder_match: re.Match[str]) -> str:
        """Expand the placeholder one match stands for."""
        placeholder = Placeholder(
            kind=placeholder_match.group(1),
            argument=(placeholder_match.group(2) or "").strip(),
        )
        return _expand(placeholder, dialect)

    return _PLACEHOLDER_PATTERN.sub(replace, text)


def expand_document(text: str, dialect: Dialect) -> str:
    """Expand the placeholders of a whole skill or role text, adding the notes the harness needs.

    A difference of notation is covered by the replacement alone. Where the harness lacks what the
    neutral text assumes, the dialect carries a note that says what to do instead, and the note is
    appended once to every text that relies on it.
    """
    expanded_text = expand_placeholders(text, dialect)
    does_ask = any(placeholder.kind == KIND_ASK for placeholder in find_placeholders(text))
    if does_ask and dialect.ask_note:
        return expanded_text.rstrip("\n") + "\n\n" + dialect.ask_note

    return expanded_text


def _expand(placeholder: Placeholder, dialect: Dialect) -> str:
    """Expand one placeholder."""
    if placeholder.kind == KIND_ARGUMENTS:
        return dialect.arguments_text

    if placeholder.kind == KIND_ASK:
        return dialect.ask_text

    if placeholder.kind == KIND_HARNESS:
        return dialect.harness

    pack_name, member_name = split_reference(placeholder.argument)
    if placeholder.kind == KIND_RUN:
        return f"{dialect.launcher_command} {pack_name} {member_name}"

    if placeholder.kind == KIND_REFERENCE:
        reference_path = REFERENCE_PATH_FORMAT.format(harness=dialect.harness, pack=pack_name, path=member_name)
        return f"{dialect.distribution_root}/{reference_path}"

    if placeholder.kind == KIND_SKILL:
        if dialect.snake_case_skill_names:
            pack_name = pack_name.replace("-", "_").replace(".", "_")
            member_name = member_name.replace("-", "_")

        if pack_name:
            return dialect.pack_skill_format.format(pack=pack_name, skill=member_name)

        return dialect.standalone_skill_format.format(skill=member_name)

    if placeholder.kind == KIND_ROLE:
        return dialect.role_format.format(
            pack=pack_name,
            role=member_name,
            distribution_root=dialect.distribution_root,
        )

    raise PlaceholderError(f"unknown placeholder kind: {placeholder.kind}")
