#!/usr/bin/env python3
"""Deterministic code-style checks for the code-style pack.

This script handles the subset of the profile canon that can be decided by
pattern matching, so the reviewer agent spends its tokens only on rules that
need judgement. Every finding cites the profile and section it came from.

C++ and Unreal build rules are read with a lexical mask. Python is read with
`ast` and `tokenize`, and only for a project that selected the Python profile;
a Python file that does not parse is reported as unmeasured, not as clean.

Standard library only. Run from the project root.

Reach, and why a finding count alone is not a result
------------------------------------------------------------------------------
`findingCount: 0` is ambiguous on its own. It is the same number this script
prints when it checked 1400 files and found nothing, when it checked one file
because the other twenty paths had a stray carriage return on the end, when it
checked nothing at all because the requested files were new and untracked, and
when the rule you were probing for is simply not one of the rules implemented
here. Four different situations, one indistinguishable output - all four were
hit in a single round of work.

So every run prints a reach block: how many paths were *asked* for, how many
files were actually *scoped*, why the difference, and which rules ran. A run
that was asked for paths and scoped nothing exits 2 ("this run measured
nothing"), not 0 ("nothing is wrong"). The rule inventory is printed
unconditionally, so "0 findings from 14 rules" can never be read as "0 findings
from the rule I had in mind".

Usage:
    python check_style.py                     # uncommitted changes + untracked files
    python check_style.py --staged            # staged changes
    python check_style.py --diff origin/main  # changes against a ref
    python check_style.py --all Source/       # every line of every file under a path
    python check_style.py --json              # machine-readable output
    python check_style.py --no-untracked      # skip untracked files in the default mode

Exit codes:
    0  no findings
    1  findings reported
    2  invocation or environment error, or the run measured nothing it was
       asked to measure (paths were given, no file was scoped)
"""

from __future__ import annotations

import argparse
import ast
import bisect
import io
import json
import keyword
import os
import re
import subprocess
import sys
import tokenize
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

try:
    import tomllib
except ImportError:  # Python 3.10 and older; requires-python is then read with a regular expression.
    tomllib = None

# --------------------------------------------------------------------------
# Profile registry
# --------------------------------------------------------------------------

# Checks are keyed to the name of the profile that owns the rule: the part of
# the profile id after the owner. A check runs only when the project selected
# a profile of that name, whoever owns it, so a plain C++ project never gets
# Unreal-specific findings. The sections a check cites are the sections of the
# profile these checks were written for; a profile that takes one of these
# names takes over its rules and their numbering. Those profiles ship with the
# pack under `profiles/adf/<name>` beside this script, except the Verse one.
PROFILE_COMMON = "common"
PROFILE_CPP = "cpp"
PROFILE_UNREAL = "unreal-cpp"
PROFILE_PYTHON: Final = "python"
PROFILE_UNREAL_BUILD: Final = "unreal-build-rules"
PROFILE_VERSE: Final = "verse"

# A profile id as the manifest lists it, in the selection or in the resolved layers.
_MANIFEST_PROFILE_ID_RE: Final = re.compile(
    r"^\s*-\s*(?:id:\s*)?([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)\s*$", flags=re.MULTILINE
)

# Where /code-style:init writes the manifest, relative to the project root.
MANIFEST_RELATIVE_PATH: Final = Path(".agents") / "code-style" / "cache-manifest.md"

# Where earlier versions wrote it (legacy), read when a directory has no manifest at the new place.
LEGACY_MANIFEST_RELATIVE_PATH: Final = Path(".claude") / "code-style" / "cache-manifest.md"

CPP_SUFFIXES = {".h", ".hh", ".hpp", ".hxx", ".cpp", ".cc", ".cxx", ".inl", ".ixx"}
CSHARP_BUILD_SUFFIXES = {".cs"}
PYTHON_SUFFIXES: Final = frozenset({".py", ".pyi"})
VERSE_SUFFIXES: Final = frozenset({".verse"})

# Directories a directory walk never descends into for Python files: installed
# packages and caches are not the project's code, and a virtual environment
# alone holds thousands of files.
PYTHON_EXCLUDED_DIRECTORIES: Final = frozenset({
    ".git",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".tox",
    ".venv",
    "__pycache__",
    "node_modules",
    "site-packages",
    "venv",
})

TAB_WIDTH = 4
MAX_LINE_WIDTH = 120


@dataclass
class Finding:
    """One rule violation at one location."""

    path: str
    line: int
    column: int
    rule_id: str
    profile: str
    section: str
    severity: str  # "error" = deterministic, "warn" = heuristic, confirm before acting
    message: str
    excerpt: str

    def to_dict(self) -> dict:
        return {
            "path": self.path,
            "line": self.line,
            "column": self.column,
            "ruleId": self.rule_id,
            "profile": self.profile,
            "section": self.section,
            "severity": self.severity,
            "message": self.message,
            "excerpt": self.excerpt,
        }


@dataclass
class FileContext:
    """A source file plus the derived state every check needs."""

    path: Path
    display: str
    lines: list[str]
    # masks[i] is a string the same length as lines[i]; each character is
    # "c" (code), "/" (comment) or "s" (string literal body).
    masks: list[str]
    target_lines: set[int] | None  # None means every line
    findings: list[Finding] = field(default_factory=list)

    # Parsed form of a Python file; None for every other language.
    python: PythonSource | None = None

    # Project facts the build-rule checks read; None when their profile is not active.
    unreal_build: UnrealBuildProject | None = None

    # String interpolations of a Verse file; empty for every other language.
    verse_interpolations: list[VerseInterpolation] = field(default_factory=list)

    def in_scope(self, line_no: int) -> bool:
        """Whether findings on this line are reported in the current run."""
        return self.target_lines is None or line_no in self.target_lines

    def add(
        self,
        line_no: int,
        column: int,
        rule_id: str,
        profile: str,
        section: str,
        severity: str,
        message: str,
    ) -> None:
        if not self.in_scope(line_no):
            return
        self.findings.append(
            Finding(
                path=self.display,
                line=line_no,
                column=column,
                rule_id=rule_id,
                profile=profile,
                section=section,
                severity=severity,
                message=message,
                excerpt=self.lines[line_no - 1].rstrip("\n").rstrip(),
            )
        )


# --------------------------------------------------------------------------
# Lexical masking
# --------------------------------------------------------------------------


def build_masks(lines: list[str], is_csharp: bool = False) -> list[str]:
    """Classify every character as code, comment or string body.

    A single pass is enough because the checks only need to know which of the
    three categories a position belongs to, not to parse the language.
    `is_csharp` swaps C++ raw strings for C# verbatim strings (`@"..."`),
    where a backslash is literal and `""` is the escaped quote.
    """
    masks: list[str] = []
    in_block_comment = False
    in_raw_string = False
    raw_delimiter = ""
    in_verbatim_string = False

    for raw in lines:
        line = raw.rstrip("\n")
        mask: list[str] = []
        i = 0
        length = len(line)
        in_line_comment = False
        in_string: str | None = None  # holds the opening quote character

        while i < length:
            ch = line[i]
            nxt = line[i + 1] if i + 1 < length else ""

            if in_verbatim_string:
                if line.startswith('""', i):
                    mask.extend("ss")
                    i += 2
                    continue
                mask.append("s")
                i += 1
                if ch == '"':
                    in_verbatim_string = False
                continue

            if in_raw_string:
                end = f'){raw_delimiter}"'
                if line.startswith(end, i):
                    mask.extend("s" * len(end))
                    i += len(end)
                    in_raw_string = False
                    raw_delimiter = ""
                    continue
                mask.append("s")
                i += 1
                continue

            if in_block_comment:
                if ch == "*" and nxt == "/":
                    mask.extend("//")
                    i += 2
                    in_block_comment = False
                    continue
                mask.append("/")
                i += 1
                continue

            if in_line_comment:
                mask.append("/")
                i += 1
                continue

            if in_string is not None:
                if ch == "\\" and i + 1 < length:
                    mask.extend("ss")
                    i += 2
                    continue
                mask.append("s")
                i += 1
                if ch == in_string:
                    in_string = None
                continue

            # Not currently inside anything.
            if ch == "/" and nxt == "/":
                mask.extend("//")
                i += 2
                in_line_comment = True
                continue

            if ch == "/" and nxt == "*":
                mask.extend("//")
                i += 2
                in_block_comment = True
                continue

            if is_csharp:
                verbatim_match = re.match(r'@\$?"|\$@"', line[i:])
                if verbatim_match:
                    mask.extend("s" * verbatim_match.end())
                    i += verbatim_match.end()
                    in_verbatim_string = True
                    continue

            raw_match = (None if is_csharp else re.match(r'R"([^(]{0,16})\(', line[i:]))
            if raw_match:
                raw_delimiter = raw_match.group(1)
                consumed = raw_match.end()
                mask.extend("s" * consumed)
                i += consumed
                in_raw_string = True
                continue

            if ch in "\"'":
                mask.append("s")
                i += 1
                in_string = ch
                continue

            mask.append("c")
            i += 1

        masks.append("".join(mask))

    return masks


def code_spans(line: str, mask: str) -> str:
    """Return the line with comment and string positions blanked out."""
    return "".join(c if m == "c" else " " for c, m in zip(line, mask))


def comment_and_string_spans(line: str, mask: str) -> str:
    """Return the line with code positions blanked out."""
    return "".join(c if m in "/s" else " " for c, m in zip(line, mask))


def visual_width(text: str, tab_width: int = TAB_WIDTH) -> int:
    """Width of a line once tabs are expanded to the next tab stop."""
    width = 0
    for ch in text:
        if ch == "\t":
            width += tab_width - (width % tab_width)
        else:
            width += 1
    return width


# --------------------------------------------------------------------------
# Checks
# --------------------------------------------------------------------------

_INDENT_RE = re.compile(r"^[ \t]*")


def check_indentation(ctx: FileContext) -> None:
    """cpp 15: indent with tabs; never with spaces."""
    for idx, raw in enumerate(ctx.lines, start=1):
        line = raw.rstrip("\n")
        if not line.strip():
            continue

        indent = _INDENT_RE.match(line).group(0)
        if not indent:
            continue

        # Indentation is the leading tab run. A single space after it is
        # alignment, not indentation: block-comment continuations align their
        # ` *`, and wrapped string literals align one column past the tabs.
        probe = indent
        if probe.endswith(" ") and probe[:-1].count(" ") == 0:
            probe = probe[:-1]

        if " " in probe:
            if "\t" in probe:
                ctx.add(
                    idx,
                    1,
                    "CPP-INDENT-MIXED",
                    PROFILE_CPP,
                    "15. インデントと名前空間",
                    "error",
                    "行頭インデントにタブとスペースが混在している。タブのみにする。",
                )
            else:
                ctx.add(
                    idx,
                    1,
                    "CPP-INDENT-SPACE",
                    PROFILE_CPP,
                    "15. インデントと名前空間",
                    "error",
                    f"行頭インデントがスペース{len(probe)}個。タブでインデントする。",
                )


_ALIGN_RE = re.compile(r"\S {2,}=[^=]")

# cpp 5 and unreal-cpp 17 both exempt constant declarations from the
# no-alignment rule, so those lines are skipped rather than reported.
_CONSTANT_DECL_RE = re.compile(r"\b(?:constexpr|const|#\s*define|enum)\b")


def check_assignment_alignment(ctx: FileContext) -> None:
    """unreal-cpp 17: do not vertically align assignment operators."""
    for idx, raw in enumerate(ctx.lines, start=1):
        line = raw.rstrip("\n")
        code = code_spans(line, ctx.masks[idx - 1])
        if _CONSTANT_DECL_RE.search(code):
            continue
        match = _ALIGN_RE.search(code)
        if match:
            ctx.add(
                idx,
                match.start() + 1,
                "UE-ASSIGN-ALIGN",
                PROFILE_UNREAL,
                "17. 代入式",
                "warn",
                "`=` の前に空白が2つ以上ある。縦揃えなら変数名の直後に空白1つへ直す。",
            )


_OPERATOR_SPACE_RE = re.compile(r"\boperator\s+(?:[-+*/%^&|~!=<>]{1,3}|\[\]|\(\))")


def check_operator_spacing(ctx: FileContext) -> None:
    """cpp 14: no space between `operator` and the operator token."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        for match in _OPERATOR_SPACE_RE.finditer(code):
            # `operator new` / `operator delete` legitimately carry a space.
            if re.match(r"\boperator\s+(new|delete)\b", match.group(0)):
                continue
            ctx.add(
                idx,
                match.start() + 1,
                "CPP-OPERATOR-SPACE",
                PROFILE_CPP,
                "14. 演算子",
                "error",
                "`operator` と演算子の間に空白がある。`operator==` のように詰める。",
            )


_TEMPLATE_RE = re.compile(r"\btemplate<")


def check_template_spacing(ctx: FileContext) -> None:
    """cpp 13: write `template <class T>`, with a space before `<`."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        match = _TEMPLATE_RE.search(code)
        if match:
            ctx.add(
                idx,
                match.start() + 1,
                "CPP-TEMPLATE-SPACE",
                PROFILE_CPP,
                "13. テンプレート",
                "error",
                "`template` と `<` の間に空白を入れる。",
            )


# unreal-cpp 38: the reflection macros and the DECLARE_ macros stay on one line
# however long they get, so neither the width guideline nor the one argument per
# line expansion of cpp 17 applies to them.
_SINGLE_LINE_MACRO_RE: Final = re.compile(
    r"\b(?:UPROPERTY|UFUNCTION|UCLASS|USTRUCT|UENUM|UINTERFACE|UMETA|UPARAM|DECLARE_\w+)\s*\("
)

# Lines the width guideline skips: a declaration that starts with one of those
# macros, and an enumerator whose display data follows it in UMETA. UPARAM sits
# inside a parameter list, so the function line around it still wraps.
_SINGLE_LINE_DECLARATION_RE: Final = re.compile(
    r"^\s*(?:UPROPERTY|UFUNCTION|UCLASS|USTRUCT|UENUM|UINTERFACE|DECLARE_\w+)\s*\("
)
_UMETA_ENUMERATOR_RE: Final = re.compile(r"^\s*\w+(?:\s*=\s*[^,]+?)?\s+UMETA\s*\(")


def is_single_line_macro_line(code: str) -> bool:
    """Whether a C++ line, comments and strings blanked, is one unreal-cpp 38 keeps whole."""
    return bool(_SINGLE_LINE_DECLARATION_RE.match(code) or _UMETA_ENUMERATOR_RE.match(code))


def check_line_width(ctx: FileContext) -> None:
    """common 3: 120 columns is the wrapping guideline, not a hard limit."""
    is_cpp = ctx.path.suffix in CPP_SUFFIXES
    for idx, raw in enumerate(ctx.lines, start=1):
        line = raw.rstrip("\n").rstrip()
        if is_cpp and is_single_line_macro_line(code_spans(line, ctx.masks[idx - 1])):
            continue
        width = visual_width(line)
        if width > MAX_LINE_WIDTH:
            ctx.add(
                idx,
                MAX_LINE_WIDTH + 1,
                "COMMON-LINE-WIDTH",
                PROFILE_COMMON,
                "3. 可読性",
                "warn",
                f"表示幅{width}桁。{MAX_LINE_WIDTH}桁を超えるため意味単位での改行を検討する。",
            )


# Identifiers that only resolve inside the design documents, which do not ship
# with the code. Derived from the workflow plugin's document scheme.
_DOC_REF_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(?:T|D|G|DEC|ADR)-\d{2,}\b"), "タスクID・決定ID"),
    (re.compile(r"\bAT-[A-Z]{2,}\d*\b"), "テストケースID"),
    (
        re.compile(
            r"\b(?:Architecture|Behavior|TestPlan|Tasks|Checks|Draft|Decisions|DecisionsTbd|Backlog)\.md\b"
        ),
        "設計ドキュメント名",
    ),
    (re.compile(r"\.ai-work[/\\]"), "リポジトリ内部ドキュメントのパス"),
]


def check_doc_references(ctx: FileContext) -> None:
    """common 4.1: comments must not point at documents that do not ship."""
    for idx, raw in enumerate(ctx.lines, start=1):
        prose = comment_and_string_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        if not prose.strip():
            continue
        for pattern, label in _DOC_REF_PATTERNS:
            match = pattern.search(prose)
            if match:
                ctx.add(
                    idx,
                    match.start() + 1,
                    "COMMON-DOC-REF",
                    PROFILE_COMMON,
                    "4.1 参照可能性",
                    "error",
                    f"コメント・文字列が{label}『{match.group(0)}』を参照している。"
                    "参照先の内容そのものを書く。",
                )
                break


_ANON_NS_RE = re.compile(r"^\s*namespace\s*\{")

# Allman style puts the brace on its own line below `namespace`, with nothing
# else on the `namespace` line. A named namespace (`namespace Foo`) never
# matches this because the identifier sits between the keyword and the line
# end, so this pattern alone cannot misfire on named namespaces.
_ANON_NS_DECL_ONLY_RE = re.compile(r"^\s*namespace\s*$")


def _next_code_line(ctx: FileContext, start_idx0: int) -> str | None:
    """Return the code-only text of the next line that has real code.

    Blank lines and comment-only lines are skipped, since Allman-style
    braces can sit several lines below the `namespace` keyword once
    comments are interspersed. `start_idx0` is 0-based into `ctx.lines`.
    Returns None once the file ends without finding a code line.
    """
    for idx0 in range(start_idx0, len(ctx.lines)):
        code = code_spans(ctx.lines[idx0].rstrip("\n"), ctx.masks[idx0])
        if code.strip():
            return code
    return None


def check_anonymous_namespace(ctx: FileContext) -> None:
    """unreal-cpp 5: anonymous namespaces break Unity Build isolation.

    Covers both the brace-on-same-line form (`namespace {`) and the
    Allman-style form (`namespace` alone, then `{` on the next non-blank
    line) that this codebase actually uses.
    """
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        if _ANON_NS_RE.match(code):
            ctx.add(
                idx,
                1,
                "UE-ANON-NAMESPACE",
                PROFILE_UNREAL,
                "5. Unity Buildと内部リンケージ",
                "error",
                "無名名前空間は使用しない。`<クラス名>Internal` の名前付き名前空間にする。",
            )
            continue
        if _ANON_NS_DECL_ONLY_RE.match(code):
            next_code = _next_code_line(ctx, idx)
            if next_code is not None and next_code.lstrip().startswith("{"):
                ctx.add(
                    idx,
                    1,
                    "UE-ANON-NAMESPACE",
                    PROFILE_UNREAL,
                    "5. Unity Buildと内部リンケージ",
                    "error",
                    "無名名前空間は使用しない。`<クラス名>Internal` の名前付き名前空間にする。",
                )


_STATIC_FREE_FN_RE = re.compile(
    r"^static\s+(?!(?:const\s+)?\w+\s*=)[\w:<>,\s\*&]+\s+\w+\s*\("
)


def check_static_free_function(ctx: FileContext) -> None:
    """unreal-cpp 5: no file-scope `static` functions."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        if _STATIC_FREE_FN_RE.match(code):
            ctx.add(
                idx,
                1,
                "UE-STATIC-FREE-FN",
                PROFILE_UNREAL,
                "5. Unity Buildと内部リンケージ",
                "warn",
                "ファイルスコープの `static` 関数の可能性がある。"
                "名前付き `Internal` 名前空間へ移し `static` を外す。",
            )


_BRACELESS_RE = re.compile(r"^\s*(if|for|while)\s*\(")


def check_braces_required(ctx: FileContext) -> None:
    """unreal-cpp 14: control-flow bodies always take braces."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1]).rstrip()
        if not _BRACELESS_RE.match(code):
            continue

        # Walk the condition to its closing parenthesis, then look at the tail.
        depth = 0
        close_at = -1
        for pos, ch in enumerate(code):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    close_at = pos
                    break
        if close_at < 0:
            continue  # condition continues on the next line

        tail = code[close_at + 1 :].strip()
        if tail and not tail.startswith("{"):
            ctx.add(
                idx,
                close_at + 2,
                "UE-BRACE-REQUIRED",
                PROFILE_UNREAL,
                "14. 制御フロー",
                "error",
                "制御構文の本体が同一行にあり波括弧が無い。必ず波括弧で囲む。",
            )


# A statement head that belongs to an `if` chain: `if`, `else if` or `else`.
_IF_CHAIN_HEAD_RE: Final = re.compile(r"^(?:else\b|if\b)")

# A line whose code starts an `if` statement (`if (` or `if constexpr (`).
_IF_START_RE: Final = re.compile(r"^\s*if\b")


def code_lines_of(context: FileContext) -> list[str]:
    """The code of every line, with comments and string bodies blanked out."""
    return [code_spans(raw.rstrip("\n"), mask) for raw, mask in zip(context.lines, context.masks)]


def if_chain_closing_lines(code_lines: list[str]) -> set[int]:
    """Zero-based indexes of the lines that hold nothing but the `}` closing an `if` chain block.

    A block belongs to an `if` chain when the text since the previous `;`, `{`
    or `}` starts with `if`, `else if` or `else`. Preprocessor lines are skipped.
    """
    closing_lines: set[int] = set()
    is_if_chain_stack: list[bool] = []
    head = ""
    for line_index, code in enumerate(code_lines):
        if code.lstrip().startswith("#"):
            continue

        for character in code:
            if character == "{":
                is_if_chain_stack.append(_IF_CHAIN_HEAD_RE.match(head.strip()) is not None)
                head = ""
            elif character == "}":
                is_if_chain = (is_if_chain_stack.pop() if is_if_chain_stack else False)
                if is_if_chain and code.strip() == "}":
                    closing_lines.add(line_index)
                head = ""
            elif character == ";":
                head = ""
            else:
                head += character
        head += " "
    return closing_lines


