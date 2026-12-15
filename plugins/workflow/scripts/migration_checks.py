"""Keep project originals intact and report dependencies outside managed prose."""

import hashlib
import os
import re
import subprocess
from pathlib import Path
from typing import Final

from workflow_paths import MODERN_ROOT, kebab_name

_PROTECTED: Final = ("sources", "assets", "originals", "media", "attachments")
_DOCUMENTS: Final = (".md", ".html")
_CONFIGS: Final = (".json", ".jsonc", ".ini", ".toml", ".yaml", ".yml", ".xml", ".txt", ".cfg", ".csv")
_BINARIES: Final = (".uasset", ".umap")
_SKIP: Final = (
    ".git",
    ".workflow-backup",
    ".workflow-history",
    "node_modules",
    "__pycache__",
    ".venv",
    "Binaries",
    "DerivedDataCache",
    "Intermediate",
    "Saved",
)


def is_preserved(relative: Path) -> bool:
    """Do not rewrite original records, machine-readable data or media."""
    return relative.suffix.lower() not in _DOCUMENTS or any(
        part.casefold() in _PROTECTED for part in relative.parts[:-1]
    )


def target_path(relative: Path, is_directory: bool) -> Path:
    """Normalize the collection name but preserve its entire internal namespace."""
    parts = relative.parts
    for index, part in enumerate(parts):
        if part.casefold() in _PROTECTED and (is_directory or index < len(parts) - 1):
            return Path(*(kebab_name(name) for name in parts[:index + 1]), *parts[index + 1:])

    if not is_directory and is_preserved(relative):
        return Path(*(kebab_name(name) for name in parts[:-1]), relative.name)

    return Path(*(kebab_name(name) for name in parts))


def backup_directory(project: Path) -> Path:
    """Use private per-worktree Git storage, including for nested projects."""
    if any((parent / ".git").exists() for parent in (project, *project.parents)):
        result = subprocess.run(
            ["git", "rev-parse", "--absolute-git-dir"],
            cwd=project,
            check=True,
            capture_output=True,
            encoding="utf-8",
        )
        identifier = hashlib.sha256(project.as_posix().encode("utf-8")).hexdigest()[:16]
        storage = Path(result.stdout.strip()).resolve() / "workflow-backups" / identifier
    else:
        storage = project / ".workflow-history"

    if storage.resolve() != storage.absolute() or storage.is_symlink():
        raise ValueError(f"Refusing linked backup storage: {storage}")
    return storage


def _contains_reference(path: Path, needles: tuple[bytes, ...]) -> bool:
    """Scan large binaries in chunks, including matches spanning a chunk boundary."""
    overlap = max(map(len, needles)) - 1
    previous = b""
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            data = previous + chunk
            if any(needle in data for needle in needles):
                return True
            previous = data[-overlap:]
    return False


def _raise_error(error: OSError) -> None:
    raise error


def check_references(project: Path, source: Path, paths: dict[Path, Path], protected: list[Path]) -> set[Path]:
    """Report explicit root references and relative links leaving preserved collections."""
    prefix = source.relative_to(project).as_posix()
    needles = tuple(
        spelling.encode(encoding)
        for spelling in {prefix, prefix.replace("/", "\\")}
        for encoding in ("utf-8", "utf-16-le")
    )
    affected: set[Path] = set()
    scanned = 0
    for directory, folders, files in os.walk(project, onerror=_raise_error):
        parent = Path(directory)
        folders[:] = [
            folder for folder in folders
            if folder not in _SKIP and
            parent / folder != source and
            (parent / folder).resolve() == parent / folder
        ]
        for name in files:
            path = parent / name
            if path.is_symlink() or (
                path.suffix.lower() not in (*_CONFIGS, *_DOCUMENTS, *_BINARIES) and
                name not in (".gitattributes", ".gitignore")
            ):
                continue
            scanned += 1
            if _contains_reference(path, needles):
                affected.add(path.relative_to(project))

    for relative, target in paths.items():
        path = source / relative
        if not path.is_file() or path.suffix.lower() not in (*_CONFIGS, *_DOCUMENTS):
            continue
        scanned += 1
        if relative in protected and _contains_reference(path, needles):
            affected.add(path.relative_to(project))
        if path.suffix.lower() not in _DOCUMENTS:
            continue
        for link in re.findall(r"\]\(([^)\n#]+)", path.read_text(encoding="utf-8-sig", errors="replace")):
            if "://" in link or Path(link).is_absolute():
                continue
            old = Path(os.path.normpath(relative.parent / link))
            new = Path(os.path.normpath(target.parent / link))
            if old not in paths and old.suffix and ".." not in old.parts and not (source / old).exists():
                print(f"Pre-existing unresolved link: {relative}: {link}")
            if relative in protected and old in paths and paths[old].parts != new.parts:
                print(f"Protected link: {relative}: {link} -> {paths[old]}")
                affected.add(path.relative_to(project))

    for path in sorted(affected):
        print(f"Review reference: {path}")
    print(f"Reference scan: {scanned} files, {len(affected)} to review.")
    if any("code-style" in path.parts for path in affected):
        print("Regenerate code-style rules from updated overrides.")
    return affected
