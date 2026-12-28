"""Resolve workflow paths without changing a project's layout."""

import re
from pathlib import Path
from typing import Final

MODERN_ROOT: Final = Path(".agents/workflow")
LEGACY_ROOT: Final = Path(".ai-work")

# Only the leading run of padded numbers belongs to a bundle. Later digits are title words.
BACKLOG_PREFIX: Final = re.compile(r"[Bb]-[0-9]+(?:-[0-9]{3,}(?![A-Za-z0-9]))*")


def backlog_identifiers(prefix: str) -> list[str]:
    """Expand a compact feature prefix such as b-001-002 into individual registry IDs."""
    return [f"B-{number}" for number in prefix.split("-")[1:]]


def kebab_name(name: str) -> str:
    """Preserve extensions and split acronym boundaries in project document names."""
    if name.startswith(".") or name == "README.md":
        return name

    words = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1-\2", name.replace("ADRs", "Adrs"))
    separated = re.sub(r"([a-z0-9])([A-Z])", r"\1-\2", words)
    return re.sub(r"[-_ ]+", "-", separated).lower()


def workflow_root(project: Path) -> Path:
    """Reject conflicting trees, including broken links, before any writes."""
    modern = project / MODERN_ROOT
    legacy = project / LEGACY_ROOT
    for candidate in (modern, legacy):
        if (candidate.exists() or candidate.is_symlink()) and not candidate.is_dir():
            raise ValueError(f"Invalid workflow root: {candidate}")

    if modern.exists() and legacy.exists() and not modern.samefile(legacy):
        raise ValueError(f"Conflicting workflow roots: {modern}, {legacy}")

    return (legacy if legacy.exists() and not modern.exists() else modern)


# Logical stems shared by both layouts. Resolve their extension only for files.
_DOCUMENT_STEMS: Final = ("Tasks", "Checks", "Architecture", "Decisions", "Notes", "Backlog", "DecisionsTbd")
_DIRECTORIES: Final = ("Features", "Knowledge", "ADRs", "Specs")


def uses_kebab(directory: Path) -> bool:
    """Use the closest sibling convention, then the root default for empty projects."""
    for parent in (directory, *directory.parents):
        if parent.is_dir():
            names = {entry.name for entry in parent.iterdir()}
            for original in (*_DIRECTORIES, *(f"{stem}.md" for stem in _DOCUMENT_STEMS)):
                if original in names or kebab_name(original) in names:
                    return original not in names

        if parent.name in ("Features", "Knowledge", ".ai-work"):
            return False

        if parent.name in ("features", "knowledge") or parent.parts[-2:] == MODERN_ROOT.parts:
            return True

    return False


def child(directory: Path, name: str) -> Path:
    """Prefer an existing spelling even in a partially moved tree."""
    names = ({entry.name for entry in directory.iterdir()} if directory.is_dir() else set())
    modern = kebab_name(name)
    if modern != name and {modern, name} <= names:
        raise ValueError(f"Conflicting names under {directory}: {name}, {modern}")

    if modern in names or (name not in names and uses_kebab(directory)):
        return directory / modern

    return directory / name


def workflow_path(project: Path, *parts: str) -> Path:
    """Resolve logical segments, including archives and missing ledgers."""
    current = workflow_root(project)
    for part in parts:
        current = child(current, part)
    return current