def check_consecutive_if_blocks(context: FileContext) -> None:
    """cpp 19 (and unreal-cpp 14): a blank line separates consecutive independent `if` blocks.

    Reported when the `}` that closes an `if` chain is followed, with no blank
    line, by a line that starts another `if`. Comment-only lines in between do
    not count as the blank line; a preprocessor line ends the search.
    """
    code_lines = code_lines_of(context)
    for closing_index in sorted(if_chain_closing_lines(code_lines)):
        for next_index in range(closing_index + 1, len(code_lines)):
            if not context.lines[next_index].strip():
                break

            next_code = code_lines[next_index]
            if not next_code.strip():
                continue

            if _IF_START_RE.match(next_code):
                context.add(
                    next_index + 1,
                    next_code.index("if") + 1,
                    "CPP-IF-BLANK-LINE",
                    PROFILE_CPP,
                    "19. 空行",
                    "error",
                    "連続する独立した `if` ブロックの間に空行1行を置く。",
                )
            break


# A statement that is nothing but a prefix `++` or `--` on a name, optionally
# the last clause of a `for` header (which then ends in the header's `)`).
_PREFIX_STEP_STATEMENT_RE: Final = re.compile(
    r"^(?P<operator>\+\+|--)\s*(?P<target>[A-Za-z_][\w.:\[\]>-]*?)\s*(?P<closing>\))?$"
)

# A name that reads as an iterator by itself (`It`, `ActorIterator`).
_ITERATOR_NAME_RE: Final = re.compile(r"(?:It|Iterator)$")

# A variable declared with an iterator type (`TActorIterator<AActor> Actors(...)`,
# `FProperty::TIterator Fields`) or initialised from an iterator factory
# (`auto Entries = Map.CreateIterator()`).
_ITERATOR_DECLARATION_RE: Final = re.compile(
    r"\b\w*Iterator\w*(?:<[^;{}()]*>)?\s+(?P<declared>\w+)\s*[({=;]"
    r"|\bauto\s+(?P<initialised>\w+)\s*=\s*[^;]*?\bCreate(?:Const)?Iterator\s*\("
)


def iterator_names(code_lines: list[str]) -> set[str]:
    """Names the code declares as iterators."""
    names: set[str] = set()
    for declaration in _ITERATOR_DECLARATION_RE.finditer("\n".join(code_lines)):
        names.add(declaration.group("declared") or declaration.group("initialised"))
    return names


def check_prefix_increment(context: FileContext) -> None:
    """unreal-cpp 15: a step whose value is not used is written postfix (`Index++`).

    Covers a statement of its own and the step clause of a `for` header, the
    two places where the value of the step is never used. Iterators are left
    alone: many Unreal iterators define only the prefix operator, so the
    postfix form would not compile.
    """
    code_lines = code_lines_of(context)
    statements = split_statements(code_lines)
    known_iterators = iterator_names(code_lines)
    for statement_index, statement in enumerate(statements):
        step = _PREFIX_STEP_STATEMENT_RE.match(statement.text.strip())
        if step is None:
            continue

        target_name = re.split(r"\.|->|::|\[", step.group("target"))[-1]
        if _ITERATOR_NAME_RE.search(target_name) is not None or target_name in known_iterators:
            continue

        if step.group("closing") is not None:
            # Only the step clause of a `for`: the header's first clause sits two statements back.
            is_for_step = (
                statement_index >= 2 and
                re.match(r"^for\s*\(", statements[statement_index - 2].text.strip()) is not None
            )
            if not is_for_step:
                continue

        operator = step.group("operator")
        line_index = statement.first_line_index
        context.add(
            line_index + 1,
            code_lines[line_index].find(operator) + 1,
            "UE-PREFIX-INCREMENT",
            PROFILE_UNREAL,
            "15. インクリメント演算子",
            "error",
            f"戻り値を使わない `{operator}` は後置で書く（`Index{operator}`）。前置は戻り値を使う場合だけ。",
        )


# A comparison operator. `<` and `>` count only with whitespace on both sides,
# which keeps template argument lists, `->`, `<<` and `>>` out.
_COMPARISON_RE: Final = re.compile(r"==|!=|(?<=\s)(?:<=|>=|<|>)(?=\s)")

# Characters that open and close a nested group inside an expression.
_GROUP_PAIRS: Final = {"(": ")", "[": "]"}


@dataclass(frozen=True)
class CodeStream:
    """The code of a whole file as one string, with the line each character came from."""

    # Code of every line joined by newlines; preprocessor lines are left empty.
    text: str

    # Offset in `text` where each zero-based line starts.
    line_starts: list[int]

    def position_of(self, offset: int) -> tuple[int, int]:
        """(one-based line, one-based column) of an offset into `text`."""
        line_index = bisect.bisect_right(self.line_starts, offset) - 1
        return (line_index + 1, offset - self.line_starts[line_index] + 1)


def code_stream_of(code_lines: list[str]) -> CodeStream:
    """Join the code lines into one stream, blanking preprocessor lines."""
    line_starts: list[int] = []
    pieces: list[str] = []
    offset = 0
    for code in code_lines:
        line_starts.append(offset)
        kept_code = ("" if code.lstrip().startswith("#") else code)
        pieces.append(kept_code)
        offset += len(kept_code) + 1
    return CodeStream("\n".join(pieces), line_starts)


def top_level_spans(text: str, start: int, end: int, separators: re.Pattern[str]) -> list[tuple[int, int]]:
    """Split `text[start:end]` at the separators that sit outside nested parentheses and brackets."""
    spans: list[tuple[int, int]] = []
    depth = 0
    piece_start = start
    position = start
    while position < end:
        character = text[position]
        if character in _GROUP_PAIRS:
            depth += 1
        elif character in _GROUP_PAIRS.values():
            depth = max(depth - 1, 0)
        elif depth == 0:
            separator = separators.match(text, position, end)
            if separator is not None:
                spans.append((piece_start, position))
                piece_start = separator.end()
                position = separator.end()
                continue
        position += 1
    spans.append((piece_start, end))
    return spans


def flattened(text: str, start: int, end: int) -> str:
    """`text[start:end]` with the inside of every nested group replaced by `_`, keeping offsets."""
    characters: list[str] = []
    depth = 0
    for character in text[start:end]:
        if character in _GROUP_PAIRS:
            characters.append((character if depth == 0 else "_"))
            depth += 1
        elif character in _GROUP_PAIRS.values():
            depth = max(depth - 1, 0)
            characters.append((character if depth == 0 else "_"))
        else:
            characters.append((character if (depth == 0 or character == "\n") else "_"))
    return "".join(characters)


# Where an expression splits into parts that are judged on their own: commas
# between arguments, the `?` and `:` of a conditional (not `::`), and `&&` / `||`.
_ARGUMENT_SEPARATOR_RE: Final = re.compile(r",")
_CONDITIONAL_SEPARATOR_RE: Final = re.compile(r"\?|(?<!:):(?!:)")
_LOGICAL_SEPARATOR_RE: Final = re.compile(r"&&|\|\|")

# An assignment `=` (not part of `==`, `!=`, `<=`, `>=`, or a compound assignment's operator).
_ASSIGNMENT_RE: Final = re.compile(r"(?<![=!<>+\-*/%&|^])=(?!=)")


def unparenthesized_comparisons(text: str, start: int, end: int) -> list[int]:
    """Offsets of comparisons that are operands of `&&` / `||` without parentheses of their own.

    Looks at the top level of `text[start:end]` and then inside every nested
    group, so a condition expanded over several lines is judged the same way.
    """
    offsets: list[int] = []
    for argument_start, argument_end in top_level_spans(text, start, end, _ARGUMENT_SEPARATOR_RE):
        flat_argument = flattened(text, argument_start, argument_end)
        assignments = list(_ASSIGNMENT_RE.finditer(flat_argument))
        value_start = (argument_start + assignments[-1].end() if assignments else argument_start)
        for part_start, part_end in top_level_spans(text, value_start, argument_end, _CONDITIONAL_SEPARATOR_RE):
            operands = top_level_spans(text, part_start, part_end, _LOGICAL_SEPARATOR_RE)
            if len(operands) < 2:
                continue

            for operand_start, operand_end in operands:
                comparison = _COMPARISON_RE.search(flattened(text, operand_start, operand_end))
                if comparison is not None:
                    offsets.append(operand_start + comparison.start())

    depth = 0
    group_start = start
    for position in range(start, end):
        character = text[position]
        if character in _GROUP_PAIRS:
            if depth == 0:
                group_start = position + 1
            depth += 1
        elif character in _GROUP_PAIRS.values() and depth > 0:
            depth -= 1
            if depth == 0:
                offsets.extend(unparenthesized_comparisons(text, group_start, position))
    return offsets


def check_comparison_parentheses(context: FileContext) -> None:
    """unreal-cpp 16: a comparison that is an operand of `&&` / `||` sits in parentheses of its own.

    `if (Count > 0 && IsReady())` is reported; `if ((Count > 0) && IsReady())`
    and a lone `if (Count > 0)` are not. A warning: `<` and `>` are read as
    comparisons only with whitespace on both sides, and the profile's
    "as needed" leaves room for judgement.
    """
    stream = code_stream_of(code_lines_of(context))
    statement_start = 0
    for position, character in enumerate(stream.text + ";"):
        if character not in ";{}":
            continue

        for offset in unparenthesized_comparisons(stream.text, statement_start, position):
            line_number, column = stream.position_of(offset)
            context.add(
                line_number,
                column,
                "UE-COMPARE-PARENS",
                PROFILE_UNREAL,
                "16. 比較式と三項演算子",
                "warn",
                "`&&` / `||` の項になっている比較式を括弧で囲む（`(A == B) && C`）。",
            )
        statement_start = position + 1


_FINAL_RE = re.compile(r"^\s*(?:class|struct)\s+(?:\w+_API\s+)?\w+\s+final\b")


def check_final_keyword(ctx: FileContext) -> None:
    """unreal-cpp 26: `final` is not used on class declarations."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        match = _FINAL_RE.match(code)
        if match:
            ctx.add(
                idx,
                1,
                "UE-FINAL",
                PROFILE_UNREAL,
                "26. finalキーワードの禁止",
                "error",
                "クラス宣言に `final` を付けない。",
            )


def is_parenthesis_left_open(code: str, open_at: int) -> bool:
    """Whether the parenthesis at open_at is still open at the end of the line."""
    depth = 0
    for character in code[open_at:]:
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
            if depth == 0:
                return False
    return depth > 0


def check_single_line_macros(ctx: FileContext) -> None:
    """unreal-cpp 38: the reflection macros and the DECLARE_ macros are not wrapped."""
    is_in_define = False
    for line_number, raw_line in enumerate(ctx.lines, start=1):
        line = raw_line.rstrip("\n").rstrip()
        code = code_spans(line, ctx.masks[line_number - 1])
        # The body of a #define may name these macros across its continuation lines.
        is_define_line = (is_in_define or code.lstrip().startswith("#"))
        is_in_define = (is_define_line and line.endswith("\\"))
        if is_define_line:
            continue

        for match in _SINGLE_LINE_MACRO_RE.finditer(code):
            if is_parenthesis_left_open(code, match.end() - 1):
                ctx.add(
                    line_number,
                    match.start() + 1,
                    "UE-MACRO-SINGLE-LINE",
                    PROFILE_UNREAL,
                    "38. Reflectionマクロと`DECLARE_`マクロの行幅",
                    "warn",
                    "マクロの括弧が行内で閉じていない。120文字を超えても1行で書く。",
                )
                break


_NSLOCTEXT_RE = re.compile(r"\bNSLOCTEXT\s*\(")


def check_nsloctext(ctx: FileContext) -> None:
    """unreal-cpp 29: use LOCTEXT with a file-level namespace."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        match = _NSLOCTEXT_RE.search(code)
        if match:
            ctx.add(
                idx,
                match.start() + 1,
                "UE-NSLOCTEXT",
                PROFILE_UNREAL,
                "29. ローカライズテキスト",
                "error",
                "`NSLOCTEXT` は使用しない。`LOCTEXT_NAMESPACE` と `LOCTEXT` を使う。",
            )


_C_CAST_RE = re.compile(
    r"\(\s*(?:const\s+)?"
    r"(?:bool|int8|int16|int32|int64|uint8|uint16|uint32|uint64|float|double|SIZE_T|TCHAR"
    r"|[FUIAE][A-Z]\w+)"
    r"\s*\*?\s*\)\s*(?=[A-Za-z_(])"
)

# Keywords whose own parenthesis can hold a type-looking name. `return` is not
# among them: `return (bool)Value;` is a cast, not a keyword parenthesis.
_C_CAST_EXCLUDE_RE = re.compile(r"\b(?:if|while|for|switch|sizeof|decltype|alignof)\s*$")

# A trailing specifier means the parenthesis was a parameter list, as in a
# lambda `[Capture](float) mutable -> bool`, not a cast.
_C_CAST_TRAILER_RE = re.compile(
    r"^(?:mutable|const|noexcept|override|final|volatile|constexpr)\b"
)


def check_c_style_cast(ctx: FileContext) -> None:
    """unreal-cpp 18: no C-style casts."""
    for idx, raw in enumerate(ctx.lines, start=1):
        code = code_spans(raw.rstrip("\n"), ctx.masks[idx - 1])
        for match in _C_CAST_RE.finditer(code):
            head = code[: match.start()]
            if _C_CAST_EXCLUDE_RE.search(head.rstrip()):
                continue
            # A declaration such as `FVector Value(OtherValue)` is a constructor
            # call, not a cast. Those put the identifier directly against `(`,
            # so test adjacency on the unstripped text: `return (bool)x` has a
            # space there and stays a cast.
            if head and (head[-1].isalnum() or head[-1] == "_"):
                continue
            # `[Capture](float)` is a lambda parameter list.
            if head.rstrip().endswith("]"):
                continue
            if _C_CAST_TRAILER_RE.match(code[match.end() :].lstrip()):
                continue
            ctx.add(
                idx,
                match.start() + 1,
                "UE-C-CAST",
                PROFILE_UNREAL,
                "18. キャスト",
                "warn",
                f"C形式キャスト `{match.group(0).strip()}` の可能性がある。"
                "`static_cast` か Unreal の `Cast` を使う。",
            )


# Only the first argument of a field accessor is the key. Matching the whole
# line would flag values too, which are ordinary strings and not constants.
_JSON_KEY_RE = re.compile(
    r"\b(?:Set|Get|TryGet|Has)(?:String|Number|Bool|Object|Array|Integer)?Field\s*\(\s*"
    r'TEXT\(\s*"([^"]*)"\s*\)'
)
_CAMEL_RE = re.compile(r"^[a-z][a-z0-9]*[A-Z]\w*$")


def check_json_key_case(ctx: FileContext) -> None:
    """unreal-cpp 27: JSON field keys are PascalCase, never camelCase."""
    for idx, raw in enumerate(ctx.lines, start=1):
        for match in _JSON_KEY_RE.finditer(raw.rstrip("\n")):
            literal = match.group(1)
            if _CAMEL_RE.match(literal):
                ctx.add(
                    idx,
                    match.start() + 1,
                    "UE-JSON-CAMEL",
                    PROFILE_UNREAL,
                    "27. JSON・ディレクトリ名の文字列リテラル",
                    "error",
                    f"JSONキー `{literal}` がcamelCase。PascalCaseにする。",
                )


def check_json_key_literal(ctx: FileContext) -> None:
    """unreal-cpp 28: JSON keys go through shared constants, not literals."""
    for idx, raw in enumerate(ctx.lines, start=1):
        for match in _JSON_KEY_RE.finditer(raw.rstrip("\n")):
            literal = match.group(1)
            if not literal or not literal[0].isupper():
                continue
            ctx.add(
                idx,
                match.start() + 1,
                "UE-JSON-LITERAL",
                PROFILE_UNREAL,
                "28. JSONキー・ファイル拡張子の定数化",
                "warn",
                f"JSONキーを文字列リテラル `{literal}` で直書きしている。"
                "既存の定数を検索し、あれば置き換える（28.1 探索義務）。",
            )


_RUNTEST_NAMED_RE = re.compile(r"::RunTest\s*\(\s*const\s+FString\s*&\s*(\w+)\s*\)")


def check_runtest_unused_parameter(ctx: FileContext) -> None:
    """unreal-cpp 35 (cpp 21): an unread `RunTest` parameter keeps only its type.

    Only the Automation Test entry point is checked. Its signature is fixed and
    its body almost never reads `Parameters`, so the name can be decided by
    looking for it in the body. Other unused parameters still need judgement.
    """
    code_lines = [
        code_spans(raw.rstrip("\n"), mask) for raw, mask in zip(ctx.lines, ctx.masks)
    ]
    for idx0, code in enumerate(code_lines):
        match = _RUNTEST_NAMED_RE.search(code)
        if not match:
            continue
        name_re = re.compile(r"\b%s\b" % re.escape(match.group(1)))

        # Walk the body by brace depth, reading code positions only.
        depth = 0
        started = False
        used = False
        for idx1 in range(idx0, len(code_lines)):
            segment = code_lines[idx1][match.end() :] if idx1 == idx0 else code_lines[idx1]
            for ch in segment:
                if ch == "{":
                    depth += 1
                    started = True
                elif ch == "}":
                    depth -= 1
            if not started and ";" in segment:
                break  # a declaration, not a definition
            if started and name_re.search(segment):
                used = True
                break
            if started and depth <= 0:
                break
        if not started or used:
            continue
        ctx.add(
            idx0 + 1,
            match.start(1) + 1,
            "UE-RUNTEST-UNUSED-PARAM",
            PROFILE_UNREAL,
            "35. Automation Testの`RunTest`",
            "error",
            f"`RunTest` の本体は `{match.group(1)}` を参照していない。"
            f"`const FString& /* {match.group(1)} */` と書く。",
        )


# --------------------------------------------------------------------------
# unreal-cpp 10 and 19: checks that need to know which brace scope a line is in
# --------------------------------------------------------------------------

SCOPE_NAMESPACE: Final = "namespace"
SCOPE_TYPE: Final = "type"
SCOPE_CODE: Final = "code"

_TYPE_KEYWORD_RE: Final = re.compile(r"\b(?:class|struct|union|enum)\b")
_NAMESPACE_KEYWORD_RE: Final = re.compile(r"\b(?:namespace|extern)\b")


@dataclass(frozen=True)
class LineScope:
    """Where a line starts: the innermost brace scope and the parentheses open inside it."""

    # SCOPE_NAMESPACE, SCOPE_TYPE or SCOPE_CODE.
    kind: str

    # Parentheses still open at the start of the line, counted from the innermost brace.
    parenthesis_depth: int


def scan_line_scopes(code_lines: list[str]) -> list[LineScope]:
    """The brace scope and the open parenthesis count at the start of every line.

    A brace opens a type scope when the text since the previous statement names
    `class`, `struct`, `union` or `enum` after its last `)` (`UCLASS() class` is
    a type, `void Run() const` is not), a namespace scope for `namespace` and
    `extern "C"`, and a code scope otherwise: function bodies, control blocks,
    lambdas and braced initializers. Parentheses are counted per brace scope, so
    the body of a lambda passed as an argument starts again from zero.
    Preprocessor lines are skipped.
    """
    scopes: list[LineScope] = []
    stack: list[tuple[str, int]] = [(SCOPE_NAMESPACE, 0)]
    head = ""
    parenthesis_depth = 0
    for code in code_lines:
        kind, opened_at = stack[-1]
        scopes.append(LineScope(kind, parenthesis_depth - opened_at))
        if code.lstrip().startswith("#"):
            continue

        for character in code:
            if character == "(":
                parenthesis_depth += 1
            elif character == ")":
                parenthesis_depth = max(parenthesis_depth - 1, stack[-1][1])

            if character == "{":
                tail = head.rsplit(")", 1)[-1]
                if "=" not in tail and _TYPE_KEYWORD_RE.search(tail):
                    stack.append((SCOPE_TYPE, parenthesis_depth))
                elif _NAMESPACE_KEYWORD_RE.search(tail):
                    stack.append((SCOPE_NAMESPACE, parenthesis_depth))
                else:
                    stack.append((SCOPE_CODE, parenthesis_depth))
                head = ""
            elif character == "}":
                if len(stack) > 1:
                    parenthesis_depth = stack.pop()[1]
                head = ""
            elif character == ";":
                head = ""
            else:
                head += character
        head += " "
    return scopes


def parenthesis_depth_at(code: str, scope: LineScope, column: int) -> int:
    """Parentheses open at `column` of the line, counted inside the line's brace scope."""
    return scope.parenthesis_depth + code[:column].count("(") - code[:column].count(")")


# A type as a declaration spells it: qualification, template arguments, member
# types. `*` and `&` touch the type, as the profile writes them, which keeps a
# product such as `Width * Height` from reading as a pointer declaration.
_DECLARED_TYPE_PATTERN: Final = r"(?:::)?(?:\w+::)*\w+(?:<[^;{}]*?>)?(?:::\w+)*"
_DECLARATOR_PATTERN: Final = r"(?:\s+const)?(?:[*&]{1,2}(?:\s*const)?\s+|\s+)(?P<name>\w+)"

# A declaration inside parentheses: a parameter, or the declaration of an `if`.
# The lookahead stops at a range-for colon, which follows the range-for rule.
_PARENTHESIZED_DECLARATION_RE: Final = re.compile(
    r"(?:(?<=\()|(?<=,)|^)\s*(?:const\s+)?(?P<type>" + _DECLARED_TYPE_PATTERN + r")"
    + _DECLARATOR_PATTERN
    + r"\s*(?=[,)=]|$)"
)

# A local variable: a statement of its own that starts with a type.
_LOCAL_DECLARATION_RE: Final = re.compile(
    r"^\s*(?:(?:const|static|constexpr|mutable|volatile|thread_local)\s+)*(?P<type>"
    + _DECLARED_TYPE_PATTERN
    + r")"
    + _DECLARATOR_PATTERN
    + r"\s*(?=[=;({\[])"
)

