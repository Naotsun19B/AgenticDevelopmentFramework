"""Read the working files of an authoring work, and check them against the format of the pack.

A work is a folder of Markdown files (brief, sources, intent, outline, draft,
notes, review). The files with items (S-xx, I-xx, O-xx, R-xx) share one shape:
a second-level heading that starts with the ID, followed by "- key: value"
lines. The brief and the head of the review carry "- key: value" lines before
the first second-level heading. Other lines, keys the format does not name and
HTML comments are skipped when reading.

This module only reads files. The command line in authoring.py decides what to
do with the findings.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

# Severity of a finding that makes a check fail.
SEVERITY_ERROR: Final = "error"

# Severity of a finding that is reported but lets a check pass.
SEVERITY_WARNING: Final = "warning"

# The brief: readers, purpose, medium, scope and constraints.
BRIEF_FILE: Final = "brief.md"

# The index of the sources (S-xx).
SOURCES_FILE: Final = "sources.md"

# The intent of the author (I-xx).
INTENT_FILE: Final = "intent.md"

# The outline of the chapters (O-xx).
OUTLINE_FILE: Final = "outline.md"

# The working draft, published by export.
DRAFT_FILE: Final = "draft.md"

# Free notes: points to verify, questions for the author, proposals left out of the draft.
NOTES_FILE: Final = "notes.md"

# The review: the evaluation and the findings (R-xx).
REVIEW_FILE: Final = "review.md"

# Stage that checks what the outline needs: a brief, sources and intents.
STAGE_OUTLINE: Final = "outline"

# Stage that checks what the draft needs: the outline stage, and chapters that hold every required intent.
STAGE_DRAFT: Final = "draft"

# Stage that checks what a review needs: a draft that is not empty.
STAGE_REVIEW: Final = "review"

# Stage that checks what the author's approval needs, apart from the review record kept in work.json.
STAGE_APPROVE: Final = "approve"

# Every stage, in the order of the work.
STAGES: Final = (STAGE_OUTLINE, STAGE_DRAFT, STAGE_REVIEW, STAGE_APPROVE)

# Value that leaves a list of IDs empty.
NO_REFERENCES: Final = "なし"

# Keys of the brief that the outline stage needs filled.
BRIEF_REQUIRED_KEYS: Final = ("読者", "目的", "媒体")

# Confirmation of an intent that the author has accepted.
INTENT_CONFIRMED: Final = "確認済み"

# Confirmation of an intent that the agent inferred from the material.
INTENT_ESTIMATED: Final = "推定"

# Confirmation of an intent that the author still has to be asked about.
INTENT_TO_CONFIRM: Final = "要確認"

# Confirmation of an intent that the author denied. It stays in the file so the guess is not made again.
INTENT_REJECTED: Final = "却下"

# Every confirmation of an intent.
_INTENT_CONFIRMATIONS: Final = (INTENT_CONFIRMED, INTENT_ESTIMATED, INTENT_TO_CONFIRM, INTENT_REJECTED)

# Importance of an intent that every outline and approval must honour.
IMPORTANCE_REQUIRED: Final = "必須"

# Every importance of an intent.
_IMPORTANCES: Final = (IMPORTANCE_REQUIRED, "補助", "任意")

# Publication of a source or an intent that keeps it out of the article.
PUBLICATION_PRIVATE: Final = "非公開"

# Publication of a source or an intent that may appear in the article.
PUBLICATION_PUBLIC: Final = "公開可"

# Every publication of a source or an intent.
_PUBLICATIONS: Final = (PUBLICATION_PUBLIC, "背景のみ", PUBLICATION_PRIVATE, "未確認")

# Confirmation of a source whose content contradicts another.
SOURCE_CONTRADICTED: Final = "矛盾あり"

# Every confirmation of a source.
_SOURCE_CONFIRMATIONS: Final = ("確認済み", "未確認", SOURCE_CONTRADICTED)

# Heat levels of an intent that need the reason for the heat.
_STRONG_HEAT_LEVELS: Final = ("強い", "非常に強い")

# Evaluation of the review that asks for a revision.
EVALUATION_NEEDS_REVISION: Final = "要修正"

# Evaluation that a review of the draft alone must give for the fidelity to the intent.
EVALUATION_UNDECIDABLE: Final = "判定不能"

# Every evaluation of a review, shared by its five evaluation keys.
_EVALUATIONS: Final = ("合格", EVALUATION_NEEDS_REVISION, EVALUATION_UNDECIDABLE)

# Kind of review that read the draft alone, without intents and sources.
REVIEW_KIND_DRAFT_ONLY: Final = "原稿のみ"

# Evaluation keys at the head of the review, in the order of the format.
REVIEW_EVALUATION_KEYS: Final = ("主張の忠実性", "熱量の忠実性", "可読性", "事実と根拠", "公開範囲")

# Evaluation keys that a review of the draft alone cannot decide.
_INTENT_EVALUATION_KEYS: Final = ("主張の忠実性", "熱量の忠実性")

# Severity of a finding that blocks the approval until it is fixed or dismissed.
SEVERITY_BLOCKER: Final = "BLOCKER"

# Severity of a finding that blocks the approval while it is open or waits for the author.
SEVERITY_MAJOR: Final = "MAJOR"

# Every severity of a finding of the review.
_REVIEW_SEVERITIES: Final = (SEVERITY_BLOCKER, SEVERITY_MAJOR, "MINOR", "SUGGESTION")

# States of a BLOCKER finding that let the approval through.
_BLOCKER_CLOSED_STATES: Final = ("対応済み", "却下")

# States of a MAJOR finding that block the approval.
_MAJOR_OPEN_STATES: Final = ("未対応", "著者確認待ち")

# A comment of HTML, possibly over several lines. One that is never closed runs to the end of the file.
_COMMENT_PATTERN: Final = re.compile(r"<!--.*?(?:-->|\Z)", re.DOTALL)

# A second-level heading, and its text.
_SECTION_HEADING_PATTERN: Final = re.compile(r"^##[ \t]+(.*?)[ \t]*$")

# The first word of a heading when it looks like an ID: up to three letters, a hyphen and digits, or one of the
# item letters followed by digits. A heading that starts with such a word is an item, well formed or not.
_ID_LIKE_PATTERN: Final = re.compile(r"^(?:[A-Za-z]{1,3}-[0-9]+|[SIORsior][0-9]+)(?=$|[\s:：.、,，（(])")

# A line that sets a key: "- key: value", from the first column. A key has no spaces.
_KEY_LINE_PATTERN: Final = re.compile(r"^-[ \t]+([^:：\s]+)[ \t]*[:：][ \t]*(.*)$")

# A line that continues the value of the key above it: indented by two spaces or more, or a tab.
_CONTINUATION_PATTERN: Final = re.compile(r"^(?: {2,}|\t)[ \t]*(\S.*)$")

# Separators of a list of IDs.
_REFERENCE_SEPARATOR_PATTERN: Final = re.compile(r"[,、，]")

# The ID at the start of an element of a list of IDs.
_REFERENCE_PATTERN: Final = re.compile(r"^([A-Za-z]+-[0-9]+)")

# Text that marks a comment of the draft meant for the work, not for the reader.
_AUTHORING_COMMENT_MARK: Final = "<!-- authoring"


@dataclass(frozen=True)
class KeySpec:
    """What the format says about one key: whether it is required, and the shape of its value."""

    # Name of the key, as the format writes it.
    name: str

    # Whether an item without this key, or with an empty value, is an error.
    is_required: bool = False

    # Values the key chooses from. Empty when the value is free text.
    choices: tuple[str, ...] = ()

    # Letters of the IDs the key lists ("S", "I"). Empty when the value is not a list of IDs.
    reference_prefixes: tuple[str, ...] = ()

    # Whether the list of IDs needs at least one ID ("なし" is refused).
    needs_reference: bool = False


@dataclass(frozen=True)
class FileSpec:
    """The shape of one file: the letter of its items, the keys of its head, and the keys of its items."""

    # Name of the file inside the work folder.
    name: str

    # Letter of the IDs of its items. Empty when the file has no items.
    id_prefix: str

    # Keys written before the first second-level heading.
    head_keys: tuple[KeySpec, ...]

    # Keys of each item.
    item_keys: tuple[KeySpec, ...]


# The brief has no items: its keys come first in the file.
_BRIEF_SPEC: Final = FileSpec(
    name=BRIEF_FILE,
    id_prefix="",
    head_keys=(
        KeySpec("読者", is_required=True),
        KeySpec("目的", is_required=True),
        KeySpec("媒体", is_required=True),
        KeySpec("言語"),
        KeySpec("範囲"),
        KeySpec("範囲外"),
        KeySpec("制約"),
        KeySpec("公開", choices=("公開予定", "限定公開", "未定")),
        KeySpec("出力先"),
    ),
    item_keys=(),
)

# The sources: one item per source of the article.
_SOURCES_SPEC: Final = FileSpec(
    name=SOURCES_FILE,
    id_prefix="S",
    head_keys=(),
    item_keys=(
        KeySpec(
            "種類",
            is_required=True,
            choices=("著者の発言", "著者のメモ", "既存原稿", "開発記録", "コード", "検証結果", "外部出典", "その他"),
        ),
        KeySpec("参照先", is_required=True),
        KeySpec("位置"),
        KeySpec("裏付けるもの", is_required=True),
        KeySpec("由来", is_required=True, choices=("著者本人", "AI の要約", "外部", "未確認")),
        KeySpec("公開", is_required=True, choices=_PUBLICATIONS),
        KeySpec("確認", is_required=True, choices=_SOURCE_CONFIRMATIONS),
        KeySpec("要約"),
    ),
)

# The intent: one item per thing the author wants to say.
_INTENT_SPEC: Final = FileSpec(
    name=INTENT_FILE,
    id_prefix="I",
    head_keys=(),
    item_keys=(
        KeySpec("種類", is_required=True, choices=("主張", "経験", "判断", "感情", "疑問", "技術的説明", "その他")),
        KeySpec("内容", is_required=True),
        KeySpec("範囲・条件"),
        KeySpec("反対する考え"),
        KeySpec("根拠", is_required=True, reference_prefixes=("S",), needs_reference=True),
        KeySpec("重要度", is_required=True, choices=_IMPORTANCES),
        KeySpec("熱量", is_required=True, choices=("説明的", "控えめ", "強い", "非常に強い", "未確認")),
        KeySpec("熱量の理由"),
        KeySpec(
            "確信度",
            is_required=True,
            choices=("確認済みの事実", "著者の経験", "著者の判断", "仮説", "期待", "未解決", "未確認"),
        ),
        KeySpec("制約"),
        KeySpec("確認", is_required=True, choices=_INTENT_CONFIRMATIONS),
        KeySpec("公開", is_required=True, choices=_PUBLICATIONS),
    ),
)

# The outline: one item per chapter, in the order of the article.
_OUTLINE_SPEC: Final = FileSpec(
    name=OUTLINE_FILE,
    id_prefix="O",
    head_keys=(),
    item_keys=(
        KeySpec("目的", is_required=True),
        KeySpec("意図", is_required=True, reference_prefixes=("I",)),
        KeySpec("温度", is_required=True, choices=("説明的", "控えめ", "強い", "非常に強い")),
        KeySpec("読者に必要な情報"),
        KeySpec("根拠", reference_prefixes=("S",)),
        KeySpec("分量"),
    ),
)

# The review: the evaluation first, then one item per finding.
_REVIEW_SPEC: Final = FileSpec(
    name=REVIEW_FILE,
    id_prefix="R",
    head_keys=(
        KeySpec("種類", is_required=True, choices=("完全", REVIEW_KIND_DRAFT_ONLY)),
        KeySpec("実施", is_required=True),
        KeySpec("外部"),
        KeySpec("主張の忠実性", is_required=True, choices=_EVALUATIONS),
        KeySpec("熱量の忠実性", is_required=True, choices=_EVALUATIONS),
        KeySpec("可読性", is_required=True, choices=_EVALUATIONS),
        KeySpec("事実と根拠", is_required=True, choices=_EVALUATIONS),
        KeySpec("公開範囲", is_required=True, choices=_EVALUATIONS),
    ),
    item_keys=(
        KeySpec("観点", is_required=True, choices=("主張", "熱量・語り口", "可読性", "事実・根拠", "公開範囲")),
        KeySpec("重大度", is_required=True, choices=_REVIEW_SEVERITIES),
        KeySpec("箇所", is_required=True),
        KeySpec("該当表現"),
        KeySpec("関連", reference_prefixes=("I", "S")),
        KeySpec("理由", is_required=True),
        KeySpec("修正案"),
        KeySpec("指摘元"),
        KeySpec("状態", is_required=True, choices=("未対応", "対応済み", "据え置き", "却下", "著者確認待ち")),
    ),
)

# Letter of the IDs each file with items defines.
_PREFIX_BY_FILE: Final = {SOURCES_FILE: "S", INTENT_FILE: "I", OUTLINE_FILE: "O", REVIEW_FILE: "R"}


@dataclass(frozen=True)
class Finding:
    """One problem found in the files of a work."""

    # SEVERITY_ERROR or SEVERITY_WARNING.
    severity: str

    # File the problem is in.
    file_name: str

    # Where in the file: an item ID, "head", "line N" or "file".
    location: str

    # What is wrong, in English.
    message: str

    def describe(self) -> str:
        """Return the finding as one line, without its severity."""
        return f"{self.file_name}: {self.location}: {self.message}"


@dataclass
class ParsedItem:
    """One item of a file (S-xx, I-xx, O-xx or R-xx)."""

    # The ID as written in the heading.
    item_id: str

    # Rest of the heading after the ID.
    title: str

    # Line of the heading, counted from 1.
    line_number: int

    # Whether the ID has the shape the file expects (its letter, a hyphen, two digits or more).
    is_well_formed: bool

    # Value of each key, in the order written. Of a key written twice, the first value is kept.
    values: dict[str, str] = field(default_factory=dict)

    def value(self, key: str) -> str:
        """Return the value of a key, or an empty text when the key is missing."""
        return self.values.get(key, "")


@dataclass
class ParsedFile:
    """One Markdown file of a work, read into its head keys and its items."""

    # Name of the file inside the work folder.
    name: str

    # Whether the file exists.
    exists: bool

    # Keys written before the first second-level heading.
    head_values: dict[str, str] = field(default_factory=dict)

    # Items, in the order written.
    items: list[ParsedItem] = field(default_factory=list)

    # Problems found while reading: malformed and duplicated IDs, keys written twice.
    findings: list[Finding] = field(default_factory=list)

    def well_formed_ids(self) -> set[str]:
        """Return the IDs of the items whose ID has the expected shape."""
        return {item.item_id for item in self.items if item.is_well_formed}

    def items_by_id(self) -> dict[str, ParsedItem]:
        """Return the well formed items by ID. Of two items with the same ID, the first is kept."""
        found_items: dict[str, ParsedItem] = {}
        for item in self.items:
            if item.is_well_formed and item.item_id not in found_items:
                found_items[item.item_id] = item
        return found_items


@dataclass
class WorkFiles:
    """Every file of a work, read."""

    # brief.md.
    brief: ParsedFile

    # sources.md.
    sources: ParsedFile

    # intent.md.
    intent: ParsedFile

    # outline.md.
    outline: ParsedFile

    # review.md.
    review: ParsedFile

    # Text of draft.md with LF line endings, or None when the file does not exist.
    draft_text: str | None


def read_text(path: Path) -> str | None:
    """Return the text of a UTF-8 file without its byte order mark and with LF line endings, or None if missing."""
    if not path.is_file():
        return None

    raw_text = path.read_bytes().decode("utf-8-sig", errors="replace")
    return raw_text.replace("\r\n", "\n")


def content_hash(path: Path) -> str | None:
    """Return the SHA-256 of a file's text as read_text reads it, or None when the file does not exist.

    Two files that differ only in their line endings, or in a byte order mark, have the same hash.
    """
    text = read_text(path)
    if text is None:
        return None

    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def strip_comments(text: str) -> str:
    """Remove the HTML comments of a text, keeping the line breaks inside them so line numbers stay the same."""
    return _COMMENT_PATTERN.sub(lambda comment_match: "\n" * comment_match.group(0).count("\n"), text)


def resolve_choice(value: str, choices: tuple[str, ...]) -> str | None:
    """Return the choice a value starts with (the longest when several do), or None when it starts with none."""
    matching_choices = [choice for choice in choices if value.startswith(choice)]
    if not matching_choices:
        return None

    return max(matching_choices, key=len)


def parse_references(value: str) -> tuple[list[str], list[str]]:
    """Split a list of IDs, and return the IDs and the elements that do not start with an ID.

    "なし" is the empty list. Text after the ID in one element (a note in brackets) is ignored.
    """
    if value.strip() == NO_REFERENCES:
        return ([], [])

    references: list[str] = []
    malformed_elements: list[str] = []
    for element in _REFERENCE_SEPARATOR_PATTERN.split(value):
        stripped_element = element.strip()
        if not stripped_element:
            continue

        reference_match = _REFERENCE_PATTERN.match(stripped_element)
        if reference_match is None:
            malformed_elements.append(stripped_element)
            continue

        references.append(reference_match.group(1))
    return (references, malformed_elements)


def is_well_formed_id(item_id: str, prefixes: tuple[str, ...]) -> bool:
    """Return whether an ID is one of the letters, a hyphen and two digits or more (S-01, I-12)."""
    return any(re.fullmatch(rf"{re.escape(prefix)}-[0-9]{{2,}}", item_id) for prefix in prefixes)


def parse_file(spec: FileSpec, text: str | None) -> ParsedFile:
    """Read one file of a work into its head keys and its items. A missing file (None) reads as empty."""
    parsed_file = ParsedFile(name=spec.name, exists=(text is not None))
    if text is None:
        return parsed_file

    current_values: dict[str, str] | None = parsed_file.head_values
    current_location = "head"
    last_key: str | None = None
    for line_number, line in enumerate(strip_comments(text).split("\n"), start=1):
        heading_match = _SECTION_HEADING_PATTERN.match(line)
        if heading_match is not None:
            last_key = None
            item = _parse_heading(spec, heading_match.group(1), line_number, parsed_file)
            current_values = (item.values if item is not None else None)
            current_location = (item.item_id if item is not None else f"line {line_number}")
            continue

        if current_values is None:
            continue

        key_match = _KEY_LINE_PATTERN.match(line)
        if key_match is not None:
            key = key_match.group(1)
            last_key = None
            if key in current_values:
                message = f"key '{key}' is written twice (line {line_number}); the first value is used"
                parsed_file.findings.append(_warning(spec.name, current_location, message))
                continue

            current_values[key] = key_match.group(2).strip()
            last_key = key
            continue

        continuation_match = _CONTINUATION_PATTERN.match(line)
        if continuation_match is not None and last_key is not None:
            current_values[last_key] = f"{current_values[last_key]} {continuation_match.group(1).strip()}".strip()
            continue

        last_key = None
    return parsed_file


def _parse_heading(spec: FileSpec, heading_text: str, line_number: int, parsed_file: ParsedFile) -> ParsedItem | None:
    """Start an item when a second-level heading starts with an ID, and return None for a free section."""
    if not spec.id_prefix:
        return None

    id_match = _ID_LIKE_PATTERN.match(heading_text)
    if id_match is None:
        return None

    item_id = id_match.group(0)
    is_well_formed = is_well_formed_id(item_id, (spec.id_prefix,))
    if not is_well_formed:
        message = (
            f"malformed ID '{item_id}' (expected {spec.id_prefix}- and two digits or more, "
            f"like {spec.id_prefix}-01)"
        )
        parsed_file.findings.append(_error(spec.name, f"line {line_number}", message))
    elif item_id in parsed_file.well_formed_ids():
        parsed_file.findings.append(_error(spec.name, f"line {line_number}", f"duplicate ID '{item_id}'"))

    item = ParsedItem(
        item_id=item_id,
        title=heading_text[len(item_id):].strip(" \t:："),
        line_number=line_number,
        is_well_formed=is_well_formed,
    )
    parsed_file.items.append(item)
    return item


def load_work_files(work_folder: Path) -> WorkFiles:
    """Read every file of a work folder."""
    return WorkFiles(
        brief=parse_file(_BRIEF_SPEC, read_text(work_folder / BRIEF_FILE)),
        sources=parse_file(_SOURCES_SPEC, read_text(work_folder / SOURCES_FILE)),
        intent=parse_file(_INTENT_SPEC, read_text(work_folder / INTENT_FILE)),
        outline=parse_file(_OUTLINE_SPEC, read_text(work_folder / OUTLINE_FILE)),
        review=parse_file(_REVIEW_SPEC, read_text(work_folder / REVIEW_FILE)),
        draft_text=read_text(work_folder / DRAFT_FILE),
    )


def check_structure(work_files: WorkFiles) -> list[Finding]:
    """Check every existing file against the format, and the references between the files.

    Errors: malformed or duplicated IDs, missing required keys, values outside
    the choices, references to IDs that are not defined, and private intents
    placed in the outline. Warnings: public intents backed only by private
    sources, strong heat without its reason, intents the author has not
    confirmed, and required intents resting on contradicted sources.
    """
    findings: list[Finding] = []
    for spec, parsed_file in _specs_and_files(work_files):
        findings.extend(parsed_file.findings)
        if not parsed_file.exists:
            continue

        findings.extend(_check_head(spec, parsed_file))
        for item in parsed_file.items:
            findings.extend(_check_item_keys(spec, item))

    findings.extend(_check_review_kind(work_files.review))
    findings.extend(_check_references(work_files))
    findings.extend(_check_intent_warnings(work_files))
    return findings


def _error(file_name: str, location: str, message: str) -> Finding:
    """Return a finding that makes a check fail."""
    return Finding(SEVERITY_ERROR, file_name, location, message)


def _warning(file_name: str, location: str, message: str) -> Finding:
    """Return a finding that is reported but lets a check pass."""
    return Finding(SEVERITY_WARNING, file_name, location, message)


def _specs_and_files(work_files: WorkFiles) -> tuple[tuple[FileSpec, ParsedFile], ...]:
    """Pair each structured file of a work with its spec."""
    return (
        (_BRIEF_SPEC, work_files.brief),
        (_SOURCES_SPEC, work_files.sources),
        (_INTENT_SPEC, work_files.intent),
        (_OUTLINE_SPEC, work_files.outline),
        (_REVIEW_SPEC, work_files.review),
    )


def _check_head(spec: FileSpec, parsed_file: ParsedFile) -> list[Finding]:
    """Check the head keys: a required key must be written, and a chosen value must start with a choice.

    An empty value is not an error here, so that a fresh template passes. The
    stages and record-review ask for the values.
    """
    findings: list[Finding] = []
    for key_spec in spec.head_keys:
        if key_spec.name not in parsed_file.head_values:
            if key_spec.is_required:
                findings.append(_error(spec.name, "head", f"required key '{key_spec.name}' is missing"))
            continue

        value = parsed_file.head_values[key_spec.name]
        if value and key_spec.choices and resolve_choice(value, key_spec.choices) is None:
            findings.append(_choice_error(spec.name, "head", key_spec, value))
    return findings


def _check_item_keys(spec: FileSpec, item: ParsedItem) -> list[Finding]:
    """Check the keys of one item: required keys filled, chosen values among the choices, IDs well formed."""
    findings: list[Finding] = []
    for key_spec in spec.item_keys:
        value = item.value(key_spec.name)
        if not value:
            if key_spec.is_required:
                findings.append(_error(spec.name, item.item_id, f"required key '{key_spec.name}' is missing or empty"))
            continue

        if key_spec.choices and resolve_choice(value, key_spec.choices) is None:
            findings.append(_choice_error(spec.name, item.item_id, key_spec, value))

        if key_spec.reference_prefixes:
            findings.extend(_check_reference_shape(spec.name, item.item_id, key_spec, value))
    return findings


def _choice_error(file_name: str, location: str, key_spec: KeySpec, value: str) -> Finding:
    """Return the error of a value that starts with none of the choices of its key."""
    message = f"'{key_spec.name}' is '{value}', which starts with none of: {' / '.join(key_spec.choices)}"
    return _error(file_name, location, message)


def _check_reference_shape(file_name: str, location: str, key_spec: KeySpec, value: str) -> list[Finding]:
    """Check that a list of IDs holds only IDs of the expected letters, and at least one when it must."""
    findings: list[Finding] = []
    references, malformed_elements = parse_references(value)
    for element in malformed_elements:
        findings.append(_error(file_name, location, f"'{key_spec.name}' lists '{element}', which is not an ID"))

    expected_examples = " or ".join(f"{prefix}-01" for prefix in key_spec.reference_prefixes)
    for reference in references:
        if not is_well_formed_id(reference, key_spec.reference_prefixes):
            message = f"'{key_spec.name}' lists '{reference}', which is not an ID like {expected_examples}"
            findings.append(_error(file_name, location, message))

    if key_spec.needs_reference and not references and not malformed_elements:
        findings.append(_error(file_name, location, f"'{key_spec.name}' needs at least one ID"))
    return findings


def _check_review_kind(review: ParsedFile) -> list[Finding]:
    """Check that a review of the draft alone gives no verdict on the fidelity to the intent it did not read."""
    if resolve_choice(review.head_values.get("種類", ""), (REVIEW_KIND_DRAFT_ONLY,)) is None:
        return []

    findings: list[Finding] = []
    for evaluation_key in _INTENT_EVALUATION_KEYS:
        value = review.head_values.get(evaluation_key, "")
        if value and resolve_choice(value, _EVALUATIONS) != EVALUATION_UNDECIDABLE:
            message = (
                f"a review of kind '{REVIEW_KIND_DRAFT_ONLY}' must give '{EVALUATION_UNDECIDABLE}' for "
                f"'{evaluation_key}', not '{value}'"
            )
            findings.append(_error(REVIEW_FILE, "head", message))
    return findings


def _check_references(work_files: WorkFiles) -> list[Finding]:
    """Check that every listed ID is defined, and that the outline places no private intent."""
    defined_sources = {SOURCES_FILE: work_files.sources.well_formed_ids()}
    defined_intents = {INTENT_FILE: work_files.intent.well_formed_ids()}
    intents_by_id = work_files.intent.items_by_id()
    findings: list[Finding] = []
    for item in work_files.intent.items:
        findings.extend(_undefined_references(INTENT_FILE, item, "根拠", defined_sources))

    for item in work_files.outline.items:
        findings.extend(_undefined_references(OUTLINE_FILE, item, "意図", defined_intents))
        findings.extend(_undefined_references(OUTLINE_FILE, item, "根拠", defined_sources))
        for intent_id in _well_formed_references(item.value("意図"), ("I",)):
            placed_intent = intents_by_id.get(intent_id)
            is_private = (
                placed_intent is not None and
                resolve_choice(placed_intent.value("公開"), _PUBLICATIONS) == PUBLICATION_PRIVATE
            )
            if is_private:
                message = f"places {intent_id}, whose publication is '{PUBLICATION_PRIVATE}'"
                findings.append(_error(OUTLINE_FILE, item.item_id, message))

    for item in work_files.review.items:
        findings.extend(_undefined_references(REVIEW_FILE, item, "関連", {**defined_intents, **defined_sources}))
    return findings


def _well_formed_references(value: str, prefixes: tuple[str, ...]) -> list[str]:
    """Return the IDs of a list of IDs that have the shape of one of the given letters."""
    references, _malformed_elements = parse_references(value)
    return [reference for reference in references if is_well_formed_id(reference, prefixes)]


def _undefined_references(
    file_name: str,
    item: ParsedItem,
    key: str,
    defined_ids_by_file: dict[str, set[str]],
) -> list[Finding]:
    """Return an error for every well formed ID of a key that the file defining such IDs does not define."""
    file_by_prefix = {_PREFIX_BY_FILE[defining_file]: defining_file for defining_file in defined_ids_by_file}
    findings: list[Finding] = []
    for reference in _well_formed_references(item.value(key), tuple(file_by_prefix)):
        defining_file = file_by_prefix[reference.split("-", 1)[0]]
        if reference not in defined_ids_by_file[defining_file]:
            message = f"'{key}' refers to {reference}, which {defining_file} does not define"
            findings.append(_error(file_name, item.item_id, message))
    return findings


def _check_intent_warnings(work_files: WorkFiles) -> list[Finding]:
    """Warn about intents that are not rejected but that the article cannot rely on as they are."""
    sources_by_id = work_files.sources.items_by_id()
    findings: list[Finding] = []
    for item in active_intents(work_files):
        backing_sources = [
            sources_by_id[source_id]
            for source_id in _well_formed_references(item.value("根拠"), ("S",))
            if source_id in sources_by_id
        ]
        is_backed_only_privately = (
            bool(backing_sources) and
            all(
                resolve_choice(source.value("公開"), _PUBLICATIONS) == PUBLICATION_PRIVATE
                for source in backing_sources
            )
        )
        if resolve_choice(item.value("公開"), _PUBLICATIONS) == PUBLICATION_PUBLIC and is_backed_only_privately:
            message = f"is '{PUBLICATION_PUBLIC}' but every source behind it is '{PUBLICATION_PRIVATE}'"
            findings.append(_warning(INTENT_FILE, item.item_id, message))

        heat = resolve_choice(item.value("熱量"), _STRONG_HEAT_LEVELS)
        if heat is not None and not item.value("熱量の理由"):
            findings.append(_warning(INTENT_FILE, item.item_id, f"heat is '{heat}' but '熱量の理由' is missing"))

        confirmation = intent_confirmation(item)
        if confirmation in (INTENT_ESTIMATED, INTENT_TO_CONFIRM):
            message = f"is not confirmed by the author yet ('確認: {confirmation}')"
            findings.append(_warning(INTENT_FILE, item.item_id, message))

        contradicted_ids = [
            source.item_id
            for source in backing_sources
            if resolve_choice(source.value("確認"), _SOURCE_CONFIRMATIONS) == SOURCE_CONTRADICTED
        ]
        if is_required_intent(item) and contradicted_ids:
            message = f"is required but rests on {', '.join(contradicted_ids)}, marked '{SOURCE_CONTRADICTED}'"
            findings.append(_warning(INTENT_FILE, item.item_id, message))
    return findings


def intent_confirmation(item: ParsedItem) -> str | None:
    """Return the confirmation of an intent as one of its choices, or None when it has none."""
    return resolve_choice(item.value("確認"), _INTENT_CONFIRMATIONS)


def is_required_intent(item: ParsedItem) -> bool:
    """Return whether an intent has the importance that every outline and approval must honour."""
    return resolve_choice(item.value("重要度"), _IMPORTANCES) == IMPORTANCE_REQUIRED


def active_intents(work_files: WorkFiles) -> list[ParsedItem]:
    """Return the well formed intents the author has not rejected, in the order written."""
    return [
        item
        for item in work_files.intent.items
        if item.is_well_formed and intent_confirmation(item) != INTENT_REJECTED
    ]


def unconfirmed_intent_count(work_files: WorkFiles) -> int:
    """Return the number of intents that are estimated or wait for the author."""
    return sum(
        1
        for item in active_intents(work_files)
        if intent_confirmation(item) in (INTENT_ESTIMATED, INTENT_TO_CONFIRM)
    )


def missing_brief_keys(work_files: WorkFiles) -> list[str]:
    """Return the required keys of the brief that are missing or empty (all of them when there is no brief)."""
    return [key for key in BRIEF_REQUIRED_KEYS if not work_files.brief.head_values.get(key, "")]


def chapter_count(work_files: WorkFiles) -> int:
    """Return the number of well formed chapters of the outline."""
    return len(work_files.outline.well_formed_ids())


def draft_body(work_files: WorkFiles) -> str:
    """Return the draft without its comments and surrounding blank space, or an empty text when there is no draft."""
    if work_files.draft_text is None:
        return ""

    return strip_comments(work_files.draft_text).strip()


def draft_character_count(work_files: WorkFiles) -> int:
    """Return the number of characters of the draft that are not blank space, comments left out."""
    return sum(1 for character in draft_body(work_files) if not character.isspace())


def unresolved_findings(work_files: WorkFiles) -> tuple[int, int]:
    """Return the number of BLOCKER findings not fixed or dismissed, and of MAJOR findings open or waiting."""
    blocker_count = 0
    major_count = 0
    for item in work_files.review.items:
        severity = resolve_choice(item.value("重大度"), _REVIEW_SEVERITIES)
        state = item.value("状態")
        if severity == SEVERITY_BLOCKER and resolve_choice(state, _BLOCKER_CLOSED_STATES) is None:
            blocker_count += 1
        elif severity == SEVERITY_MAJOR and resolve_choice(state, _MAJOR_OPEN_STATES) is not None:
            major_count += 1
    return (blocker_count, major_count)


def review_head_problems(work_files: WorkFiles) -> list[str]:
    """Return why the head of the review is not complete: the file is missing, or a required key is empty."""
    if not work_files.review.exists:
        return [f"{REVIEW_FILE} does not exist"]

    return [
        f"{REVIEW_FILE}: required key '{key_spec.name}' is missing or empty"
        for key_spec in _REVIEW_SPEC.head_keys
        if key_spec.is_required and not work_files.review.head_values.get(key_spec.name, "")
    ]


def review_evaluation(work_files: WorkFiles) -> dict[str, str]:
    """Return the evaluations at the head of the review, by key."""
    return {key: work_files.review.head_values.get(key, "") for key in REVIEW_EVALUATION_KEYS}


def review_severity_counts(work_files: WorkFiles) -> dict[str, int]:
    """Return the number of findings of the review by severity."""
    severity_counts = {severity: 0 for severity in _REVIEW_SEVERITIES}
    for item in work_files.review.items:
        severity = resolve_choice(item.value("重大度"), _REVIEW_SEVERITIES)
        if severity is not None:
            severity_counts[severity] += 1
    return severity_counts


def draft_leaks(work_files: WorkFiles) -> list[Finding]:
    """Return the lines of the draft that carry an internal ID of this work, or a comment meant for the work.

    Only IDs that the files of this work define count, so that ordinary text
    in the article (a model number, say) is not taken for an internal ID.
    """
    if work_files.draft_text is None:
        return []

    defined_ids = sorted(
        work_files.sources.well_formed_ids() |
        work_files.intent.well_formed_ids() |
        work_files.outline.well_formed_ids() |
        work_files.review.well_formed_ids()
    )
    id_patterns = [
        (defined_id, re.compile(rf"(?<![A-Za-z0-9-]){re.escape(defined_id)}(?![A-Za-z0-9])"))
        for defined_id in defined_ids
    ]
    findings: list[Finding] = []
    for line_number, line in enumerate(work_files.draft_text.split("\n"), start=1):
        if _AUTHORING_COMMENT_MARK in line:
            findings.append(_error(DRAFT_FILE, f"line {line_number}", "carries an authoring comment"))

        for defined_id, id_pattern in id_patterns:
            if id_pattern.search(line):
                findings.append(_error(DRAFT_FILE, f"line {line_number}", f"carries the internal ID {defined_id}"))
    return findings


def check_stage(work_files: WorkFiles, stage: str) -> list[Finding]:
    """Return the errors that keep a work from a stage, beyond the structure that check_structure checks.

    The approve stage leaves out the review record, which lives in work.json:
    the caller adds that condition.
    """
    if stage == STAGE_OUTLINE:
        return _outline_stage_errors(work_files)

    if stage == STAGE_DRAFT:
        return [*_outline_stage_errors(work_files), *_draft_stage_errors(work_files)]

    if stage == STAGE_REVIEW:
        return _review_stage_errors(work_files)

    return [*_review_stage_errors(work_files), *_approve_stage_errors(work_files)]


def _outline_stage_errors(work_files: WorkFiles) -> list[Finding]:
    """Return what keeps the outline from starting: the readers, purpose and medium, a source, an intent."""
    findings: list[Finding] = []
    if not work_files.brief.exists:
        findings.append(_error(BRIEF_FILE, "file", "does not exist"))
    else:
        for key in missing_brief_keys(work_files):
            findings.append(_error(BRIEF_FILE, "head", f"'{key}' is empty"))

    if not work_files.sources.well_formed_ids():
        findings.append(_error(SOURCES_FILE, "file", "has no source"))

    if not active_intents(work_files):
        findings.append(_error(INTENT_FILE, "file", "has no intent that is not rejected"))
    return findings


def _draft_stage_errors(work_files: WorkFiles) -> list[Finding]:
    """Return what keeps the draft from starting: no chapter, or a required intent placed in no chapter."""
    findings: list[Finding] = []
    if chapter_count(work_files) == 0:
        findings.append(_error(OUTLINE_FILE, "file", "has no chapter"))

    placed_intent_ids: set[str] = set()
    for chapter in work_files.outline.items:
        placed_intent_ids.update(_well_formed_references(chapter.value("意図"), ("I",)))

    for item in active_intents(work_files):
        if is_required_intent(item) and item.item_id not in placed_intent_ids:
            findings.append(_error(OUTLINE_FILE, "file", f"places the required intent {item.item_id} in no chapter"))
    return findings


def _review_stage_errors(work_files: WorkFiles) -> list[Finding]:
    """Return what keeps a review from starting: an empty draft.

    No intent is needed, so that a draft alone (a work made from an existing draft) can be reviewed.
    """
    if not draft_body(work_files):
        return [_error(DRAFT_FILE, "file", "is empty")]

    return []


def _approve_stage_errors(work_files: WorkFiles) -> list[Finding]:
    """Return what keeps the author's approval, apart from the review record.

    The approval needs every BLOCKER fixed or dismissed, no MAJOR open or
    waiting, no evaluation asking for a revision, every required intent
    confirmed, and a draft free of internal IDs and authoring comments.
    """
    findings: list[Finding] = []
    blocker_count, major_count = unresolved_findings(work_files)
    if blocker_count:
        findings.append(_error(REVIEW_FILE, "findings", f"{blocker_count} BLOCKER not fixed or dismissed"))

    if major_count:
        findings.append(_error(REVIEW_FILE, "findings", f"{major_count} MAJOR open or waiting for the author"))

    for evaluation_key, value in review_evaluation(work_files).items():
        if resolve_choice(value, _EVALUATIONS) == EVALUATION_NEEDS_REVISION:
            findings.append(_error(REVIEW_FILE, "head", f"'{evaluation_key}' is '{EVALUATION_NEEDS_REVISION}'"))

    for item in active_intents(work_files):
        confirmation = intent_confirmation(item)
        if is_required_intent(item) and confirmation != INTENT_CONFIRMED:
            message = f"is required but not confirmed by the author ('確認: {confirmation or 'missing'}')"
            findings.append(_error(INTENT_FILE, item.item_id, message))

    findings.extend(draft_leaks(work_files))
    return findings