# Words a declaration pattern can mistake for a type or a name.
_NOT_TYPE_WORDS: Final = frozenset(
    (
        "auto break case class co_await co_return co_yield const constexpr continue decltype default"
        " delete do else enum explicit extern final for friend goto if inline mutable namespace new"
        " operator override private protected public return signed sizeof static struct switch"
        " template throw typedef typename union unsigned using virtual volatile while"
    ).split()
)

# Wrappers whose name is judged by the type they hold (unreal-cpp 10).
_NAME_WRAPPER_RE: Final = re.compile(
    r"^(?:\w+::)*(?:TSharedPtr|TSharedRef|TWeakPtr|TUniquePtr|TObjectPtr|TWeakObjectPtr"
    r"|TStrongObjectPtr|TSoftObjectPtr|TSoftClassPtr|TScriptInterface|TOptional)<(?P<inner>.*)>$"
)

# PascalCase words; a run of capitals is one word (`FJsonObject` is Json, Object).
_PASCAL_WORD_RE: Final = re.compile(r"[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+")
_UNREAL_PREFIX_RE: Final = re.compile(r"^[FUAEIST](?=[A-Z])")


def first_template_argument(arguments: str) -> str:
    """The first argument of a template argument list, splitting on top-level commas only."""
    depth = 0
    for position, character in enumerate(arguments):
        if character in "<(":
            depth += 1
        elif character in ">)":
            depth -= 1
        elif character == "," and depth == 0:
            return arguments[:position]
    return arguments


def last_type_word(type_text: str) -> str:
    """The last PascalCase word of a type name, the way unreal-cpp 10 reads it.

    Wrappers are judged by the type they hold, qualification and the UE prefix
    are dropped: `TSharedPtr<const FCameraFraming::FProjection>` gives `Projection`.
    """
    text = re.sub(r"\s+", "", re.sub(r"\bconst\b", "", type_text)).strip("*&")
    while (wrapper := _NAME_WRAPPER_RE.match(text)) is not None:
        text = first_template_argument(wrapper.group("inner")).strip("*&")

    type_name = _UNREAL_PREFIX_RE.sub("", text.split("<", 1)[0].split("::")[-1])
    words = _PASCAL_WORD_RE.findall(type_name)
    return (words[-1] if words else "")


def is_type_word_name(name: str, type_text: str) -> bool:
    """Whether a variable is named by nothing but the last word of its type.

    `In` names are left alone: a constructor or setter argument named after the
    member it fills takes precedence, and telling the two apart needs the member
    list. An `Out` name is judged without its prefix.
    """
    if re.match(r"In[A-Z]", name):
        return False

    core = (name[3:] if re.match(r"Out[A-Z]", name) else name)
    words = _PASCAL_WORD_RE.findall(core)
    return (len(words) == 1 and words[0] == core and core == last_type_word(type_text))


def declarations_in_line(code: str, scope: LineScope) -> list[re.Match[str]]:
    """The parameter and local variable declarations a line holds, in column order."""
    candidates: list[re.Match[str]] = []
    if scope.kind == SCOPE_CODE and scope.parenthesis_depth == 0:
        local_declaration = _LOCAL_DECLARATION_RE.match(code)
        if local_declaration is not None:
            candidates.append(local_declaration)

    for parenthesized in _PARENTHESIZED_DECLARATION_RE.finditer(code):
        if parenthesis_depth_at(code, scope, parenthesized.start("type")) <= 0:
            continue
        if any(parenthesized.start("type") == known.start("type") for known in candidates):
            continue
        candidates.append(parenthesized)

    declarations: list[re.Match[str]] = []
    for candidate in candidates:
        type_text = candidate.group("type")
        leading_word = re.match(r"\W*(\w+)", type_text)
        if leading_word is not None and leading_word.group(1) in _NOT_TYPE_WORDS:
            continue
        if candidate.group("name") in _NOT_TYPE_WORDS or candidate.group("name") == type_text:
            continue
        declarations.append(candidate)
    return sorted(declarations, key=lambda declaration: declaration.start("name"))


@dataclass(frozen=True)
class CodeStatement:
    """The code between two of `;`, `{` and `}`, with the lines it spans."""

    # Code of the statement, its lines joined by a space.
    text: str

    # Zero-based index of the line the statement starts on.
    first_line_index: int

    # Zero-based index of the line the statement ends on.
    last_line_index: int


def split_statements(code_lines: list[str]) -> list[CodeStatement]:
    """Cut code into the runs between `;`, `{` and `}`, skipping preprocessor lines."""
    statements: list[CodeStatement] = []
    text = ""
    first_line_index: int | None = None
    for line_index, code in enumerate(code_lines):
        if code.lstrip().startswith("#"):
            continue

        for character in code:
            if character in ";{}":
                if first_line_index is not None:
                    statements.append(CodeStatement(text, first_line_index, line_index))
                text = ""
                first_line_index = None
                continue
            if first_line_index is None and not character.isspace():
                first_line_index = line_index
            text += character
        text += " "
    return statements


_CALLED_NAME_RE: Final = re.compile(r"(?P<qualifier>::\s*)?(?P<name>~?\w+)\s*\(")


def last_top_level_function_name(statement_text: str) -> tuple[str, bool] | None:
    """(name, whether it is qualified by `::`) of the last call or signature outside parentheses.

    Macros in front of a declaration (`UFUNCTION()`) come first, so the last
    name is the declared function: `UFUNCTION() virtual void Run(int32 Count)`
    gives `Run`, and `void FActor::Run(int32 Count)` gives a qualified `Run`.
    """
    found: tuple[str, bool] | None = None
    for called in _CALLED_NAME_RE.finditer(statement_text):
        prefix = statement_text[: called.start()]
        if prefix.count("(") - prefix.count(")") == 0:
            found = (called.group("name"), called.group("qualifier") is not None)
    return found


def override_function_names(code_lines: list[str]) -> set[str]:
    """Names of the functions the lines declare with `override`."""
    names: set[str] = set()
    for statement in split_statements(code_lines):
        if not re.search(r"\boverride\b", statement.text):
            continue
        function_name = last_top_level_function_name(statement.text)
        if function_name is not None:
            names.add(function_name[0])
    return names


def read_code_lines(path: Path) -> list[str]:
    """The code positions of a file's lines, comments and strings blanked; empty if unreadable."""
    try:
        lines = path.read_text(encoding="utf-8-sig", errors="replace").splitlines()
    except OSError:
        return []
    return [code_spans(line, mask) for line, mask in zip(lines, build_masks(lines))]


def override_signature_lines(code_lines: list[str], header_code_lines: list[str]) -> set[int]:
    """Zero-based indices of the lines that hold an override's signature.

    A declaration says `override` itself, possibly on a later line than its
    parameters. A definition in a .cpp does not, so it is matched by name
    against the overrides its own header declares.
    """
    override_names = override_function_names(code_lines) | override_function_names(header_code_lines)
    line_indices: set[int] = set()
    for statement in split_statements(code_lines):
        function_name = last_top_level_function_name(statement.text)
        is_qualified_override = (
            function_name is not None and
            function_name[1] and
            function_name[0] in override_names
        )
        if re.search(r"\boverride\b", statement.text) or is_qualified_override:
            line_indices.update(range(statement.first_line_index, statement.last_line_index + 1))
    return line_indices


def check_type_word_names(ctx: FileContext) -> None:
    """unreal-cpp 10: a local variable or parameter is not named by its type's last word alone."""
    code_lines = [code_spans(raw.rstrip("\n"), mask) for raw, mask in zip(ctx.lines, ctx.masks)]
    scopes = scan_line_scopes(code_lines)
    header_path = own_header(ctx.path)
    header_code_lines = (read_code_lines(header_path) if header_path is not None else [])

    # The parameters of an override keep the base declaration's names.
    override_lines = override_signature_lines(code_lines, header_code_lines)
    for line_number, (code, scope) in enumerate(zip(code_lines, scopes), start=1):
        if code.lstrip().startswith("#") or (line_number - 1) in override_lines:
            continue

        for declaration in declarations_in_line(code, scope):
            name = declaration.group("name")
            if not is_type_word_name(name, declaration.group("type")):
                continue
            ctx.add(
                line_number,
                declaration.start("name") + 1,
                "UE-TYPE-WORD-NAME",
                PROFILE_UNREAL,
                "10. 命名",
                "warn",
                f"`{name}` が型 `{declaration.group('type').strip()}` の最後の1語だけの名前になっている。"
                f"何の{name}かが分かる語を前置する（例外: override の引数、`In` + メンバー名）。",
            )


# A U or A type name. It needs a lowercase letter, which keeps character types
# such as `ANSICHAR` and `UTF8CHAR` out.
_OBJECT_TYPE_PATTERN: Final = r"[UA][A-Z]\w*?[a-z]\w*"

# UObject pointers a file declares: raw pointers and TObjectPtr to a U or A type.
_OBJECT_POINTER_DECLARATION_RE: Final = re.compile(
    r"(?:\bTObjectPtr<\s*(?:const\s+)?" + _OBJECT_TYPE_PATTERN + r"\s*>\s*"
    r"|\b" + _OBJECT_TYPE_PATTERN + r"\s*\*\s*(?:const\s+)?)"
    r"(?P<name>[A-Za-z_]\w*)\b(?!\s*\()"
)
_WEAK_OBJECT_POINTER_DECLARATION_RE: Final = re.compile(
    r"\bTWeakObjectPtr<\s*(?:const\s+)?" + _OBJECT_TYPE_PATTERN + r"\s*>\s*(?P<name>[A-Za-z_]\w*)\b(?!\s*\()"
)

# A pointer declared in an `if` or `while` condition is tested by its implicit bool.
_CONDITION_POINTER_DECLARATION_RE: Final = re.compile(
    r"\b(?:if|while)\s*\(\s*(?:const\s+)?(?:" + _OBJECT_TYPE_PATTERN + r"\s*\*|TObjectPtr<[^>]*>)\s*(?:const\s+)?"
    r"(?P<name>\w+)\s*="
)

# A comment that explains a deliberate nullptr test (unreal-cpp 19 exceptions).
_NULL_TEST_NOTE_RE: Final = re.compile(r"nullptr|Garbage|Get\(true\)|破棄")

# Module headers by file stem, one index per module root, to pair a .cpp with its own header.
_MODULE_HEADERS: Final[dict[Path, dict[str, Path]]] = {}


def own_header(path: Path) -> Path | None:
    """The header a .cpp implements: the file with its stem under the same module."""
    if path.suffix != ".cpp":
        return None

    resolved = path.resolve()
    for directory in resolved.parents:
        if any(directory.glob("*.Build.cs")):
            if directory not in _MODULE_HEADERS:
                _MODULE_HEADERS[directory] = {}
                for header_path in sorted(directory.rglob("*.h")):
                    _MODULE_HEADERS[directory].setdefault(header_path.stem, header_path)
            return _MODULE_HEADERS[directory].get(resolved.stem)
        if directory.name == "Source":
            break
    return None


def declared_object_pointers(code_lines: list[str]) -> tuple[set[str], set[str]]:
    """(UObject pointer names, TWeakObjectPtr names) declared in the given lines."""
    pointer_names: set[str] = set()
    weak_names: set[str] = set()
    for code in code_lines:
        for pointer_declaration in _OBJECT_POINTER_DECLARATION_RE.finditer(code):
            pointer_names.add(pointer_declaration.group("name"))
        for weak_declaration in _WEAK_OBJECT_POINTER_DECLARATION_RE.finditer(code):
            weak_names.add(weak_declaration.group("name"))
    pointer_names.difference_update(_NOT_TYPE_WORDS)
    return pointer_names, weak_names


def object_test_patterns(pointer_names: set[str], weak_names: set[str]) -> list[re.Pattern[str]]:
    """Patterns for a UObject pointer tested by `nullptr` or by its implicit bool."""
    alternatives = [re.escape(name) for name in sorted(pointer_names)]
    alternatives += [re.escape(name) + r"\s*\.\s*Get\s*\(\s*\)" for name in sorted(weak_names)]
    if not alternatives:
        return []

    expression = (
        r"(?<![\w.>:])(?P<expression>"
        + "|".join(alternatives)
        + r")(?!\w)(?!\s*(?:->|\.|\(|\[|::))"
    )
    assertion = r"\b(?:check|checkSlow|ensure|ensureAlways|verify)\s*\(\s*"
    formatted_assertion = r"\b(?:checkf|ensureMsgf|ensureAlwaysMsgf|verifyf)\s*\(\s*"
    test_assertion = r"\b(?:TestNotNull|TestNull|UTEST_NOT_NULL|UTEST_NULL)\s*\((?:[^,()]|\([^()]*\))*,\s*"
    return [
        re.compile(expression + r"\s*[!=]=\s*(?:nullptr|NULL)\b"),
        re.compile(r"\b(?:nullptr|NULL)\s*[!=]=\s*" + expression),
        re.compile(r"!\s*" + expression),
        re.compile(r"\b(?:if|while)\s*\(\s*" + expression + r"\s*\)"),
        re.compile(r"(?:&&|\|\|)\s*" + expression + r"\s*(?=\)|&&|\|\||;|$)"),
        re.compile(expression + r"\s*(?:&&|\|\|)"),
        re.compile(expression + r"\s*\?(?!\?)"),
        re.compile(assertion + expression + r"\s*\)"),
        re.compile(formatted_assertion + expression + r"\s*,"),
        re.compile(test_assertion + expression + r"\s*\)"),
    ]


def has_null_test_note(ctx: FileContext, line_number: int) -> bool:
    """Whether a comment in the block that holds the line explains a deliberate nullptr test.

    The reason is often written once above a group of tests, or above the
    declaration of the pointer rather than above its test, so every line from
    the brace that opens the block down to the line itself is read.
    """
    line_index = line_number - 1
    noted_indices = [line_index]
    closed_blocks = 0
    above = line_index - 1
    is_block_start_found = False
    while above >= 0 and not is_block_start_found:
        noted_indices.append(above)
        for character in reversed(code_spans(ctx.lines[above].rstrip("\n"), ctx.masks[above])):
            if character == "}":
                closed_blocks += 1
            elif character == "{":
                if closed_blocks == 0:
                    is_block_start_found = True
                    break
                closed_blocks -= 1
        above -= 1

    for noted_index in noted_indices:
        comment = "".join(
            (character if mark == "/" else " ")
            for character, mark in zip(ctx.lines[noted_index].rstrip("\n"), ctx.masks[noted_index])
        )
        if _NULL_TEST_NOTE_RE.search(comment):
            return True
    return False


def is_if_with_initializer(code: str, open_at: int) -> bool:
    """Whether the condition opened at `open_at` is `if (Init; Condition)`."""
    depth = 0
    for character in code[open_at:]:
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
            if depth == 0:
                return False
        elif character == ";" and depth == 1:
            return True
    return False


def check_object_validity_tests(ctx: FileContext) -> None:
    """unreal-cpp 19: a UObject pointer is tested with `IsValid`, not `nullptr` or its implicit bool.

    Only names the file, or the header a .cpp implements, declares with a U or A
    type are known. A member reached through another object, or one the engine
    declares, still needs judgement.
    """
    code_lines = [code_spans(raw.rstrip("\n"), mask) for raw, mask in zip(ctx.lines, ctx.masks)]
    pointer_names, weak_names = declared_object_pointers(code_lines)
    header_path = own_header(ctx.path)
    if header_path is not None:
        header_pointer_names, header_weak_names = declared_object_pointers(read_code_lines(header_path))
        pointer_names |= header_pointer_names
        weak_names |= header_weak_names

    test_patterns = object_test_patterns(pointer_names, weak_names)
    for line_number, code in enumerate(code_lines, start=1):
        if code.lstrip().startswith("#"):
            continue

        condition_declaration = _CONDITION_POINTER_DECLARATION_RE.search(code)
        if condition_declaration is not None:
            open_at = code.index("(", condition_declaration.start())
            if not is_if_with_initializer(code, open_at) and not has_null_test_note(ctx, line_number):
                name = condition_declaration.group("name")
                ctx.add(
                    line_number,
                    condition_declaration.start("name") + 1,
                    "UE-ISVALID",
                    PROFILE_UNREAL,
                    "19. UObject、GC、所有権",
                    "warn",
                    f"条件式で宣言した `{name}` を暗黙の bool 変換で判定している。"
                    f"宣言を条件の外へ出し `IsValid({name})` で判定する。",
                )
            continue

        for test_pattern in test_patterns:
            object_test = test_pattern.search(code)
            if object_test is None:
                continue
            if not has_null_test_note(ctx, line_number):
                expression = re.sub(r"\s+", "", object_test.group("expression"))
                ctx.add(
                    line_number,
                    object_test.start("expression") + 1,
                    "UE-ISVALID",
                    PROFILE_UNREAL,
                    "19. UObject、GC、所有権",
                    "warn",
                    f"UObject ポインタ `{expression}` を `nullptr` 比較か暗黙の bool 変換で判定している。"
                    "`IsValid` を使う（破棄済みにも届ける意図なら理由をコメントに書く）。",
                )
            break


# A type head alone on its line: `struct FName`, `class API FName : public FBase`.
# The `{` is expected on a following line (Allman). A head that carries `;`, `{`
# or `(` is a forward declaration, a same-line body, or a parameter.
_TYPE_HEAD_RE = re.compile(
    r"^\s*(?:template\s*<[^>]*>\s*)?(?:struct|class)\s+(?:\w+_API\s+)?\w+\b[^;{(]*$"
)
_ACCESS_SPECIFIER_RE = re.compile(r"^\s*(?:public|protected|private)\s*:")


def check_access_specifier_first(ctx: FileContext) -> None:
    """cpp 3: the first member of a class or struct follows an access specifier.

    Any specifier passes, so a project that allows a leading `private:` on data
    types is not contradicted. `GENERATED_BODY()` and its relatives may sit
    before the specifier. Local types inside functions are covered too.
    """
    code_lines = [
        code_spans(raw.rstrip("\n"), mask).strip()
        for raw, mask in zip(ctx.lines, ctx.masks)
    ]
    count = len(code_lines)
    for idx0, code in enumerate(code_lines):
        if not _TYPE_HEAD_RE.match(code):
            continue

        open_idx0 = next((k for k in range(idx0 + 1, count) if code_lines[k]), None)
        if open_idx0 is None or code_lines[open_idx0] != "{":
            continue

        members = (k for k in range(open_idx0 + 1, count) if code_lines[k])
        first_idx0 = next(members, None)
        if first_idx0 is None:
            continue
        first = code_lines[first_idx0]
        if first.startswith("}") or _ACCESS_SPECIFIER_RE.match(first):
            continue
        if first.startswith("GENERATED_"):
            second_idx0 = next(members, None)
            if second_idx0 is None:
                continue
            second = code_lines[second_idx0]
            if second.startswith("}") or _ACCESS_SPECIFIER_RE.match(second):
                continue

        ctx.add(
            idx0 + 1,
            1,
            "CPP-ACCESS-FIRST",
            PROFILE_CPP,
            "3. アクセス指定子",
            "error",
            "最初のメンバーの前にアクセス指定子が無い。`struct` でも `public:` を書く"
            "（関数内のローカルな型も同じ）。",
        )


# cpp 20: a type's description comment is a multi-line `/** ... */`.
_ONE_LINE_DOC_COMMENT_RE: Final = re.compile(r"^\s*/\*\*(?![*/]).*\*/\s*$")
_TEMPLATE_HEAD_LINE_RE: Final = re.compile(r"^\s*template\s*<.*>\s*$")
_REFLECTED_TYPE_MACRO_RE: Final = re.compile(r"^\s*(?:UCLASS|USTRUCT|UENUM|UINTERFACE)\s*\(")
# A type head without `;` or `(`: a forward declaration, a member variable of an
# elaborated type and an elaborated return type (`class UFoo* GetFoo();`) are
# not described types.
_DESCRIBED_TYPE_HEAD_RE: Final = re.compile(
    r"^\s*(?:template\s*<.*>\s*)?(?:class|struct|union|enum(?:\s+(?:class|struct))?)\s+"
    r"(?:\w+_API\s+)?[A-Za-z_]\w*\b[^;(]*$"
)
_NAMESPACE_HEAD_RE: Final = re.compile(r"^\s*namespace\b")
# Scopes whose types the rule covers: namespace (file scope is the empty stack)
# and class scope. A function body or any other brace is "other".
_TYPE_COMMENT_SCOPES: Final = frozenset({"namespace", "type"})


def check_type_comment_multiline(ctx: FileContext) -> None:
    """cpp 20: a one-line `/** ... */` directly above a type declaration.

    Namespace scope (file scope included) and class scope are read, so nested
    types are covered. Function-local types are left alone, since the canon
    excludes them. A scope is classified by the head line that precedes its `{`.
    """
    code_lines = [code_spans(raw.rstrip("\n"), mask) for raw, mask in zip(ctx.lines, ctx.masks)]
    line_count = len(code_lines)
    scope_kinds: list[str] = []
    pending_scope_kind = "other"
    for line_index, code in enumerate(code_lines):
        is_type_comment_scope = all(kind in _TYPE_COMMENT_SCOPES for kind in scope_kinds)
        raw_line = ctx.lines[line_index].rstrip("\n")
        if is_type_comment_scope and not code.strip() and _ONE_LINE_DOC_COMMENT_RE.match(raw_line):
            target_index = line_index + 1
            if target_index < line_count and _TEMPLATE_HEAD_LINE_RE.match(code_lines[target_index]):
                target_index += 1
            if target_index < line_count and (
                _REFLECTED_TYPE_MACRO_RE.match(code_lines[target_index]) or
                _DESCRIBED_TYPE_HEAD_RE.match(code_lines[target_index])
            ):
                ctx.add(
                    line_index + 1,
                    raw_line.find("/**") + 1,
                    "CPP-TYPE-COMMENT-ONE-LINE",
                    PROFILE_CPP,
                    "20. コメント形式",
                    "error",
                    "型の説明コメントが1行の `/** ... */`。`/**`、` * <説明>`、` */` の複数行に分ける"
                    "（入れ子の型も同じ）。",
                )

        if _NAMESPACE_HEAD_RE.match(code):
            pending_scope_kind = "namespace"
        elif _DESCRIBED_TYPE_HEAD_RE.match(code):
            pending_scope_kind = "type"
        for character in code:
            if character == "{":
                scope_kinds.append(pending_scope_kind)
                pending_scope_kind = "other"
            elif character == "}" and scope_kinds:
                scope_kinds.pop()
        if code.rstrip().endswith(";"):
            pending_scope_kind = "other"


# --------------------------------------------------------------------------
# Unreal build rules
# --------------------------------------------------------------------------
#
# `.Build.cs` and `.Target.cs` are read through the same lexical mask as C++,
# with C# verbatim strings in place of raw strings. The grouping checks read a
# dependency array only while it holds nothing but string literals, commas
# and comments: an array they cannot classify for certain is left to the
# reviewer, since a missed finding costs less here than a wrong one.

_SECTION_COPYRIGHT: Final = "2. Copyright"
_SECTION_TEMPLATE: Final = "3. エンジンの雛形の残骸"
_SECTION_GROUPS: Final = "4. 依存モジュールのまとまり"

# Directories the module walk never enters. They hold build output and copies
# of the project's own rules files (a sample project staged under Saved/, for
# one), which would otherwise register modules the project does not have.
_UNREAL_GENERATED_DIRECTORIES: Final = frozenset({
    "Binaries",
    "DerivedDataCache",
    "Intermediate",
    "Saved",
})

_PROJECT_SETTINGS_SECTION: Final = "[/Script/EngineSettings.GeneralProjectSettings]"
_COPYRIGHT_NOTICE_RE: Final = re.compile(r"^\s*CopyrightNotice\s*=(.*)$")

# Comment sentences the UE 5.8 templates put into a new rules file, compared
# against the text after `//` with surrounding whitespace removed. Collected from
# F:/Epic Games/UE_5.8 (InstalledDirectory under HKLM\SOFTWARE\EpicGames\Unreal Engine\5.8):
#   - Templates/TP_{Blank,FirstPerson,SIM_Blank,ThirdPerson,TopDown,VehicleAdv}/Source/*/*.Build.cs
#   - Engine/Content/Editor/Templates/{GameModule,PluginModule}.Build.cs.template
#   - Engine/Plugins/Editor/PluginBrowser/Templates/
#     {Advanced,Basic,Blank,BlueprintLibrary,EditorMode,ThirdPartyLibrary}/Source/PLUGIN_NAME/PLUGIN_NAME.Build.cs
# The game templates' Target.cs files carry no comment besides the copyright line.
_TEMPLATE_COMMENTS: Final = frozenset({
    # Game templates, GameModule and PluginModule.
    "Uncomment if you are using Slate UI",
    "Uncomment if you are using online features",
    "To include OnlineSubsystemSteam, add it to the plugins section in your uproject file "
    "with the Enabled attribute set to true",
    # Plugin Browser templates.
    "... add public include paths required here ...",
    "... add other private include paths required here ...",
    "... add other public dependencies that you statically link with here ...",
    "... add private dependencies that you statically link with here ...",
    "... add any modules that your module loads dynamically here ...",
})

# Placeholder copyright lines, which stand where the project's notice belongs.
#   - "Some copyright ...": PluginBrowser/Templates/BlueprintLibrary/Source/PLUGIN_NAME/PLUGIN_NAME.Build.cs
#   - "Fill out ...": PluginBrowser/Templates/ThirdPartyLibrary/Source/ThirdParty/PLUGIN_NAMELibrary/
#     PLUGIN_NAMELibrary.Build.cs, and the CopyrightNotice default in Engine/Config/BaseGame.ini, which
#     GameProjectUtils writes as the first line of every rules file it creates for a project that never
#     set its own notice.
_TEMPLATE_COPYRIGHT_PLACEHOLDERS: Final = frozenset({
    "Some copyright should be here...",
    "Fill out your copyright notice in the Description page of Project Settings.",
})

# A commented-out dependency statement, as the game templates leave for Slate and OnlineSubsystem.
_COMMENTED_MODULE_ADD_RE: Final = re.compile(r"^(?:\w+\.)*\w*ModuleNames\s*\.\s*Add(?:Range)?\s*\(")

_ADD_RANGE_RE: Final = re.compile(r"\b(\w+)\s*\.\s*AddRange\s*\(")
_DEPENDENCY_RECEIVER_RE: Final = re.compile(r"^\w*DependencyModuleNames$")
_STRING_LITERAL_RE: Final = re.compile(r'^"([^"\\]*)"$')

# Groups of a dependency array, in the order the profile asks for.
_GROUP_ENGINE: Final = 0
_GROUP_PROJECT: Final = 1
_GROUP_PLUGIN: Final = 2
_GROUP_LABELS: Final = {
    _GROUP_ENGINE: "エンジン",
    _GROUP_PROJECT: "プロジェクト",
    _GROUP_PLUGIN: "プロジェクトのプラグイン",
}


def find_unreal_project_root(start: Path, project_root: Path) -> Path:
    """The nearest directory from `start` up to the git root that holds a .uproject.

    The git root is returned when none does, which also covers a repository
    that holds a plugin rather than a project.
    """
    for directory in (start, *start.parents):
        if any(directory.glob("*.uproject")):
            return directory
        if directory == project_root:
            break
    return project_root


def _decode_ini(data: bytes) -> str:
    """Text of an ini file, which the editor may have saved as UTF-16."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    return data.decode("utf-8-sig", errors="replace")


class UnrealBuildProject:
    """The project facts the build-rule checks read, gathered once per run."""

    def __init__(self, root: Path) -> None:
        """Walk the project's modules and read its copyright notice."""
        # Directory holding the .uproject, Source/, Plugins/ and Config/.
        self.root = root

        # Plugin directory of every directory resolved so far; None outside any plugin.
        self._plugin_by_directory: dict[Path, Path | None] = {}

        # Owner of every module the project defines, keyed by casefolded module
        # name: None for a module under Source/, otherwise the plugin directory.
        self.module_owners = self._collect_modules()

        # Notice the first line of every rules file repeats; None when the project sets none.
        # The source says where it came from, or why the copyright check did not run.
        self.copyright_notice, self.copyright_notice_source = self._read_copyright_notice()

    def plugin_directory_for(self, path: Path) -> Path | None:
        """The nearest directory above `path` that holds a .uplugin, searched up to the project root."""
        if not path.is_relative_to(self.root):
            return None

        visited: list[Path] = []
        plugin_directory: Path | None = None
        for directory in path.parents:
            if directory in self._plugin_by_directory:
                plugin_directory = self._plugin_by_directory[directory]
                break

            visited.append(directory)
            if any(directory.glob("*.uplugin")):
                plugin_directory = directory
                break
            if directory == self.root:
                break

        for directory in visited:
            self._plugin_by_directory[directory] = plugin_directory
        return plugin_directory

    def group_of(self, module_name: str, checking_plugin: Path | None) -> int:
        """Group of a dependency, seen from a rules file inside `checking_plugin`.

        A module the project does not define is an engine module, which takes
        in engine plugins and Fab plugins installed under the engine. Inside a
        plugin, its own modules form the project group; a module under Source/
        joins them too, since a plugin has no other place to put it.
        """
        owner_key = module_name.casefold()
        if owner_key not in self.module_owners:
            return _GROUP_ENGINE

        owner = self.module_owners[owner_key]
        if owner is None or owner == checking_plugin:
            return _GROUP_PROJECT
        return _GROUP_PLUGIN

    def _collect_modules(self) -> dict[str, Path | None]:
        """Every `<Module>.Build.cs` under Source/ and Plugins/, outside generated directories."""
        module_owners: dict[str, Path | None] = {}
        for top_name in ("Source", "Plugins"):
            top = self.root / top_name
            if not top.is_dir():
                continue

            for directory_name, sub_directory_names, file_names in os.walk(top):
                sub_directory_names[:] = [
                    name
                    for name in sub_directory_names
                    if name not in _UNREAL_GENERATED_DIRECTORIES and not name.startswith(".")
                ]
                for file_name in file_names:
                    if not file_name.endswith(".Build.cs"):
                        continue
                    build_file = Path(directory_name) / file_name
                    module_name = file_name.removesuffix(".Build.cs")
                    if top_name == "Source":
                        module_owners[module_name.casefold()] = None
                    else:
                        # A rules file under Plugins/ outside any .uplugin still is not the project's own
                        # module, so it is owned by its directory rather than by Source/.
                        plugin_directory = self.plugin_directory_for(build_file)
                        module_owners[module_name.casefold()] = (
                            plugin_directory
                            if plugin_directory is not None
                            else build_file.parent
                        )
        return module_owners

    def _read_copyright_notice(self) -> tuple[str | None, str]:
        """(notice, source). The notice is None when the copyright check cannot run."""
        ini_display = "Config/DefaultGame.ini"
        ini_path = self.root / "Config" / "DefaultGame.ini"
        if not ini_path.is_file():
            return (None, f"missing: {ini_display} does not exist, so UBR-COPYRIGHT did not run")

        try:
            text = _decode_ini(ini_path.read_bytes())
        except OSError:
            return (None, f"missing: {ini_display} is unreadable, so UBR-COPYRIGHT did not run")

        section = ""
        notice: str | None = None
        for line in text.splitlines():
            stripped = line.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                section = stripped
                continue
            if section != _PROJECT_SETTINGS_SECTION:
                continue
            match = _COPYRIGHT_NOTICE_RE.match(line)
            if match is not None:
                notice = match.group(1).strip()

        if notice is not None and len(notice) >= 2 and notice.startswith('"') and notice.endswith('"'):
            notice = notice[1:-1]
        if not notice:
            return (
                None,
                f"missing: {ini_display} sets no CopyrightNotice under {_PROJECT_SETTINGS_SECTION}, "
                "so UBR-COPYRIGHT did not run",
            )
        return (notice, ini_display)


@dataclass(frozen=True)
class InitializerArray:
    """The `{ ... }` initializer one `AddRange` call receives."""

    # List the call adds to, such as `PublicDependencyModuleNames`.
    receiver: str

    # 1-based line of the receiver.
    line: int

    # 1-based column of the receiver.
    column: int

    # 0-based (line, column) of the opening brace.
    open_at: tuple[int, int]

    # 0-based (line, column) of the closing brace.
    close_at: tuple[int, int]


@dataclass(frozen=True)
class ArrayElement:
    """One string literal of a dependency array."""

    # 0-based line of the literal.
    line_index: int

    # Text between the quotes.
    name: str


def _line_comment_text(line: str, mask: str) -> str | None:
    """Text after the `//` of a line comment, stripped; None when the line has none."""
    comment_start = mask.find("/")
    if comment_start < 0 or not line.startswith("//", comment_start):
        return None
    return line[comment_start + 2 :].strip()


def _is_comment_only(context: FileContext, line_index: int) -> bool:
    """Whether a line holds a comment and nothing else."""
    line = context.lines[line_index].rstrip("\n")
    mask = context.masks[line_index]
    has_comment = False
    for character, kind in zip(line, mask):
        if character.isspace():
            continue
        if kind != "/":
            return False
        has_comment = True
    return has_comment


def _initializer_bounds(
    context: FileContext,
    line_index: int,
    column: int,
) -> tuple[tuple[int, int], tuple[int, int]] | None:
    """Braces of the initializer a call's argument opens, or None when it opens none.

    The scan starts just after the call's `(` and reads code positions only.
    The argument is an initializer when a `{` opens before the call's own `)`
    closes: `new string[] { ... }`, `new[] { ... }` or `new List<string> { ... }`.
    """
    parenthesis_depth = 1
    brace_depth = 0
    open_at: tuple[int, int] | None = None
    for current_index in range(line_index, len(context.lines)):
        line = context.lines[current_index].rstrip("\n")
        mask = context.masks[current_index]
        start = (column if current_index == line_index else 0)
        for position in range(start, len(line)):
            if mask[position] != "c":
                continue
            character = line[position]
            if open_at is None:
                if character == "(":
                    parenthesis_depth += 1
                elif character == ")":
                    parenthesis_depth -= 1
                    if parenthesis_depth == 0:
                        return None
                elif character == ";":
                    return None
                elif character == "{" and parenthesis_depth == 1:
                    open_at = (current_index, position)
                    brace_depth = 1
                continue

            if character == "{":
                brace_depth += 1
            elif character == "}":
                brace_depth -= 1
                if brace_depth == 0:
                    return (open_at, (current_index, position))
    return None


def _add_range_initializers(context: FileContext) -> list[InitializerArray]:
    """Every `X.AddRange(new ...[] { ... })` of a rules file, in file order."""
    arrays: list[InitializerArray] = []
    for line_index, raw in enumerate(context.lines):
        code = code_spans(raw.rstrip("\n"), context.masks[line_index])
        for match in _ADD_RANGE_RE.finditer(code):
            bounds = _initializer_bounds(context, line_index, match.end())
            if bounds is None:
                continue
            arrays.append(
                InitializerArray(
                    receiver=match.group(1),
                    line=line_index + 1,
                    column=match.start(1) + 1,
                    open_at=bounds[0],
                    close_at=bounds[1],
                )
            )
    return arrays


def _inner_line_spans(context: FileContext, array: InitializerArray) -> Iterator[tuple[int, int, int]]:
    """(line index, start column, end column) of each line's part inside the braces."""
    (open_line, open_column), (close_line, close_column) = array.open_at, array.close_at
    for line_index in range(open_line, close_line + 1):
        start = (open_column + 1 if line_index == open_line else 0)
        end = (close_column if line_index == close_line else len(context.lines[line_index].rstrip("\n")))
        yield line_index, start, end


def _has_inner_code(context: FileContext, array: InitializerArray) -> bool:
    """Whether anything but whitespace and comments sits inside the braces.

    An expression such as `Path.Combine(...)` or a `#if` line counts, so only
    an initializer with nothing to add is reported as empty.
    """
    for line_index, start, end in _inner_line_spans(context, array):
        line = context.lines[line_index]
        mask = context.masks[line_index]
        for position in range(start, end):
            if mask[position] != "/" and not line[position].isspace():
                return True
    return False


def _string_elements(context: FileContext, array: InitializerArray) -> list[ArrayElement] | None:
    """The array's string literals, or None when it holds anything else.

    Commas, whitespace and comments are the only other text allowed. A
    preprocessor line, a variable or a call makes the array unreadable here.
    """
    elements: list[ArrayElement] = []
    for line_index, start, end in _inner_line_spans(context, array):
        line = context.lines[line_index]
        mask = context.masks[line_index]
        position = start
        while position < end:
            kind = mask[position]
            if kind == "s":
                literal_end = position
                while literal_end < end and mask[literal_end] == "s":
                    literal_end += 1
                match = _STRING_LITERAL_RE.match(line[position:literal_end])
                if match is None:
                    return None
                elements.append(ArrayElement(line_index=line_index, name=match.group(1)))
                position = literal_end
                continue
            if kind == "c" and not line[position].isspace() and line[position] != ",":
                return None
            position += 1
    return elements


def _first_non_space_column(line: str) -> int:
    """1-based column of a line's first non-whitespace character."""
    return len(line) - len(line.lstrip()) + 1


def check_build_copyright(context: FileContext) -> None:
    """unreal-build-rules 2: the project's copyright notice, then a blank line."""
    project = context.unreal_build
    if project is None or project.copyright_notice is None:
        return

    expected = f"// {project.copyright_notice}"
    first_line = context.lines[0].rstrip("\n").removeprefix("\ufeff").rstrip()
    if first_line != expected:
        context.add(
            1,
            1,
            "UBR-COPYRIGHT",
            PROFILE_UNREAL_BUILD,
            _SECTION_COPYRIGHT,
            "error",
            f"1行目が `{expected}` ではない。Config/DefaultGame.ini の CopyrightNotice に合わせる。",
        )

    if len(context.lines) > 1 and context.lines[1].strip():
        context.add(
            2,
            1,
            "UBR-COPYRIGHT",
            PROFILE_UNREAL_BUILD,
            _SECTION_COPYRIGHT,
            "error",
            "2行目が空行ではない。Copyright の行の次に空行を1行置く。",
        )


def check_build_template_remnants(context: FileContext) -> None:
    """unreal-build-rules 3: comments and commented-out code left from the engine templates."""
    project = context.unreal_build
    has_copyright_check = (project is not None and project.copyright_notice is not None)
    for line_number, raw in enumerate(context.lines, start=1):
        line = raw.rstrip("\n")
        comment = _line_comment_text(line, context.masks[line_number - 1])
        if comment is None:
            continue

        column = line.find("//") + 1
        if comment in _TEMPLATE_COMMENTS:
            context.add(
                line_number,
                column,
                "UBR-TEMPLATE-COMMENT",
                PROFILE_UNREAL_BUILD,
                _SECTION_TEMPLATE,
                "error",
                "エンジンの雛形のコメントが残っている。削除する。",
            )
        elif comment in _TEMPLATE_COPYRIGHT_PLACEHOLDERS:
            # On the first line, UBR-COPYRIGHT already reports the placeholder with the
            # notice that replaces it; a second finding there would only ask for deletion.
            if line_number == 1 and has_copyright_check:
                continue
            context.add(
                line_number,
                column,
                "UBR-TEMPLATE-COMMENT",
                PROFILE_UNREAL_BUILD,
                _SECTION_TEMPLATE,
                "error",
                "雛形の Copyright の仮の文言が残っている。プロジェクトの CopyrightNotice に置き換える。",
            )
        elif _COMMENTED_MODULE_ADD_RE.match(comment):
            context.add(
                line_number,
                column,
                "UBR-TEMPLATE-CODE",
                PROFILE_UNREAL_BUILD,
                _SECTION_TEMPLATE,
                "warn",
                "コメントアウトされた依存の追加文がある。雛形の残骸なら削除する。",
            )


def check_build_empty_arrays(context: FileContext) -> None:
    """unreal-build-rules 3: an `AddRange` whose initializer adds nothing."""
    for array in _add_range_initializers(context):
        if _has_inner_code(context, array):
            continue
        context.add(
            array.line,
            array.column,
            "UBR-DEPS-EMPTY",
            PROFILE_UNREAL_BUILD,
            _SECTION_TEMPLATE,
            "error",
            f"`{array.receiver}.AddRange` の配列に要素が無い。呼び出しごと削除する。",
        )


def check_build_dependency_groups(context: FileContext) -> None:
    """unreal-build-rules 4: engine, project and plugin modules, in that order, one blank line apart.

    Blank lines inside one group are not judged: whether to split a group
    further is the author's call. An array with anything but string literals
    is skipped as a whole.
    """
    project = context.unreal_build
    if project is None:
        return

    checking_plugin = project.plugin_directory_for(context.path)
    for array in _add_range_initializers(context):
        if not _DEPENDENCY_RECEIVER_RE.match(array.receiver):
            continue
        elements = _string_elements(context, array)
        if not elements:
            continue

        groups = [project.group_of(element.name, checking_plugin) for element in elements]

        # One finding per array: once the order is broken, the boundaries are not yet where they will end up.
        highest_group = _GROUP_ENGINE
        is_ordered = True
        for element, group in zip(elements, groups):
            if group < highest_group:
                context.add(
                    element.line_index + 1,
                    _first_non_space_column(context.lines[element.line_index]),
                    "UBR-DEPS-GROUP-ORDER",
                    PROFILE_UNREAL_BUILD,
                    _SECTION_GROUPS,
                    "error",
                    f"{_GROUP_LABELS[group]}のモジュール `{element.name}` が"
                    f"{_GROUP_LABELS[highest_group]}のモジュールより後ろにある。"
                    "エンジン → プロジェクト → プロジェクトのプラグインの順に並べる。",
                )
                is_ordered = False
                break
            highest_group = group
        if not is_ordered:
            continue

        for index in range(1, len(elements)):
            previous, current = elements[index - 1], elements[index]
            if groups[index - 1] == groups[index]:
                continue

            # The next group starts at the comments directly above its first element.
            first_line_index = current.line_index
            if previous.line_index != current.line_index:
                while first_line_index - 1 > previous.line_index and _is_comment_only(context, first_line_index - 1):
                    first_line_index -= 1
            blank_count = sum(
                1
                for line_index in range(previous.line_index + 1, first_line_index)
                if not context.lines[line_index].strip()
            )
            if blank_count == 1:
                continue

            boundary = f"{_GROUP_LABELS[groups[index - 1]]}のモジュールと{_GROUP_LABELS[groups[index]]}のモジュールの間"
            message = (
                f"{boundary}に空行が無い。1行空ける。"
                if blank_count == 0
                else f"{boundary}に空行が{blank_count}行ある。1行にする。"
            )
            context.add(
                first_line_index + 1,
                _first_non_space_column(context.lines[first_line_index]),
                "UBR-DEPS-GROUP-BLANK",
                PROFILE_UNREAL_BUILD,
                _SECTION_GROUPS,
                "error",
                message,
            )


# --------------------------------------------------------------------------
# Python
# --------------------------------------------------------------------------
#
# Python files are read through `ast` and `tokenize`, never by matching their
# text: a regular expression cannot tell a binding from a reference, or code
# from the inside of a string. A file that does not parse is reported as
# unmeasured (`python-syntax-error`), never as a file with no findings.


@dataclass(frozen=True)
class TypingPolicy:
    """Which legacy `typing` spellings the project's oldest Python lets us report."""

    # Whether `Optional` / `Union` are reported; `X | Y` needs Python 3.10.
    should_flag_union: bool

    # Whether `List` / `Dict` and the like are reported; `list[str]` needs 3.9.
    should_flag_builtin_generics: bool


@dataclass(frozen=True)
class PythonSource:
    """A parsed Python file, shared by every Python check."""

    # Module tree from `ast.parse`.
    tree: ast.Module

    # Every node of the tree, walked once.
    nodes: list[ast.AST]

    # Every token in file order, indentation and comments included.
    tokens: list[tokenize.TokenInfo]

    # Tokens that carry syntax: no comments, newlines or indentation.
    significant_tokens: list[tokenize.TokenInfo]

    # Start position of each significant token, for bisection.
    significant_starts: list[tuple[int, int]]

    # Parent of every node except the module.
    parents: dict[ast.AST, ast.AST]

    # Local name to `typing` name, for names imported from `typing`.
    typing_names: dict[str, str]

    # Local names bound to the `typing` module itself.
    typing_modules: set[str]

    # Legacy `typing` spellings the project's requires-python lets us report.
    typing_policy: TypingPolicy

    # Whether the file is a stub, where docstrings and `Final` are not expected.
    is_stub: bool


@dataclass(frozen=True)
class NameBinding:
    """One place a Python file introduces a name of its own choosing."""

    # 1-based line of the name.
    line: int

    # 1-based column of the name.
    column: int

    # The bound name.
    name: str

    # What the name is, in the words the finding message uses.
    kind: str

    # Whether the name is a parameter of a dunder method, named by the protocol it implements.
    is_protocol_parameter: bool


_TYPING_MODULE_NAMES: Final = frozenset({"typing", "typing_extensions"})

_INSIGNIFICANT_TOKEN_TYPES: Final = frozenset({
    tokenize.COMMENT,
    tokenize.DEDENT,
    tokenize.ENCODING,
    tokenize.ENDMARKER,
    tokenize.INDENT,
    tokenize.NEWLINE,
    tokenize.NL,
})

# f-strings are tokenized piece by piece from Python 3.12, t-strings from 3.14.
_FORMATTED_STRING_START_NAMES: Final = frozenset({"FSTRING_START", "TSTRING_START"})
_FORMATTED_STRING_END_NAMES: Final = frozenset({"FSTRING_END", "TSTRING_END"})

_RECEIVER_NAMES: Final = frozenset({"self", "cls"})

# The abbreviations the profile names, with the words it asks for instead.
_PROFILE_ABBREVIATIONS: Final = {
    "cfg": "config",
    "idx": "index",
    "len": "length",
    "subdir": "sub_directory",
}

# Abbreviations of the same kind the profile does not list by name. Reported as
# warnings: the rule covers them, but the list is this script's, not the canon's.
_LIKELY_ABBREVIATIONS: Final = {
    "addr": "address",
    "attr": "attribute",
    "buf": "buffer",
    "cb": "callback",
    "cmd": "command",
    "cnt": "count",
    "conf": "config",
    "ctx": "context",
    "dir": "directory",
    "dst": "destination",
    "elem": "element",
    "err": "error",
    "exc": "exception",
    "fn": "function",
    "func": "function",
    "msg": "message",
    "num": "number",
    "obj": "object",
    "proc": "process",
    "req": "request",
    "res": "result",
    "resp": "response",
    "ret": "result",
    "src": "source",
    "tmp": "temporary",
    "val": "value",
}

_UNION_SPELLINGS: Final = {"Optional": "X | None", "Union": "X | Y"}
_BUILTIN_GENERIC_SPELLINGS: Final = {
    "Dict": "dict",
    "FrozenSet": "frozenset",
    "List": "list",
    "Set": "set",
    "Tuple": "tuple",
    "Type": "type",
}

# Factories whose result is a typing construct, not a constant value: `Final`
# on them is wrong, and a type variable named `T` is not a constant either.
_TYPE_FACTORY_NAMES: Final = frozenset({"NewType", "ParamSpec", "TypeAliasType", "TypeVar", "TypeVarTuple"})

_CONSTANT_NAME_RE: Final = re.compile(r"^_?[A-Z][A-Z0-9_]*$")
_NAME_WORD_RE: Final = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+")
_LOWER_BOUND_RE: Final = re.compile(r"^\s*(?:>=|~=|===?|>)\s*3(?:\.(\d+))?")
_REQUIRES_PYTHON_RE: Final = re.compile(r"""^\s*requires-python\s*=\s*["']([^"']*)["']""", re.MULTILINE)
_BRACKET_PAIRS: Final = {"(": ")", "[": "]", "{": "}"}
_SECTION_NAMING: Final = "3. 命名"


def parse_python(
    text: str,
    typing_policy: TypingPolicy,
    is_stub: bool,
) -> tuple[PythonSource | None, tuple[int, str] | None]:
    """Parse a Python file.

    Returns the parsed source, or the line and message of the reason it could
    not be parsed. A file that does not parse is not measured at all.
    """
    try:
        tree = ast.parse(text)
        tokens = list(tokenize.generate_tokens(io.StringIO(text).readline))
    except SyntaxError as syntax_error:
        return (None, (syntax_error.lineno or 0, syntax_error.msg))
    except (tokenize.TokenError, ValueError) as token_error:
        return (None, (0, str(token_error)))

    nodes = list(ast.walk(tree))
    parents: dict[ast.AST, ast.AST] = {}
    for parent in nodes:
        for child in ast.iter_child_nodes(parent):
            parents[child] = parent

    typing_names: dict[str, str] = {}
    typing_modules: set[str] = set()
    for node in nodes:
        if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module in _TYPING_MODULE_NAMES:
            for imported in node.names:
                typing_names[imported.asname or imported.name] = imported.name
        elif isinstance(node, ast.Import):
            for imported in node.names:
                if imported.name in _TYPING_MODULE_NAMES:
                    typing_modules.add(imported.asname or imported.name)

    significant_tokens = [token for token in tokens if token.type not in _INSIGNIFICANT_TOKEN_TYPES]
    source = PythonSource(
        tree=tree,
        nodes=nodes,
        tokens=tokens,
        significant_tokens=significant_tokens,
        significant_starts=[token.start for token in significant_tokens],
        parents=parents,
        typing_names=typing_names,
        typing_modules=typing_modules,
        typing_policy=typing_policy,
        is_stub=is_stub,
    )
    return (source, None)


def build_python_masks(lines: list[str], tokens: list[tokenize.TokenInfo]) -> list[str]:
    """Classify every character of a Python file as code, comment or string body.

    The classes are the ones `build_masks` produces for C++, so the
    language-neutral checks read Python through the same interface. An
    f-string is string body from its opening quote to its closing one,
    replacement fields included.
    """
    cells = [list("c" * len(line.rstrip("\r\n"))) for line in lines]

    def paint(start: tuple[int, int], end: tuple[int, int], symbol: str) -> None:
        start_row, start_column = start
        end_row, end_column = end
        for row in range(start_row, min(end_row, len(cells)) + 1):
            row_cells = cells[row - 1]
            first_column = (start_column if row == start_row else 0)
            last_column = (end_column if row == end_row else len(row_cells))
            for column in range(first_column, min(last_column, len(row_cells))):
                row_cells[column] = symbol

    formatted_depth = 0
    formatted_start = (0, 0)
    for token in tokens:
        token_name = tokenize.tok_name.get(token.type, "")
        if token_name in _FORMATTED_STRING_START_NAMES:
            if formatted_depth == 0:
                formatted_start = token.start
            formatted_depth += 1
        elif token_name in _FORMATTED_STRING_END_NAMES:
            formatted_depth -= 1
            if formatted_depth == 0:
                paint(formatted_start, token.end, "s")
        elif formatted_depth == 0 and token.type == tokenize.STRING:
            paint(token.start, token.end, "s")
        elif formatted_depth == 0 and token.type == tokenize.COMMENT:
            paint(token.start, token.end, "/")

    return ["".join(row_cells) for row_cells in cells]


def _character_column(line: str, byte_offset: int) -> int:
    """Convert an `ast` column, counted in UTF-8 bytes, to a character index."""
    return len(line.encode("utf-8")[:byte_offset].decode("utf-8", errors="replace"))


def _node_start(context: FileContext, node: ast.AST) -> tuple[int, int]:
    """1-based line and 0-based character column where a node starts."""
    return (node.lineno, _character_column(context.lines[node.lineno - 1], node.col_offset))


def _node_end(context: FileContext, node: ast.AST) -> tuple[int, int]:
    """1-based line and 0-based character column just past a node's end."""
    return (node.end_lineno, _character_column(context.lines[node.end_lineno - 1], node.end_col_offset))


def _column_of(context: FileContext, line_no: int, pattern: str) -> int:
    """1-based column of the first group of a pattern in a line's code, or 1."""
    if not 0 < line_no <= len(context.lines):
        return 1

    code = code_spans(context.lines[line_no - 1].rstrip("\r\n"), context.masks[line_no - 1])
    match = re.search(pattern, code)
    return (match.start(1) + 1 if match is not None else 1)


def _all_arguments(arguments: ast.arguments) -> list[ast.arg]:
    """Every parameter of a signature, in declaration order."""
    variadic_positional = ([arguments.vararg] if arguments.vararg is not None else [])
    variadic_keyword = ([arguments.kwarg] if arguments.kwarg is not None else [])
    return [
        *arguments.posonlyargs,
        *arguments.args,
        *variadic_positional,
        *arguments.kwonlyargs,
        *variadic_keyword,
    ]


def _is_dunder(name: str) -> bool:
    """Whether a name is a special method name such as `__exit__`."""
    return len(name) > 4 and name.startswith("__") and name.endswith("__")


def _resolves_to_typing(source: PythonSource, node: ast.AST, typing_name: str) -> bool:
    """Whether an expression names `typing.<typing_name>`, however it was imported."""
    if isinstance(node, ast.Name):
        return source.typing_names.get(node.id) == typing_name
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        return node.value.id in source.typing_modules and node.attr == typing_name
    return False


def _called_name(node: ast.AST) -> str | None:
    """The bare name a call expression calls, such as `TypeVar` in `typing.TypeVar(...)`."""
    if not isinstance(node, ast.Call):
        return None
    if isinstance(node.func, ast.Name):
        return node.func.id
    if isinstance(node.func, ast.Attribute):
        return node.func.attr
    return None


def _store_kind(source: PythonSource, node: ast.Name) -> str | None:
    """Describe a stored name by the construct that binds it, or None for a rebinding."""
    child: ast.AST = node
    owner = source.parents.get(node)
    while isinstance(owner, (ast.Tuple, ast.List, ast.Starred)):
        child = owner
        owner = source.parents.get(owner)

    if isinstance(owner, ast.AugAssign):
        return None
    if isinstance(owner, (ast.For, ast.AsyncFor)) and owner.target is child:
        return "ループ変数"
    if isinstance(owner, ast.comprehension) and owner.target is child:
        return "内包表記の変数"
    if isinstance(owner, ast.withitem):
        return "with の変数"
    return "変数"


def _python_bindings(context: FileContext) -> Iterator[NameBinding]:
    """Every name the file binds that its author chose.

    Imported names and attributes of other objects are excluded: their names
    belong to the code that defines them. Attributes of `self` and `cls` are
    included because the class being written defines them.
    """
    source = context.python
    match_name_types = tuple(
        node_type
        for node_type in (getattr(ast, "MatchAs", None), getattr(ast, "MatchStar", None))
        if node_type is not None
    )
    match_mapping_type = getattr(ast, "MatchMapping", None)

    for node in source.nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            yield NameBinding(
                line=node.lineno,
                column=_column_of(context, node.lineno, rf"\bdef\s+({re.escape(node.name)})\b"),
                name=node.name,
                kind="関数名",
                is_protocol_parameter=False,
            )
            is_protocol = _is_dunder(node.name)
            for argument in _all_arguments(node.args):
                line_no, column = _node_start(context, argument)
                yield NameBinding(line_no, column + 1, argument.arg, "引数", is_protocol)
        elif isinstance(node, ast.Lambda):
            for argument in _all_arguments(node.args):
                line_no, column = _node_start(context, argument)
                yield NameBinding(line_no, column + 1, argument.arg, "ラムダの引数", False)
        elif isinstance(node, ast.ClassDef):
            column = _column_of(context, node.lineno, rf"\bclass\s+({re.escape(node.name)})\b")
            yield NameBinding(node.lineno, column, node.name, "クラス名", False)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            kind = _store_kind(source, node)
            if kind is not None:
                line_no, column = _node_start(context, node)
                yield NameBinding(line_no, column + 1, node.id, kind, False)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            column = _column_of(context, node.lineno, rf"\bas\s+({re.escape(node.name)})\b")
            yield NameBinding(node.lineno, column, node.name, "例外変数", False)
        elif isinstance(node, ast.alias) and node.asname:
            statement = source.parents.get(node)
            line_no = getattr(node, "lineno", None) or getattr(statement, "lineno", 1)
            column = _column_of(context, line_no, rf"\bas\s+({re.escape(node.asname)})\b")
            yield NameBinding(line_no, column, node.asname, "import の別名", False)
        elif (
            isinstance(node, ast.Attribute) and
            isinstance(node.ctx, ast.Store) and
            isinstance(node.value, ast.Name) and
            node.value.id in _RECEIVER_NAMES
        ):
            line_no, end_column = _node_end(context, node)
            yield NameBinding(line_no, end_column - len(node.attr) + 1, node.attr, "属性", False)
        elif match_name_types and isinstance(node, match_name_types) and node.name:
            line_no, end_column = _node_end(context, node)
            yield NameBinding(line_no, end_column - len(node.name) + 1, node.name, "パターンの変数", False)
        elif match_mapping_type is not None and isinstance(node, match_mapping_type) and node.rest:
            line_no, _end_column = _node_end(context, node)
            column = _column_of(context, line_no, rf"\*\*\s*({re.escape(node.rest)})\b")
            yield NameBinding(line_no, column, node.rest, "パターンの変数", False)


def _name_words(name: str) -> list[str]:
    """Split a snake_case, CapWords or UPPER_SNAKE name into lowercase words."""
    words: list[str] = []
    for part in name.strip("_").split("_"):
        words.extend(word.lower() for word in _NAME_WORD_RE.findall(part))
    return words


def check_python_names(context: FileContext) -> None:
    """python 3: no one-letter names and no abbreviated words in names."""
    for binding in _python_bindings(context):
        if len(binding.name.strip("_")) == 1:
            context.add(
                binding.line,
                binding.column,
                "PY-ONE-LETTER-NAME",
                PROFILE_PYTHON,
                _SECTION_NAMING,
                "error",
                f"{binding.kind} `{binding.name}` が1文字。意味の分かる語にする（値を捨てる場合だけ `_` を使える）。",
            )
            continue

        # A dunder method's parameters are positional slots of a protocol such
        # as `__exit__(exc_type, exc_value, traceback)`; the protocol's own
        # documentation names them, so they are not the author's abbreviations.
        if binding.is_protocol_parameter:
            continue

        words = _name_words(binding.name)
        decided = [word for word in words if word in _PROFILE_ABBREVIATIONS]
        if decided:
            replacements = ", ".join(f"`{word}`→`{_PROFILE_ABBREVIATIONS[word]}`" for word in decided)
            context.add(
                binding.line,
                binding.column,
                "PY-ABBREVIATED-NAME",
                PROFILE_PYTHON,
                _SECTION_NAMING,
                "error",
                f"{binding.kind} `{binding.name}` に省略語がある。{replacements} のように完全な語にする。",
            )
            continue

        likely = [word for word in words if word in _LIKELY_ABBREVIATIONS]
        if likely:
            replacements = ", ".join(f"`{word}`→`{_LIKELY_ABBREVIATIONS[word]}`" for word in likely)
            context.add(
                binding.line,
                binding.column,
                "PY-ABBREVIATED-NAME-LIKELY",
                PROFILE_PYTHON,
                _SECTION_NAMING,
                "warn",
                f"{binding.kind} `{binding.name}` は省略語を含む可能性がある（{replacements}）。"
                "外部が決めた名前でなければ完全な語にする。",
            )


def check_python_bare_except(context: FileContext) -> None:
    """python 10: every `except` names the exceptions it catches."""
    for node in context.python.nodes:
        if isinstance(node, ast.ExceptHandler) and node.type is None:
            line_no, column = _node_start(context, node)
            context.add(
                line_no,
                column + 1,
                "PY-BARE-EXCEPT",
                PROFILE_PYTHON,
                "10. 例外とログ",
                "error",
                "引数なしの `except:` を使わない。捕捉する例外型を明示する。",
            )


def check_python_wildcard_import(context: FileContext) -> None:
    """python 4: no `from x import *`."""
    for node in context.python.nodes:
        if isinstance(node, ast.ImportFrom) and any(imported.name == "*" for imported in node.names):
            line_no, column = _node_start(context, node)
            context.add(
                line_no,
                column + 1,
                "PY-WILDCARD-IMPORT",
                PROFILE_PYTHON,
                "4. import",
                "error",
                "ワイルドカードimport（`from x import *`）を使わない。使う名前を列挙する。",
            )


def check_python_annotations(context: FileContext) -> None:
    """python 5: every parameter and every return value is annotated."""
    for node in context.python.nodes:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue

        positional = [*node.args.posonlyargs, *node.args.args]
        receiver = (positional[0] if positional and positional[0].arg in _RECEIVER_NAMES else None)
        for argument in _all_arguments(node.args):
            if argument is receiver or argument.annotation is not None:
                continue
            line_no, column = _node_start(context, argument)
            context.add(
                line_no,
                column + 1,
                "PY-MISSING-ANNOTATION",
                PROFILE_PYTHON,
                "5. 型注釈",
                "error",
                f"`{node.name}` の引数 `{argument.arg}` に型注釈が無い。",
            )

        if node.returns is None:
            context.add(
                node.lineno,
                _column_of(context, node.lineno, rf"\bdef\s+({re.escape(node.name)})\b"),
                "PY-MISSING-ANNOTATION",
                PROFILE_PYTHON,
                "5. 型注釈",
                "error",
                f"`{node.name}` に戻り値の型注釈が無い。戻り値が無い場合も `-> None` を書く。",
            )


def check_python_legacy_typing(context: FileContext) -> None:
    """python 5: `X | None` and `list[str]`, not `Optional[X]` and `List[str]`.

    The profile exempts projects whose requires-python admits a version that
    cannot run the new spellings, so the policy comes from the governing
    pyproject.toml rather than from the interpreter running this script.
    """
    source = context.python
    policy = source.typing_policy
    for node in source.nodes:
        typing_name: str | None = None
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            typing_name = source.typing_names.get(node.id)
        elif (
            isinstance(node, ast.Attribute) and
            isinstance(node.value, ast.Name) and
            node.value.id in source.typing_modules
        ):
            typing_name = node.attr

        replacement: str | None = None
        if typing_name in _UNION_SPELLINGS and policy.should_flag_union:
            replacement = _UNION_SPELLINGS[typing_name]
        elif typing_name in _BUILTIN_GENERIC_SPELLINGS and policy.should_flag_builtin_generics:
            replacement = f"{_BUILTIN_GENERIC_SPELLINGS[typing_name]}[...]"
        if replacement is None:
            continue

        line_no, column = _node_start(context, node)
        context.add(
            line_no,
            column + 1,
            "PY-LEGACY-TYPING",
            PROFILE_PYTHON,
            "5. 型注釈",
            "error",
            f"`typing.{typing_name}` を使っている。`{replacement}` と書く。",
        )


def _module_scope_binding_counts(tree: ast.Module) -> Counter:
    """How many times each name is bound in module scope, `global` statements included."""
    nested_scopes = (
        ast.AsyncFunctionDef,
        ast.ClassDef,
        ast.DictComp,
        ast.FunctionDef,
        ast.GeneratorExp,
        ast.Lambda,
        ast.ListComp,
        ast.SetComp,
    )
    counts: Counter = Counter()
    pending = list(ast.iter_child_nodes(tree))
    while pending:
        node = pending.pop()
        if isinstance(node, nested_scopes):
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            counts[node.id] += 1
        pending.extend(ast.iter_child_nodes(node))

    # A function that declares a name `global` assigns it, so it is not a constant.
    for node in ast.walk(tree):
        if isinstance(node, ast.Global):
            counts.update(node.names)
    return counts


def _is_final_annotation(source: PythonSource, annotation: ast.AST) -> bool:
    """Whether an annotation is `Final` or `Final[...]`."""
    target = (annotation.value if isinstance(annotation, ast.Subscript) else annotation)
    return _resolves_to_typing(source, target, "Final")


def check_python_final_constants(context: FileContext) -> None:
    """python 6: a module-level constant is annotated `Final`.

    A constant is an UPPER_SNAKE name bound exactly once, directly in the
    module body. A name assigned in a branch or reassigned anywhere is not one,
    and `Final` could not be written on it anyway.
    """
    source = context.python
    if source.is_stub:
        return

    binding_counts = _module_scope_binding_counts(source.tree)
    for statement in source.tree.body:
        targets: list[ast.AST] = []
        if isinstance(statement, ast.Assign):
            targets = list(statement.targets)
        elif (
            isinstance(statement, ast.AnnAssign) and
            statement.value is not None and
            not _is_final_annotation(source, statement.annotation)
        ):
            targets = [statement.target]
        if not targets or _called_name(statement.value) in _TYPE_FACTORY_NAMES:
            continue

        for target in targets:
            if not isinstance(target, ast.Name):
                continue
            if not _CONSTANT_NAME_RE.match(target.id) or binding_counts[target.id] != 1:
                continue
            line_no, column = _node_start(context, target)
            context.add(
                line_no,
                column + 1,
                "PY-CONSTANT-FINAL",
                PROFILE_PYTHON,
                "6. 不変性",
                "error",
                f"モジュールレベルの定数 `{target.id}` に `typing.Final` が無い。`{target.id}: Final = ...` と書く。",
            )


def _is_inside_formatted_string(source: PythonSource, node: ast.AST) -> bool:
    """Whether a node sits in an f-string's replacement field."""
    ancestor = source.parents.get(node)
    while ancestor is not None:
        if type(ancestor).__name__ in ("JoinedStr", "TemplateStr"):
            return True
        ancestor = source.parents.get(ancestor)
    return False


def _opens_call_or_subscript(tokens: list[tokenize.TokenInfo], index: int) -> bool:
    """Whether the bracket at `index` follows an expression, making it a call's own bracket."""
    if index == 0:
        return False

    previous = tokens[index - 1]
    if previous.type == tokenize.NAME:
        return not keyword.iskeyword(previous.string)
    return previous.type == tokenize.STRING or previous.string in (")", "]", "}")


def check_python_conditional_parentheses(context: FileContext) -> None:
    """python 7.3: a conditional expression is wrapped in its own parentheses.

    The bracket directly around the expression decides it. A grouping
    parenthesis passes. A call's, subscript's or literal's bracket that holds
    nothing but the expression is reported as a warning: it does enclose the
    expression, but it is not the parenthesis the profile's examples show.
    Anything else - an assignment's right-hand side, a keyword argument, a
    tuple element, a lambda body - is an error.
    """
    source = context.python
    tokens = source.significant_tokens
    for node in source.nodes:
        if not isinstance(node, ast.IfExp) or _is_inside_formatted_string(source, node):
            continue

        start = _node_start(context, node)
        before_index = bisect.bisect_left(source.significant_starts, start) - 1
        after_index = bisect.bisect_left(source.significant_starts, _node_end(context, node))
        before = (tokens[before_index] if before_index >= 0 else None)
        after = (tokens[after_index] if after_index < len(tokens) else None)
        is_enclosed = (
            before is not None and
            after is not None and
            before.string in _BRACKET_PAIRS and
            after.string == _BRACKET_PAIRS[before.string]
        )
        if is_enclosed and before.string == "(" and not _opens_call_or_subscript(tokens, before_index):
            continue

        if is_enclosed:
            context.add(
                start[0],
                start[1] + 1,
                "PY-TERNARY-PARENS-SHARED",
                PROFILE_PYTHON,
                "7.3 条件演算子",
                "warn",
                "条件演算子を囲む括弧が呼び出し・添字・リテラルの括弧と共用になっている。式全体を専用の括弧で囲む。",
            )
        else:
            context.add(
                start[0],
                start[1] + 1,
                "PY-TERNARY-PARENS",
                PROFILE_PYTHON,
                "7.3 条件演算子",
                "error",
                "条件演算子（`x if c else y`）が括弧で囲まれていない。1行に収まる場合も式全体を括弧で囲む。",
            )


def check_python_indentation(context: FileContext) -> None:
    """python 2: indent with four spaces per level, never with tabs."""
    for line_no, raw in enumerate(context.lines, start=1):
        line = raw.rstrip("\r\n")
        if not line.strip():
            continue

        indent = _INDENT_RE.match(line).group(0)
        # A line that starts inside a triple-quoted string is string content.
        if "\t" not in indent or context.masks[line_no - 1][:1] == "s":
            continue
        context.add(
            line_no,
            1,
            "PY-INDENT-TAB",
            PROFILE_PYTHON,
            "2. インデントと行の長さ",
            "error",
            "行頭インデントにタブがある。スペース4つでインデントする。",
        )

    # Block indentation only; continuation lines inside brackets align freely.
    open_indents = [""]
    for token in context.python.tokens:
        if token.type == tokenize.INDENT:
            outer = open_indents[-1]
            depth_added = len(token.string) - len(outer)
            if "\t" not in token.string and "\t" not in outer and depth_added != 4:
                context.add(
                    token.start[0],
                    1,
                    "PY-INDENT-WIDTH",
                    PROFILE_PYTHON,
                    "2. インデントと行の長さ",
                    "error",
                    f"ブロックのインデントが{depth_added}スペース深くなっている。1段はスペース4つにする。",
                )
            open_indents.append(token.string)
        elif token.type == tokenize.DEDENT and len(open_indents) > 1:
            open_indents.pop()


def _is_docstring_exempt(source: PythonSource, node: ast.AST) -> bool:
    """Whether a function's decorators make a docstring redundant.

    An `@overload` signature and a property's setter or deleter share the
    documentation of the function they belong to.
    """
    for decorator in node.decorator_list:
        if _resolves_to_typing(source, decorator, "overload"):
            return True
        if isinstance(decorator, ast.Attribute) and decorator.attr in ("setter", "deleter"):
            return True
    return False


def check_python_docstrings(context: FileContext) -> None:
    """python 8: modules, classes and public functions and methods carry a docstring.

    Private functions are left to judgement: the profile asks for their
    docstring only when it is needed to understand them.
    """
    source = context.python
    if source.is_stub:
        return

    if source.tree.body and ast.get_docstring(source.tree, clean=False) is None:
        context.add(
            1,
            1,
            "PY-MISSING-DOCSTRING",
            PROFILE_PYTHON,
            "8. コメントとdocstring",
            "error",
            "モジュールに docstring が無い。",
        )

    for node in source.nodes:
        if isinstance(node, ast.ClassDef):
            if ast.get_docstring(node, clean=False) is None:
                context.add(
                    node.lineno,
                    _column_of(context, node.lineno, rf"\bclass\s+({re.escape(node.name)})\b"),
                    "PY-MISSING-DOCSTRING",
                    PROFILE_PYTHON,
                    "8. コメントとdocstring",
                    "error",
                    f"クラス `{node.name}` に docstring が無い。",
                )
            continue

        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.name.startswith("_"):
            continue
        if not isinstance(source.parents.get(node), (ast.Module, ast.ClassDef)):
            continue
        if _is_docstring_exempt(source, node) or ast.get_docstring(node, clean=False) is not None:
            continue
        context.add(
            node.lineno,
            _column_of(context, node.lineno, rf"\bdef\s+({re.escape(node.name)})\b"),
            "PY-MISSING-DOCSTRING",
            PROFILE_PYTHON,
            "8. コメントとdocstring",
            "error",
            f"公開関数 `{node.name}` に docstring が無い。",
        )


def minimum_python_minor(specifier: str) -> int | None:
    """Lowest Python 3 minor version a requires-python specifier admits.

    Returns None when no clause sets a lower bound, such as `<4`: the project
    then admits versions too old for the new spellings.
    """
    floors: list[int] = []
    for clause in specifier.split(","):
        match = _LOWER_BOUND_RE.match(clause)
        if match is not None:
            floors.append(int(match.group(1) or 0))
    return (max(floors) if floors else None)


def typing_policy_for(specifier: str | None) -> TypingPolicy:
    """The legacy `typing` spellings a requires-python lets us report.

    No declaration at all means the profile's default applies in full.
    """
    if specifier is None:
        return TypingPolicy(should_flag_union=True, should_flag_builtin_generics=True)

    minimum = minimum_python_minor(specifier)
    if minimum is None:
        return TypingPolicy(should_flag_union=False, should_flag_builtin_generics=False)
    return TypingPolicy(should_flag_union=minimum >= 10, should_flag_builtin_generics=minimum >= 9)


def _read_requires_python(pyproject: Path) -> str | None:
    """The `[project] requires-python` value of a pyproject.toml, or None when it has none."""
    try:
        text = pyproject.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None

    if tomllib is not None:
        try:
            project_table = tomllib.loads(text).get("project", {})
        except tomllib.TOMLDecodeError:
            project_table = None
        if isinstance(project_table, dict):
            value = project_table.get("requires-python")
            return (value if isinstance(value, str) else None)

    match = _REQUIRES_PYTHON_RE.search(text)
    return (match.group(1) if match is not None else None)


class PythonFloorResolver:
    """Finds the requires-python that governs each Python file, once per directory."""

    def __init__(self, project_root: Path) -> None:
        """Search upward from each file, stopping at `project_root`."""
        # Directory the upward search does not go above.
        self._project_root = project_root

        # Governing pyproject.toml and specifier of every directory resolved so far.
        self._by_directory: dict[Path, tuple[Path, str] | None] = {}

    def declaration_for(self, path: Path) -> tuple[Path, str] | None:
        """The nearest pyproject.toml declaring requires-python, with its value."""
        visited: list[Path] = []
        declaration: tuple[Path, str] | None = None
        for directory in (path.parent, *path.parent.parents):
            if directory in self._by_directory:
                declaration = self._by_directory[directory]
                break

            visited.append(directory)
            pyproject = directory / "pyproject.toml"
            specifier = (_read_requires_python(pyproject) if pyproject.is_file() else None)
            if specifier is not None:
                declaration = (pyproject, specifier)
                break
            if directory == self._project_root:
                break

        for directory in visited:
            self._by_directory[directory] = declaration
        return declaration


# --------------------------------------------------------------------------
# Verse checks (the verse profile)
# --------------------------------------------------------------------------

_VERSE_SECTION_NAMING: Final = "2. 命名"
_VERSE_SECTION_FORMAT: Final = "3. 書式"
_VERSE_SECTION_API: Final = "6. アクセスとAPI"
_VERSE_SECTION_FAILURE: Final = "7. Failure Context"
_VERSE_SECTION_USING: Final = "9. using"


@dataclass(frozen=True)
class VerseInterpolation:
    """The code between the braces of one string interpolation."""

    # One-based line number of the interpolation.
    line_number: int

    # Zero-based column of the first character after `{`.
    start: int

    # Zero-based column of the closing `}`.
    end: int


def build_verse_masks(lines: list[str]) -> tuple[list[str], list[VerseInterpolation]]:
    """Classify every character of a Verse file as code, comment or string body.

    `#` comments run to the end of the line, `<#>` starts an indented comment
    whose first line is all this script reads as comment, and `<# ... #>`
    comments nest and may span lines. A string ends at the end of its line.
    The code inside the `{}` of a string is marked as code and is also returned
    on its own, because what it may contain is a rule of its own.
    """
    masks: list[str] = []
    interpolations: list[VerseInterpolation] = []
    block_depth = 0
    for line_number, raw in enumerate(lines, start=1):
        line = raw.rstrip("\r\n")
        cells = ["c"] * len(line)
        is_in_string = False
        # Brace depth inside the current interpolation; 0 outside one.
        interpolation_depth = 0
        interpolation_start = 0
        index = 0
        while index < len(line):
            character = line[index]
            following = (line[index + 1] if index + 1 < len(line) else "")
            if block_depth > 0:
                cells[index] = "/"
                if character == "<" and following == "#":
                    block_depth += 1
                    cells[index + 1] = "/"
                    index += 2
                    continue
                if character == "#" and following == ">":
                    block_depth -= 1
                    cells[index + 1] = "/"
                    index += 2
                    continue
                index += 1
                continue

            if is_in_string and interpolation_depth == 0:
                cells[index] = "s"
                if character == "\\":
                    if following:
                        cells[index + 1] = "s"
                    index += 2
                    continue
                if character == "{":
                    interpolation_depth = 1
                    interpolation_start = index + 1
                elif character == '"':
                    is_in_string = False
                index += 1
                continue

            if line.startswith("<#>", index) or (character == "#" and following != ">"):
                for rest in range(index, len(line)):
                    cells[rest] = "/"
                break
            if character == "<" and following == "#":
                block_depth += 1
                cells[index] = "/"
                cells[index + 1] = "/"
                index += 2
                continue

            if interpolation_depth > 0:
                if character == "{":
                    interpolation_depth += 1
                elif character == "}":
                    interpolation_depth -= 1
                    if interpolation_depth == 0:
                        interpolations.append(VerseInterpolation(line_number, interpolation_start, index))
                        cells[index] = "s"
            elif character == '"':
                is_in_string = True
                cells[index] = "s"
            index += 1
        masks.append("".join(cells))
    return masks, interpolations


def verse_code_view(line: str, mask: str) -> str:
    """The line with comments blanked out and string bodies replaced by `x`.

    Strings stay non-blank so that `Print("Text")` does not read as a
    parenthesis with spaces inside it.
    """
    view: list[str] = []
    for character, symbol in zip(line, mask):
        if symbol == "c":
            view.append(character)
        elif symbol == "s":
            view.append("x")
        else:
            view.append(" ")
    return "".join(view).rstrip()


def verse_code_lines(context: FileContext) -> Iterator[tuple[int, str]]:
    """(line number, code view) for every line that holds Verse code."""
    for line_number, raw in enumerate(context.lines, start=1):
        code = verse_code_view(raw.rstrip("\r\n"), context.masks[line_number - 1])
        if code.strip():
            yield line_number, code


def check_verse_indentation(context: FileContext) -> None:
    """verse 3: indent with four spaces per level, never with tabs."""
    for line_number, raw in enumerate(context.lines, start=1):
        line = raw.rstrip("\r\n")
        if not line.strip():
            continue

        indent = _INDENT_RE.match(line).group(0)
        mask = context.masks[line_number - 1]
        # Comment lines inside `<# ... #>` are free text.
        is_code_line = (len(indent) < len(mask) and mask[len(indent)] == "c")
        if "\t" in indent:
            context.add(
                line_number,
                1,
                "VERSE-INDENT-TAB",
                PROFILE_VERSE,
                _VERSE_SECTION_FORMAT,
                "error",
                "行頭インデントにタブがある。スペース4つでインデントする。",
            )
        elif is_code_line and len(indent) % TAB_WIDTH != 0:
            context.add(
                line_number,
                1,
                "VERSE-INDENT-WIDTH",
                PROFILE_VERSE,
                _VERSE_SECTION_FORMAT,
                "warn",
                f"インデントが{len(indent)}文字で、4の倍数ではない。継続行でなければスペース4つ単位にする。",
            )


_VERSE_TYPE_DEFINITION_RE: Final = re.compile(
    r"^\s*(?P<name>[A-Za-z_]\w*)(?:<[^<>]*>)*(?:\([^()]*\))?\s*:=\s*"
    r"(?P<kind>class|struct|enum|interface)\b(?P<rest>.*)$"
)
_VERSE_LOWER_SNAKE_RE: Final = re.compile(r"^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$")
_VERSE_TYPE_DECORATION_RE: Final = re.compile(r"_(?:type|class|t)$")
_VERSE_EMPTY_CLASS_PARENS_RE: Final = re.compile(r"\bclass(?:<[^<>]*>)*\(\s*\)")


def check_verse_type_names(context: FileContext) -> None:
    """verse 2-3: type names are lower_snake_case, undecorated, and `class:` has no empty parentheses."""
    for line_number, code in verse_code_lines(context):
        empty_parentheses = _VERSE_EMPTY_CLASS_PARENS_RE.search(code)
        if empty_parentheses is not None:
            context.add(
                line_number,
                empty_parentheses.start() + 1,
                "VERSE-CLASS-EMPTY-PARENS",
                PROFILE_VERSE,
                _VERSE_SECTION_FORMAT,
                "error",
                "継承しないクラスに空の括弧がある。`class():`ではなく`class:`と書く。",
            )

        definition = _VERSE_TYPE_DEFINITION_RE.match(code)
        if definition is None:
            continue
        name = definition.group("name")
        column = definition.start("name") + 1
        if not _VERSE_LOWER_SNAKE_RE.match(name):
            context.add(
                line_number,
                column,
                "VERSE-TYPE-CASE",
                PROFILE_VERSE,
                _VERSE_SECTION_NAMING,
                "error",
                f"型`{name}`が lower_snake_case ではない。型の名前は lower_snake_case にする。",
            )
        elif _VERSE_TYPE_DECORATION_RE.search(name):
            context.add(
                line_number,
                column,
                "VERSE-TYPE-SUFFIX",
                PROFILE_VERSE,
                _VERSE_SECTION_NAMING,
                "error",
                f"型`{name}`が`_type` / `_class` / `_t`で終わる。型であることを繰り返す接尾辞を外す。",
            )


_VERSE_FUNCTION_DEFINITION_RE: Final = re.compile(
    r"^\s*(?:\([^()]*\)\.)?(?P<name>[A-Za-z_]\w*)(?:<[^<>]*>)*"
    r"\((?P<parameters>.*)\)(?P<effects>(?:<\w+>)*)\s*(?::=|:[^=]*?[^<>=!:]=)(?![=>])"
)
_VERSE_DATA_DEFINITION_RE: Final = re.compile(
    r"^\s*(?:var\s+)?(?P<name>[A-Za-z_]\w*)(?:<[^<>]*>)*(?::(?=[\w\[?(])|\s*:=)"
)
_VERSE_KEYWORDS: Final = frozenset({
    "block",
    "branch",
    "case",
    "defer",
    "do",
    "else",
    "for",
    "if",
    "loop",
    "option",
    "race",
    "rush",
    "set",
    "spawn",
    "sync",
    "then",
    "var",
})


def check_verse_member_names(context: FileContext) -> None:
    """verse 2: functions, fields and locals are PascalCase, and `<suspends>` functions take no `Async` suffix."""
    for line_number, code in verse_code_lines(context):
        if _VERSE_TYPE_DEFINITION_RE.match(code):
            continue

        function = _VERSE_FUNCTION_DEFINITION_RE.match(code)
        if function is not None and function.group("name") not in _VERSE_KEYWORDS:
            name = function.group("name")
            column = function.start("name") + 1
            if "<suspends>" in function.group("effects") and name.endswith("Async"):
                context.add(
                    line_number,
                    column,
                    "VERSE-ASYNC-SUFFIX",
                    PROFILE_VERSE,
                    _VERSE_SECTION_NAMING,
                    "error",
                    f"`<suspends>`の関数`{name}`に`Async`が付いている。接尾辞を外す（待つ意味なら`Await`で始める）。",
                )
            if not name[0].isupper():
                context.add(
                    line_number,
                    column,
                    "VERSE-FUNCTION-CASE",
                    PROFILE_VERSE,
                    _VERSE_SECTION_NAMING,
                    "warn",
                    f"関数`{name}`が PascalCase ではない。型以外の識別子は PascalCase にする。",
                )
            continue

        data = _VERSE_DATA_DEFINITION_RE.match(code)
        if data is None or data.group("name") in _VERSE_KEYWORDS:
            continue
        name = data.group("name")
        if not name[0].isupper() and name != "_":
            context.add(
                line_number,
                data.start("name") + 1,
                "VERSE-NAME-CASE",
                PROFILE_VERSE,
                _VERSE_SECTION_NAMING,
                "warn",
                f"`{name}`が PascalCase ではない。フィールド・変数・定数は PascalCase にする。",
            )


_VERSE_COMMA_WITHOUT_SPACE_RE: Final = re.compile(r",(?=\S)")
_VERSE_SPACE_BEFORE_COMMA_RE: Final = re.compile(r"(?<=\S)\s+,")
_VERSE_SPACE_AFTER_OPEN_RE: Final = re.compile(r"\(\s+(?=\S)")
_VERSE_SPACE_BEFORE_CLOSE_RE: Final = re.compile(r"(?<=[^\s(])\s+\)")
_VERSE_DOT_SPACE_RE: Final = re.compile(r"(?<=[A-Za-z_)\]])\.\s+(?=\S)")


def _verse_assignment_columns(code: str) -> Iterator[int]:
    """Zero-based columns of `=` and `:=` that lack a space on either side."""
    for index, character in enumerate(code):
        if character != "=":
            continue
        previous = (code[index - 1] if index > 0 else "")
        following = (code[index + 1] if index + 1 < len(code) else "")
        if following in ("=", ">") or previous in ("<", ">", "!", "="):
            continue
        # `:=` and the compound assignments (`+=`, `*=`, ...) are one operator.
        operator_start = (index - 1 if previous in (":", "+", "-", "*", "/") else index)
        before = (code[operator_start - 1] if operator_start > 0 else " ")
        if before != " " or following not in (" ", ""):
            yield operator_start


def check_verse_spacing(context: FileContext) -> None:
    """verse 3: spaces around `=` and `:=`, after commas, none inside parentheses, no dot-space."""
    for line_number, code in verse_code_lines(context):
        for column in _verse_assignment_columns(code):
            context.add(
                line_number,
                column + 1,
                "VERSE-ASSIGN-SPACE",
                PROFILE_VERSE,
                _VERSE_SECTION_FORMAT,
                "error",
                "`=` / `:=`の前後に空白が無い。前後に空白を1つ入れる（型の注釈`Name:type`のコロンには入れない）。",
            )

        for pattern in (_VERSE_COMMA_WITHOUT_SPACE_RE, _VERSE_SPACE_BEFORE_COMMA_RE):
            for match in pattern.finditer(code):
                context.add(
                    line_number,
                    match.start() + 1,
                    "VERSE-COMMA-SPACE",
                    PROFILE_VERSE,
                    _VERSE_SECTION_FORMAT,
                    "error",
                    "カンマの前に空白がある、または後に空白が無い。`A, B`の形にする。",
                )

        for pattern in (_VERSE_SPACE_AFTER_OPEN_RE, _VERSE_SPACE_BEFORE_CLOSE_RE):
            for match in pattern.finditer(code):
                context.add(
                    line_number,
                    match.start() + 1,
                    "VERSE-PAREN-SPACE",
                    PROFILE_VERSE,
                    _VERSE_SECTION_FORMAT,
                    "error",
                    "括弧の内側に空白がある。`(A, B)`の形にする。",
                )

        for match in _VERSE_DOT_SPACE_RE.finditer(code):
            context.add(
                line_number,
                match.start() + 1,
                "VERSE-DOT-SPACE",
                PROFILE_VERSE,
                _VERSE_SECTION_FORMAT,
                "warn",
                "`.`の後に空白がある。ドット・スペース記法を使わない。",
            )


_VERSE_ATTRIBUTE_SAME_LINE_RE: Final = re.compile(r"^\s*@\w+(?:\{[^{}]*\})?\s+(?=[A-Za-z_(])")


def check_verse_attribute_lines(context: FileContext) -> None:
    """verse 3: an attribute sits on its own line above the declaration."""
    for line_number, code in verse_code_lines(context):
        attribute = _VERSE_ATTRIBUTE_SAME_LINE_RE.match(code)
        if attribute is None:
            continue
        context.add(
            line_number,
            attribute.end() + 1,
            "VERSE-ATTRIBUTE-LINE",
            PROFILE_VERSE,
            _VERSE_SECTION_FORMAT,
            "error",
            "属性と宣言が同じ行にある。属性は宣言の上の行に置く。",
        )


_VERSE_USING_RE: Final = re.compile(r"^using\s*\{\s*(?P<path>[^{}]*?)\s*\}")
_VERSE_GROUP_LABELS: Final = (
    "/Verse.org/",
    "/UnrealEngine.com/",
    "/Fortnite.com/",
    "その他のEpicのドメイン",
    "外部のモジュール",
    "自プロジェクトのモジュール",
)
_VERSE_PROJECT_PATHS: Final[dict[Path, tuple[str, ...]]] = {}
_VERSE_PATH_RE: Final = re.compile(r'"VersePath"\s*:\s*"(?P<path>[^"]+)"')


def verse_project_paths(source: Path) -> tuple[str, ...]:
    """Module roots of the project that holds `source`, read from its `.uplugin` files.

    A UEFN project keeps the root in the `VersePath` of a `.uplugin` next to
    the `.uefnproject`. The result is cached per project directory.
    """
    for directory in source.parents:
        if not any(directory.glob("*.uefnproject")) and not any(directory.glob("*.uplugin")):
            continue
        if directory not in _VERSE_PROJECT_PATHS:
            roots: list[str] = []
            for plugin in sorted(directory.glob("*.uplugin")):
                try:
                    text = plugin.read_text(encoding="utf-8-sig", errors="replace")
                except OSError:
                    continue
                roots.extend(match.group("path").rstrip("/") for match in _VERSE_PATH_RE.finditer(text))
            _VERSE_PROJECT_PATHS[directory] = tuple(roots)
        return _VERSE_PROJECT_PATHS[directory]
    return ()


def verse_using_group(module_path: str, project_paths: tuple[str, ...]) -> int:
    """Zero-based group of one `using` path in the order the verse profile lists in section 9."""
    if not module_path.startswith("/"):
        return 5
    if any(module_path == root or module_path.startswith(root + "/") for root in project_paths):
        return 5
    # A project that is not published lives below this placeholder domain.
    if module_path.startswith("/invaliddomain/"):
        return 5
    domain = module_path.split("/")[1].casefold()
    if domain == "verse.org":
        return 0
    if domain == "unrealengine.com":
        return 1
    if domain == "fortnite.com":
        return 2
    if "epicgames" in domain:
        return 3
    return 4


def check_verse_using_order(context: FileContext) -> None:
    """verse 9: usings are grouped by origin, groups are separated by one blank line, paths ascend in a group."""
    project_paths = verse_project_paths(context.path)
    # (line number, path, group) of the using above the current one.
    previous: tuple[int, str, int] | None = None
    for line_number, raw in enumerate(context.lines, start=1):
        code = verse_code_view(raw.rstrip("\r\n"), context.masks[line_number - 1])
        using = _VERSE_USING_RE.match(code)
        if using is None:
            continue
        module_path = using.group("path")
        group = verse_using_group(module_path, project_paths)
        if previous is not None:
            previous_line, previous_path, previous_group = previous
            between = context.lines[previous_line:line_number - 1]
            has_blank = any(not text.strip() for text in between)
            if group < previous_group:
                context.add(
                    line_number,
                    1,
                    "VERSE-USING-GROUP-ORDER",
                    PROFILE_VERSE,
                    _VERSE_SECTION_USING,
                    "error",
                    f"`{module_path}`（{_VERSE_GROUP_LABELS[group]}）が"
                    f"`{previous_path}`（{_VERSE_GROUP_LABELS[previous_group]}）の後にある。グループの順に並べる。",
                )
            elif group == previous_group and module_path.casefold() < previous_path.casefold():
                context.add(
                    line_number,
                    1,
                    "VERSE-USING-SORT",
                    PROFILE_VERSE,
                    _VERSE_SECTION_USING,
                    "error",
                    f"`{module_path}`が`{previous_path}`の後にある。グループの中は完全なパスの昇順に並べる。",
                )

            if group != previous_group and not has_blank:
                context.add(
                    line_number,
                    1,
                    "VERSE-USING-GROUP-BLANK",
                    PROFILE_VERSE,
                    _VERSE_SECTION_USING,
                    "error",
                    "グループの境目に空行が無い。空でないグループの間に空行を1行置く。",
                )
            elif group == previous_group and has_blank:
                context.add(
                    line_number,
                    1,
                    "VERSE-USING-GROUP-BLANK",
                    PROFILE_VERSE,
                    _VERSE_SECTION_USING,
                    "error",
                    "同じグループの`using`の間に空行がある。グループの中に空行を入れない。",
                )
        previous = (line_number, module_path, group)


_VERSE_FAILABLE_IN_INTERPOLATION_RE: Final = re.compile(r"[\w)\]]\s*\[|\w\?")


def check_verse_interpolation_failure(context: FileContext) -> None:
    """verse 7: no failable expression inside a string interpolation."""
    for interpolation in context.verse_interpolations:
        line = context.lines[interpolation.line_number - 1]
        expression = line[interpolation.start:interpolation.end]
        failable = _VERSE_FAILABLE_IN_INTERPOLATION_RE.search(expression)
        if failable is None:
            continue
        context.add(
            interpolation.line_number,
            interpolation.start + failable.start() + 1,
            "VERSE-INTERP-FAILABLE",
            PROFILE_VERSE,
            _VERSE_SECTION_FAILURE,
            "error",
            "文字列補間の中で失敗しうる式（`[]`の呼び出し・添字、`?`）を評価している。"
            "先にFailure Contextで値を束縛してから補間する。",
        )


_VERSE_OR_DEFAULT_RE: Final = re.compile(r"\bor\s+(?:-?\d+(?:\.\d+)?|false|x+)\s*\)?\s*$")
_VERSE_SENTINEL_RE: Final = re.compile(r"^\s*(?:return\s+)?-1\s*$")


def _has_comment_near(context: FileContext, line_number: int) -> bool:
    """Whether the line or the nearest non-blank line above it holds a comment."""
    if "/" in context.masks[line_number - 1]:
        return True
    for index in range(line_number - 2, -1, -1):
        if context.lines[index].strip():
            return "/" in context.masks[index]
    return False


def check_verse_failure_defaults(context: FileContext) -> None:
    """verse 6-7: a literal fallback after `or` states why, and -1 does not stand in for failure."""
    for line_number, code in verse_code_lines(context):
        fallback = _VERSE_OR_DEFAULT_RE.search(code)
        if fallback is not None and not _has_comment_near(context, line_number):
            context.add(
                line_number,
                fallback.start() + 1,
                "VERSE-OR-DEFAULT-REASON",
                PROFILE_VERSE,
                _VERSE_SECTION_FAILURE,
                "warn",
                "`or`の右辺が固定値で、理由のコメントが無い。左辺が失敗しない理由か、既定値で隠してよい理由を書く。",
            )

        sentinel = _VERSE_SENTINEL_RE.match(code)
        if sentinel is not None:
            context.add(
                line_number,
                sentinel.end(),
                "VERSE-SENTINEL",
                PROFILE_VERSE,
                _VERSE_SECTION_API,
                "warn",
                "`-1`を返している。番兵値で失敗を表さず、`<decides>` / `option` / `logic`を検討する。",
            )


# Every entry carries the rule ids its check can emit. The inventory is printed
# on every run, including clean ones: a reader who was probing for a rule that
# does not exist here has to be able to see that from the output rather than
# infer "no finding" as "no violation". A check that grows a new rule id and
# forgets to list it here is caught by the self-test at the bottom of this
# table.
CHECKS: list[tuple[str, object, tuple[str, ...]]] = [
    (PROFILE_CPP, check_indentation, ("CPP-INDENT-MIXED", "CPP-INDENT-SPACE")),
    (PROFILE_CPP, check_operator_spacing, ("CPP-OPERATOR-SPACE",)),
    (PROFILE_CPP, check_template_spacing, ("CPP-TEMPLATE-SPACE",)),
    (PROFILE_COMMON, check_line_width, ("COMMON-LINE-WIDTH",)),
    (PROFILE_COMMON, check_doc_references, ("COMMON-DOC-REF",)),
    (PROFILE_UNREAL, check_assignment_alignment, ("UE-ASSIGN-ALIGN",)),
    (PROFILE_UNREAL, check_anonymous_namespace, ("UE-ANON-NAMESPACE",)),
    (PROFILE_UNREAL, check_static_free_function, ("UE-STATIC-FREE-FN",)),
    (PROFILE_UNREAL, check_braces_required, ("UE-BRACE-REQUIRED",)),
    (PROFILE_CPP, check_consecutive_if_blocks, ("CPP-IF-BLANK-LINE",)),
    (PROFILE_UNREAL, check_prefix_increment, ("UE-PREFIX-INCREMENT",)),
    (PROFILE_UNREAL, check_comparison_parentheses, ("UE-COMPARE-PARENS",)),
    (PROFILE_UNREAL, check_final_keyword, ("UE-FINAL",)),
    (PROFILE_UNREAL, check_single_line_macros, ("UE-MACRO-SINGLE-LINE",)),
    (PROFILE_UNREAL, check_nsloctext, ("UE-NSLOCTEXT",)),
    (PROFILE_UNREAL, check_c_style_cast, ("UE-C-CAST",)),
    (PROFILE_UNREAL, check_json_key_case, ("UE-JSON-CAMEL",)),
    (PROFILE_UNREAL, check_json_key_literal, ("UE-JSON-LITERAL",)),
    (PROFILE_UNREAL, check_runtest_unused_parameter, ("UE-RUNTEST-UNUSED-PARAM",)),
    (PROFILE_UNREAL, check_type_word_names, ("UE-TYPE-WORD-NAME",)),
    (PROFILE_UNREAL, check_object_validity_tests, ("UE-ISVALID",)),
    (PROFILE_CPP, check_access_specifier_first, ("CPP-ACCESS-FIRST",)),
    (PROFILE_CPP, check_type_comment_multiline, ("CPP-TYPE-COMMENT-ONE-LINE",)),
    (PROFILE_PYTHON, check_python_indentation, ("PY-INDENT-TAB", "PY-INDENT-WIDTH")),
    (
        PROFILE_PYTHON,
        check_python_names,
        ("PY-ONE-LETTER-NAME", "PY-ABBREVIATED-NAME", "PY-ABBREVIATED-NAME-LIKELY"),
    ),
    (PROFILE_PYTHON, check_python_wildcard_import, ("PY-WILDCARD-IMPORT",)),
    (PROFILE_PYTHON, check_python_annotations, ("PY-MISSING-ANNOTATION",)),
    (PROFILE_PYTHON, check_python_legacy_typing, ("PY-LEGACY-TYPING",)),
    (PROFILE_PYTHON, check_python_final_constants, ("PY-CONSTANT-FINAL",)),
    (
        PROFILE_PYTHON,
        check_python_conditional_parentheses,
        ("PY-TERNARY-PARENS", "PY-TERNARY-PARENS-SHARED"),
    ),
    (PROFILE_PYTHON, check_python_docstrings, ("PY-MISSING-DOCSTRING",)),
    (PROFILE_PYTHON, check_python_bare_except, ("PY-BARE-EXCEPT",)),
    (PROFILE_UNREAL_BUILD, check_build_copyright, ("UBR-COPYRIGHT",)),
    (
        PROFILE_UNREAL_BUILD,
        check_build_template_remnants,
        ("UBR-TEMPLATE-COMMENT", "UBR-TEMPLATE-CODE"),
    ),
    (PROFILE_UNREAL_BUILD, check_build_empty_arrays, ("UBR-DEPS-EMPTY",)),
    (
        PROFILE_UNREAL_BUILD,
        check_build_dependency_groups,
        ("UBR-DEPS-GROUP-ORDER", "UBR-DEPS-GROUP-BLANK"),
    ),
    (PROFILE_VERSE, check_verse_indentation, ("VERSE-INDENT-TAB", "VERSE-INDENT-WIDTH")),
    (PROFILE_VERSE, check_verse_type_names, ("VERSE-CLASS-EMPTY-PARENS", "VERSE-TYPE-CASE", "VERSE-TYPE-SUFFIX")),
    (PROFILE_VERSE, check_verse_member_names, ("VERSE-ASYNC-SUFFIX", "VERSE-FUNCTION-CASE", "VERSE-NAME-CASE")),
    (
        PROFILE_VERSE,
        check_verse_spacing,
        ("VERSE-ASSIGN-SPACE", "VERSE-COMMA-SPACE", "VERSE-PAREN-SPACE", "VERSE-DOT-SPACE"),
    ),
    (PROFILE_VERSE, check_verse_attribute_lines, ("VERSE-ATTRIBUTE-LINE",)),
    (
        PROFILE_VERSE,
        check_verse_using_order,
        ("VERSE-USING-GROUP-ORDER", "VERSE-USING-SORT", "VERSE-USING-GROUP-BLANK"),
    ),
    (PROFILE_VERSE, check_verse_interpolation_failure, ("VERSE-INTERP-FAILABLE",)),
    (PROFILE_VERSE, check_verse_failure_defaults, ("VERSE-OR-DEFAULT-REASON", "VERSE-SENTINEL")),
]

# Rules no check here decides. They are printed on every run next to the rule
# inventory: member comments passed a clean run twice in one feature and were
# found only when the reviewer read the code, because "0 findings" was read as
# covering them.
JUDGEMENT_ONLY_RULES: list[tuple[str, str]] = [
    (PROFILE_CPP, "§1-2 型の分類と宣言順"),
    (PROFILE_CPP, "§10 ヘッダーとソースの対応"),
    (PROFILE_CPP, "§11 初期化"),
    (PROFILE_CPP, "§20 コメント形式（メンバー変数の説明コメントを含む）"),
    (PROFILE_CPP, "§21 未使用引数（RunTest 以外）"),
    (PROFILE_UNREAL, "§7-8 include順"),
    (PROFILE_UNREAL, "§9 コメント"),
    (
        PROFILE_UNREAL,
        "§10 命名（In / Out の使い分け・単位・省略語・range-for の要素名・~Ptr / ~Ref。"
        "UE-TYPE-WORD-NAME が見るのは型名の最後の1語だけの名前のみ）",
    ),
    (
        PROFILE_UNREAL,
        "§19 UObject の判定（UE-ISVALID が見るのは自ファイルと対のヘッダーで宣言したポインタのみ。"
        "他オブジェクト越しのメンバー・エンジンが宣言したメンバーは判読）、GC・所有権",
    ),
    (PROFILE_PYTHON, "§3 真偽値の接頭辞・型名と同名のローカル変数・パッケージ名の複数形"),
    (PROFILE_PYTHON, "§3 省略語（PY-ABBREVIATED-NAME* が知らない語）"),
    (PROFILE_PYTHON, "§4 import の3群の分け方・関数内 import の理由"),
    (PROFILE_PYTHON, "§5 ローカル変数の型注釈"),
    (PROFILE_PYTHON, "§6 frozen dataclass・引数への再代入・tuple"),
    (PROFILE_PYTHON, "§7.1-7.2 引数と条件式の展開、§7.4 空行"),
    (PROFILE_PYTHON, "§8 docstring の形式・private 関数の docstring・メンバー変数のコメント"),
    (PROFILE_PYTHON, "§9 未使用引数"),
    (PROFILE_PYTHON, "§10 except Exception の理由とログ・print の用途"),
    (PROFILE_UNREAL_BUILD, "§3 使っていない using"),
    (PROFILE_UNREAL_BUILD, "§5-10 波括弧・配列の書式・using・記述順・条件付き依存・Target.cs"),
    (
        PROFILE_VERSE,
        "§2 インターフェース・enum・型引数の名前、IsX / OnX / MakeX / CreateX の意味、連番"
        "（VERSE-*-CASE が見るのは定義の行の先頭文字だけ）",
    ),
    (PROFILE_VERSE, "§3 ブロックと{}の使い分け、if / for の条件の数と形、暗黙のreturn、Copyright"),
    (PROFILE_VERSE, "§4 コメント、§5 宣言と初期化"),
    (PROFILE_VERSE, "§6 アクセス指定子の範囲・失敗の表し方（VERSE-SENTINEL が見るのは -1 だけの行のみ）"),
    (PROFILE_VERSE, "§7 Failure Context の置き場所・入れ子・or の妥当性"),
    (PROFILE_VERSE, "§8 Effect"),
    (PROFILE_VERSE, "§9 using を先頭にまとめること・使っていない using、§10 名前の衝突、§11 検証"),
]

# Checks of the C++ and common profiles that a `.Build.cs` or `.Target.cs` also
# gets; the rest read as C++ only. The build-rule profile's own checks run on
# rules files and on nothing else.
CSHARP_SAFE_CHECKS = {
    "check_indentation",
    "check_line_width",
    "check_doc_references",
}

# Checks of other profiles that a Python file also gets. They read only the
# code/comment/string masks, which Python files build from `tokenize`.
PYTHON_SHARED_CHECKS: Final = frozenset({
    "check_line_width",
    "check_doc_references",
})

# Checks of other profiles that a Verse file also gets, through the same masks.
VERSE_SHARED_CHECKS: Final = frozenset({
    "check_line_width",
    "check_doc_references",
})

# Common 3 calls 120 columns a wrapping guideline rather than a limit, so line
# width stays off unless asked for. Left on by default it buries real findings.
OPTIONAL_CHECKS = {"check_line_width"}


# --------------------------------------------------------------------------
# Reach
# --------------------------------------------------------------------------


@dataclass
class ScanReach:
    """What this run looked at, printed whether or not it found anything.

    Each field exists because a run that reported `0` while silently looking at
    the wrong thing was mistaken for a clean result:

    - `paths_normalized`  a path list written by a Python script in text mode
      arrives with `\\r` on the end of every entry; the files then do not exist
      and the run checks nothing.
    - `files_asked` / `files_scoped`  twenty-one files requested, one scoped,
      zero findings - the two numbers are the only way to see it.
    - `untracked_*`  a brand new file is in no diff, so the default mode used
      to skip it entirely: "1460 files in the tree, 0 of them scanned".
    - `rule_ids`  a rule that is not implemented reports nothing, exactly like
      a rule that is implemented and satisfied.
    """

    mode: str
    asked_paths: list[str] = field(default_factory=list)
    paths_normalized: int = 0
    files_asked: int = 0
    files_scoped: int = 0
    skip_reasons: Counter = field(default_factory=Counter)
    untracked_considered: int = 0
    untracked_scoped: int = 0
    profiles: list[str] = field(default_factory=list)
    profile_source: str = ""
    rule_ids: list[str] = field(default_factory=list)
    rules_off_by_default: list[str] = field(default_factory=list)
    rules_inactive_profile: list[str] = field(default_factory=list)
    judgement_only_rules: list[str] = field(default_factory=list)

    # Python files that did not parse, with where and why. They count as
    # skipped (`python-syntax-error`): no rule read them.
    parse_failures: list[dict] = field(default_factory=list)

    # requires-python declarations that decided the legacy `typing` rules,
    # keyed by the pyproject.toml they came from.
    python_requires: dict[str, str] = field(default_factory=dict)

    # Rules of an active profile that did not run because the project lacks
    # their input, such as UBR-COPYRIGHT without a CopyrightNotice. They are
    # kept out of `rule_ids`, so their silence is not read as compliance.
    rules_inactive_project: list[str] = field(default_factory=list)

    # Where UBR-COPYRIGHT took the notice from, or why it did not run; empty
    # when the build-rule profile is not active.
    copyright_notice_source: str = ""

    @property
    def files_skipped(self) -> int:
        return sum(self.skip_reasons.values())

    def measured_nothing(self) -> bool:
        """True when the run was asked for work and scoped none of it.

        `files_asked == 0` is a different situation - nothing changed, nothing
        was requested - and stays a legitimate clean exit.
        """
        return self.files_asked > 0 and self.files_scoped == 0

    def to_dict(self) -> dict:
        return {
            "mode": self.mode,
            "askedPaths": self.asked_paths,
            "askedPathsNormalized": self.paths_normalized,
            "filesAsked": self.files_asked,
            "filesScoped": self.files_scoped,
            "filesSkipped": self.files_skipped,
            "skipReasons": dict(sorted(self.skip_reasons.items())),
            "untrackedFilesConsidered": self.untracked_considered,
            "untrackedFilesScoped": self.untracked_scoped,
            "profiles": self.profiles,
            "profileSource": self.profile_source,
            "rulesImplemented": len(self.rule_ids),
            "ruleIds": self.rule_ids,
            "rulesOffByDefault": self.rules_off_by_default,
            "rulesInactiveForProfile": self.rules_inactive_profile,
            "rulesInactiveForProject": self.rules_inactive_project,
            "copyrightNoticeSource": self.copyright_notice_source,
            "judgementOnlyRules": self.judgement_only_rules,
            "parseFailures": self.parse_failures,
            "pythonRequires": dict(sorted(self.python_requires.items())),
            "measuredNothing": self.measured_nothing(),
        }

    def lines(self) -> list[str]:
        out = [
            "Reach of this scan (a finding count cannot say what was never looked at):",
            f"  mode                         {self.mode}",
            f"  askedPaths                   {len(self.asked_paths)}"
            + (f"  {self.asked_paths}" if self.asked_paths else ""),
            f"  askedPathsNormalized         {self.paths_normalized}"
            "   <- trailing CR/whitespace stripped from the argument before use",
            f"  filesAsked                   {self.files_asked}",
            f"  filesScoped                  {self.files_scoped}"
            "   <- the only files any rule below actually read",
            f"  filesSkipped                 {self.files_skipped}",
        ]
        for reason, count in sorted(self.skip_reasons.items()):
            out.append(f"      {reason:<25}{count}")
        out.append(
            f"  untrackedFilesConsidered     {self.untracked_considered}"
            "   <- new files, absent from every diff"
        )
        out.append(f"  untrackedFilesScoped         {self.untracked_scoped}")
        out.append(
            f"  rulesImplemented             {len(self.rule_ids)}"
            "   <- a rule absent from the list below reports nothing, always"
        )
        out.append(f"      {', '.join(self.rule_ids) if self.rule_ids else '(none)'}")
        if self.rules_off_by_default:
            out.append(
                f"  rulesOffByDefault            {', '.join(self.rules_off_by_default)}"
            )
        if self.rules_inactive_profile:
            out.append(
                f"  rulesInactiveForProfile      {', '.join(self.rules_inactive_profile)}"
            )
        if self.rules_inactive_project:
            out.append(
                f"  rulesInactiveForProject      {', '.join(self.rules_inactive_project)}"
                "   <- the project lacks their input; they did not run"
            )
        if self.copyright_notice_source:
            out.append(f"  copyrightNoticeSource        {self.copyright_notice_source}")
        if self.judgement_only_rules:
            out.append(
                f"  judgementOnlyRules           {len(self.judgement_only_rules)}"
                "   <- no check here; a clean run says nothing about these"
            )
            for rule in self.judgement_only_rules:
                out.append(f"      {rule}")
        if self.parse_failures:
            out.append(
                f"  parseFailures                {len(self.parse_failures)}"
                "   <- did not parse; no rule read these files"
            )
            for failure in self.parse_failures:
                out.append(f"      {failure['path']}:{failure['line']}  {failure['message']}")
        for source_path, specifier in sorted(self.python_requires.items()):
            out.append(f"  pythonRequires               {specifier}  ({source_path})")
        out.append(f"  profiles                     {', '.join(self.profiles) or '(none)'} ({self.profile_source})")
        return out


# --------------------------------------------------------------------------
# Project discovery
# --------------------------------------------------------------------------


def find_project_root(start: Path) -> Path:
    result = run_git(["rev-parse", "--show-toplevel"], cwd=start)
    if result is not None:
        return Path(result.strip())
    return start


def manifest_of(directory: Path) -> Path | None:
    """The cache manifest of a directory: the one at the new place, else the legacy one, else None."""
    for relative_path in (MANIFEST_RELATIVE_PATH, LEGACY_MANIFEST_RELATIVE_PATH):
        if (directory / relative_path).is_file():
            return directory / relative_path
    return None


def find_style_root(start: Path, project_root: Path) -> Path:
    """The nearest directory from `start` up to the git root that holds a cache manifest.

    The git root is not always the project: a repository can keep the project
    one level down (`<repo>/<Project>/.agents/code-style/`). Looking only at the
    git root then misses the manifest and silently checks every profile. This
    is the same rule the write hook uses to pick the project root, so a run from
    the project directory and a run from the hook read the same manifest.

    The git root is returned when no directory on the way holds one.
    """
    for directory in (start, *start.parents):
        if manifest_of(directory) is not None:
            return directory
        if directory == project_root:
            break
    return project_root


def active_profiles(style_root: Path) -> tuple[dict[str, str], list[str], str]:
    """Read the profiles the project's cache was generated from.

    Returns the profiles keyed by name (the part of the id after the owner,
    which is what the checks are keyed to) with the full id as the value, the
    ids to report, and where they came from. Without a readable manifest no
    profile is active: the project has not chosen a style, and checking it
    against every style these checks know would apply rules nobody selected.
    Every file is then reported as unmeasured, not as clean.
    """
    manifest = manifest_of(style_root)
    if manifest is None:
        return ({}, [], "manifest-missing")

    text = manifest.read_text(encoding="utf-8", errors="replace")
    ids = sorted(set(_MANIFEST_PROFILE_ID_RE.findall(text)))
    if not ids:
        return ({}, [], "manifest-unparsed")

    # Two owners can publish a profile of the same name. Both count as selected;
    # the first in id order is the one the findings cite.
    profile_ids: dict[str, str] = {}
    for profile_id in ids:
        profile_ids.setdefault(profile_id.split("/", 1)[1], profile_id)
    return (profile_ids, ids, "manifest")


# --------------------------------------------------------------------------
# Git integration
# --------------------------------------------------------------------------


def run_git(args: list[str], cwd: Path) -> str | None:
    try:
        completed = subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return None
    if completed.returncode != 0:
        return None
    return completed.stdout


_HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def changed_lines(diff_args: list[str], project_root: Path) -> dict[Path, set[int]] | None:
    """Map each changed file to the set of line numbers the diff touches."""
    output = run_git(["diff", "--unified=0", "--no-color", *diff_args], cwd=project_root)
    if output is None:
        return None

    result: dict[Path, set[int]] = {}
    current: Path | None = None
    for line in output.splitlines():
        if line.startswith("+++ "):
            target = line[4:].strip()
            if target == "/dev/null":
                current = None
            else:
                current = project_root / target[2:] if target.startswith("b/") else project_root / target
                result.setdefault(current, set())
            continue
        if current is None:
            continue
        match = _HUNK_RE.match(line)
        if match:
            start = int(match.group(1))
            count = int(match.group(2)) if match.group(2) is not None else 1
            result[current].update(range(start, start + count))

    return {path: lines for path, lines in result.items() if lines}


# --------------------------------------------------------------------------
# Driver
# --------------------------------------------------------------------------


def normalize_path_argument(entry: str) -> tuple[str, bool]:
    """Strip trailing carriage returns and whitespace from a path argument.

    A caller that writes its file list with Python's default text mode on
    Windows produces `Source/Foo.h\\r`. No file of that name exists, so every
    entry misses and the run reports zero findings from zero files - which is
    indistinguishable from a clean tree.

    The decision is to normalize and keep going rather than to refuse, for two
    reasons: the caller's intent is unambiguous (a path cannot legitimately end
    in a carriage return on any platform this runs on), and refusing would turn
    a recoverable input glitch into the same "measured nothing" outcome the
    reach report exists to prevent. What must not happen is doing it silently,
    so the count is reported as `askedPathsNormalized` and a path that still
    does not resolve afterwards lands in `path-not-found`.
    """
    cleaned = entry.rstrip("\r\n \t")
    return cleaned, cleaned != entry


def _python_files_under(directory: Path) -> list[Path]:
    """Python files below a directory, outside virtual environments and caches."""
    found: list[Path] = []
    for suffix in sorted(PYTHON_SUFFIXES):
        for path in sorted(directory.rglob(f"*{suffix}")):
            parents = path.relative_to(directory).parts[:-1]
            if not any(part in PYTHON_EXCLUDED_DIRECTORIES for part in parents):
                found.append(path)
    return found


def resolve_path_argument(entry: str, working_directory: Path, project_root: Path) -> Path:
    """Turn one path argument into a path on disk.

    A relative path is read from the working directory first, as every shell
    tool does: `git ls-files` and `Source/` typed in the project directory are
    relative to it. Only when nothing exists there is it read from the git root,
    which keeps root-relative lists such as `git diff --name-only` working when
    the project sits below the git root.
    """
    candidate = Path(entry)
    if candidate.is_absolute():
        return candidate

    from_working_directory = working_directory / candidate
    if from_working_directory.exists():
        return from_working_directory

    from_project_root = project_root / candidate
    return (from_project_root if from_project_root.exists() else from_working_directory)


def collect_files(
    paths: list[str], working_directory: Path, project_root: Path, reach: ScanReach, profiles: set[str]
) -> list[Path]:
    """Resolve the requested paths, recording every one that did not survive."""
    collected: list[Path] = []
    for raw in paths:
        entry, was_normalized = normalize_path_argument(raw)
        if was_normalized:
            reach.paths_normalized += 1
        if not entry:
            reach.skip_reasons["empty-path-argument"] += 1
            continue

        candidate = resolve_path_argument(entry, working_directory, project_root)

        if candidate.is_dir():
            found: list[Path] = []
            for suffix in sorted(CPP_SUFFIXES | CSHARP_BUILD_SUFFIXES):
                found.extend(sorted(candidate.rglob(f"*{suffix}")))
            # Python files are walked only for a project that selected the
            # Python profile, so a C++ project's directory runs do not start
            # counting its tooling scripts as skipped files.
            if PROFILE_PYTHON in profiles:
                found.extend(_python_files_under(candidate))
            if PROFILE_VERSE in profiles:
                found.extend(sorted(candidate.rglob("*.verse")))
            if not found:
                reach.skip_reasons["directory-holds-no-source"] += 1
            collected.extend(found)
        elif candidate.is_file():
            collected.append(candidate)
        else:
            reach.skip_reasons["path-not-found"] += 1
    return collected


def untracked_files(project_root: Path) -> list[Path] | None:
    """Files git knows nothing about yet.

    A file created in this session is in no diff at all, so the change-scoped
    modes used to skip it entirely - the worst possible gap, since a brand new
    file is the one with the most unreviewed lines in it.
    """
    output = run_git(["ls-files", "--others", "--exclude-standard"], cwd=project_root)
    if output is None:
        return None
    return [project_root / line.strip() for line in output.splitlines() if line.strip()]


def unscoped_reason(path: Path, profiles: set[str]) -> str | None:
    """Why no rule here reads a file, or None when the file is checked."""
    # Without a selected profile no rule is active, so scoping a file would
    # count it as measured while nothing read it.
    if not profiles:
        return "no-profile-selected"
    if path.suffix in CPP_SUFFIXES:
        return None
    # Only Unreal build rules among C# files; general C# is out of scope.
    if path.suffix in CSHARP_BUILD_SUFFIXES and path.name.endswith((".Build.cs", ".Target.cs")):
        return None
    # A separate reason, so a Python file skipped for want of the profile is not
    # read as a suffix the script cannot check at all.
    if path.suffix in PYTHON_SUFFIXES:
        return (None if PROFILE_PYTHON in profiles else "python-profile-not-selected")
    if path.suffix in VERSE_SUFFIXES:
        return (None if PROFILE_VERSE in profiles else "verse-profile-not-selected")
    return "not-a-checkable-suffix"


def _display_path(path: Path, project_root: Path) -> str:
    """A path relative to the project root with forward slashes, or as given outside it."""
    try:
        return str(path.relative_to(project_root)).replace("\\", "/")
    except ValueError:
        return str(path)


def analyze(
    path: Path,
    project_root: Path,
    target_lines: set[int] | None,
    profiles: set[str],
    opt_in: set[str],
    reach: ScanReach,
    floor_resolver: PythonFloorResolver,
    unreal_build: UnrealBuildProject | None,
) -> tuple[list[Finding], str | None]:
    """(findings, skip_reason). A skip reason means no rule read this file."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return [], "unreadable"

    is_python = path.suffix in PYTHON_SUFFIXES
    if is_python:
        # `ast` numbers lines by "\n" alone. `str.splitlines` also breaks at a
        # form feed or a Unicode line separator, which would shift every
        # finding below one. A byte order mark is not code either.
        text = text.removeprefix("﻿")
        lines = io.StringIO(text).readlines()
    elif path.suffix in VERSE_SUFFIXES:
        # UEFN writes some files with a byte order mark; it is not code.
        lines = text.removeprefix("﻿").splitlines(keepends=True)
    else:
        lines = text.splitlines(keepends=True)
    if not lines:
        return [], "empty-file"

    display = _display_path(path, project_root)

    python_source: PythonSource | None = None
    if is_python:
        declaration = floor_resolver.declaration_for(path)
        if declaration is not None:
            reach.python_requires[_display_path(declaration[0], project_root)] = declaration[1]
        specifier = (declaration[1] if declaration is not None else None)
        python_source, failure = parse_python(text, typing_policy_for(specifier), path.suffix == ".pyi")
        if python_source is None:
            reach.parse_failures.append({"path": display, "line": failure[0], "message": failure[1]})
            return [], "python-syntax-error"

    is_csharp = path.suffix in CSHARP_BUILD_SUFFIXES
    is_verse = path.suffix in VERSE_SUFFIXES
    verse_interpolations: list[VerseInterpolation] = []
    if python_source is not None:
        masks = build_python_masks(lines, python_source.tokens)
    elif is_verse:
        masks, verse_interpolations = build_verse_masks(lines)
    else:
        masks = build_masks(lines, is_csharp)
    ctx = FileContext(
        path=path,
        display=display,
        lines=lines,
        masks=masks,
        target_lines=target_lines,
        python=python_source,
        unreal_build=(unreal_build if is_csharp else None),
        verse_interpolations=verse_interpolations,
    )

    for profile, check, _rule_ids in CHECKS:
        if profile not in profiles:
            continue
        if check.__name__ in OPTIONAL_CHECKS and check.__name__ not in opt_in:
            continue
        if is_python:
            if profile != PROFILE_PYTHON and check.__name__ not in PYTHON_SHARED_CHECKS:
                continue
        elif is_verse:
            if profile != PROFILE_VERSE and check.__name__ not in VERSE_SHARED_CHECKS:
                continue
        elif profile in (PROFILE_PYTHON, PROFILE_VERSE):
            continue
        elif profile == PROFILE_UNREAL_BUILD:
            # Build-rule checks read C# rules files only, never C++.
            if not is_csharp:
                continue
        elif is_csharp and check.__name__ not in CSHARP_SAFE_CHECKS:
            continue
        check(ctx)

    ctx.findings.sort(key=lambda f: (f.line, f.column))
    return ctx.findings, None


def active_rule_inventory(
    profiles: set[str], opt_in: set[str]
) -> tuple[list[str], list[str], list[str]]:
    """(rule ids that can fire, ids off by default, ids the profile set excludes)."""
    active: list[str] = []
    off_by_default: list[str] = []
    inactive_profile: list[str] = []
    for profile, check, rule_ids in CHECKS:
        if profile not in profiles:
            inactive_profile.extend(rule_ids)
            continue
        if check.__name__ in OPTIONAL_CHECKS and check.__name__ not in opt_in:
            off_by_default.extend(rule_ids)
            continue
        active.extend(rule_ids)
    return active, off_by_default, inactive_profile


def format_text(findings: list[Finding], scope_note: str) -> str:
    if not findings:
        return f"Code style check: 指摘なし ({scope_note})"

    errors = [f for f in findings if f.severity == "error"]
    warns = [f for f in findings if f.severity == "warn"]

    out: list[str] = []
    out.append(f"Code style check: {len(findings)} 件 ({scope_note})")
    out.append(f"  error {len(errors)} / warn {len(warns)}")
    out.append("")
    out.append("error は決定的な違反。warn はヒューリスティック判定なので採否を確認すること。")
    out.append("")

    by_file: dict[str, list[Finding]] = {}
    for finding in findings:
        by_file.setdefault(finding.path, []).append(finding)

    for path in sorted(by_file):
        out.append(f"## {path}")
        for finding in by_file[path]:
            out.append(
                f"  {finding.line}:{finding.column}  [{finding.severity}] "
                f"{finding.rule_id}  ({finding.profile} §{finding.section})"
            )
            out.append(f"      {finding.message}")
            out.append(f"      | {finding.excerpt.strip()}")
        out.append("")

    return "\n".join(out).rstrip() + "\n"


def main(argv: list[str]) -> int:
    # Source excerpts carry arbitrary Unicode, which the default Windows
    # console codec cannot encode. Force UTF-8 on both streams.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(
        description="Deterministic subset of the code-style profile canon."
    )
    parser.add_argument("paths", nargs="*", help="files or directories to check")
    parser.add_argument(
        "--diff",
        metavar="REF",
        help="check changes between a single git ref and the working tree",
    )
    parser.add_argument("--staged", action="store_true", help="check staged changes")
    parser.add_argument(
        "--all",
        action="store_true",
        help="check every line of the given paths instead of only changed lines",
    )
    parser.add_argument("--json", action="store_true", help="emit JSON")
    parser.add_argument(
        "--include-width",
        action="store_true",
        help="also report lines wider than 120 columns (a guideline, off by default)",
    )
    parser.add_argument(
        "--no-untracked",
        action="store_true",
        help="in the default working-tree mode, do not add files git does not track yet",
    )
    args = parser.parse_args(argv)

    opt_in: set[str] = {"check_line_width"} if args.include_width else set()

    cwd = Path.cwd()
    project_root = find_project_root(cwd)
    profile_ids, listed_profiles, profile_source = active_profiles(find_style_root(cwd, project_root))
    profiles = set(profile_ids)

    path_mode = bool(args.all or (args.paths and not args.diff and not args.staged))
    reach = ScanReach(mode="paths" if path_mode else ("staged" if args.staged else ("diff" if args.diff else "working-tree")))
    reach.asked_paths = list(args.paths)
    reach.profiles = listed_profiles
    reach.profile_source = profile_source
    (
        reach.rule_ids,
        reach.rules_off_by_default,
        reach.rules_inactive_profile,
    ) = active_rule_inventory(profiles, opt_in)
    reach.judgement_only_rules = [
        f"{profile_ids[profile]} {rule}" for profile, rule in JUDGEMENT_ONLY_RULES if profile in profiles
    ]

    # The module list and the copyright notice are the same for every rules
    # file, so they are read once here rather than once per file.
    unreal_build: UnrealBuildProject | None = None
    if PROFILE_UNREAL_BUILD in profiles:
        unreal_build = UnrealBuildProject(find_unreal_project_root(cwd, project_root))
        reach.copyright_notice_source = unreal_build.copyright_notice_source
        if unreal_build.copyright_notice is None and "UBR-COPYRIGHT" in reach.rule_ids:
            reach.rule_ids.remove("UBR-COPYRIGHT")
            reach.rules_inactive_project.append("UBR-COPYRIGHT")

    targets: dict[Path, set[int] | None] = {}
    scope_note: str

    if path_mode:
        files = collect_files(args.paths or ["."], cwd, project_root, reach, profiles)
        # "Asked" has to include the arguments that never resolved to a file.
        # Counting only what resolved makes twenty dead paths read as
        # `filesAsked: 0`, which is exactly the reading this block exists to
        # remove - and it silently re-enables the clean exit, because
        # measured_nothing() keys off filesAsked > 0.
        reach.files_asked = len(files) + reach.files_skipped
        for path in files:
            reason = unscoped_reason(path, profiles)
            if reason is None:
                targets[path] = None
            else:
                reach.skip_reasons[reason] += 1
        scope_note = f"全行 / {len(targets)} ファイル"
    else:
        if args.diff and ".." in args.diff:
            # Line numbers would come from the range's far end while the file
            # content is read from the working tree, so they would not line up.
            print(
                "--diff は単一の起点コミットだけを受け付けます（`A..B` は不可）。\n"
                "過去の状態を測る場合は git worktree で切り出してから --all を使ってください。",
                file=sys.stderr,
            )
            return 2

        diff_args = ["--cached"] if args.staged else ([args.diff] if args.diff else [])
        mapping = changed_lines(diff_args, project_root)
        if mapping is None:
            print(
                "git diff を実行できませんでした。git リポジトリ内で実行するか、"
                "パスを指定して --all を使ってください。",
                file=sys.stderr,
            )
            return 2
        reach.files_asked = len(mapping)
        for path, lines in mapping.items():
            reason = unscoped_reason(path, profiles)
            if reason is not None:
                reach.skip_reasons[reason] += 1
                continue
            if not path.is_file():
                reach.skip_reasons["deleted-or-missing-in-worktree"] += 1
                continue
            targets[path] = lines

        # A file git does not track yet appears in no diff, so the change-scoped
        # path above cannot see it at all. That is the gap that let a probe sit
        # in a new file and report "0 of 1460 files". Untracked files belong to
        # the working tree, not to a staged set or a past ref, so they are added
        # only in the default mode - and the count is reported either way, so
        # "0 untracked considered" is visible rather than assumed.
        if reach.mode == "working-tree" and not args.no_untracked:
            extra = untracked_files(project_root)
            if extra is None:
                reach.skip_reasons["untracked-listing-unavailable"] += 1
            else:
                reach.untracked_considered = len(extra)
                for path in extra:
                    if path in targets or unscoped_reason(path, profiles) is not None or not path.is_file():
                        continue
                    reach.files_asked += 1
                    reach.untracked_scoped += 1
                    targets[path] = None  # every line of a new file is new

        label = "staged" if args.staged else (args.diff if args.diff else "未コミット差分")
        scope_note = f"変更行のみ / {label} / {len(targets)} ファイル"
        if reach.untracked_scoped:
            scope_note += f" (うち未追跡 {reach.untracked_scoped} は全行)"

    if profile_source == "manifest-missing":
        scope_note += " / cache-manifest 未検出のため検査なし（code-style:init で Profile を選ぶと有効になる）"
    elif profile_source == "manifest-unparsed":
        scope_note += " / cache-manifest から Profile を読めないため検査なし"

    findings: list[Finding] = []
    floor_resolver = PythonFloorResolver(project_root)
    for path in sorted(targets):
        file_findings, skip_reason = analyze(
            path, project_root, targets[path], profiles, opt_in, reach, floor_resolver, unreal_build
        )
        if skip_reason is not None:
            reach.skip_reasons[skip_reason] += 1
            continue
        reach.files_scoped += 1
        findings.extend(file_findings)

    # The checks name a profile by its name; the output cites the id the project selected.
    for finding in findings:
        finding.profile = profile_ids.get(finding.profile, finding.profile)

    measured_nothing = reach.measured_nothing()

    if args.json:
        payload = {
            "scope": scope_note,
            "profiles": listed_profiles,
            "profileSource": profile_source,
            "findingCount": len(findings),
            "errorCount": sum(1 for f in findings if f.severity == "error"),
            "warnCount": sum(1 for f in findings if f.severity == "warn"),
            "reach": reach.to_dict(),
            "findings": [f.to_dict() for f in findings],
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(format_text(findings, scope_note))
        print("")
        for line in reach.lines():
            print(line)

    if measured_nothing:
        print("", file=sys.stderr)
        print(
            "Code style check は結論に達していません: 対象を指定されたのに 1 ファイルも検査していません"
            f"（filesAsked={reach.files_asked} / filesScoped=0）。",
            file=sys.stderr,
        )
        print(
            f"内訳: {dict(sorted(reach.skip_reasons.items()))}",
            file=sys.stderr,
        )
        print(
            "この実行の findingCount=0 は「違反が無い」ではなく「何も測っていない」です。",
            file=sys.stderr,
        )
        if not profiles:
            print(
                "プロジェクトが Profile を選んでいないため、どの検査も有効になっていません"
                "（code-style:init で Profile を選ぶと有効になります）。",
                file=sys.stderr,
            )
        return 2

    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
