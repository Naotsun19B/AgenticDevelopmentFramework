"""Journal external workflow path edits without touching the Git index."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Final

from workflow_paths import MODERN_ROOT

_RECORD: Final = "references.json"
_PRIMARY: Final = ("AGENTS.md", "CLAUDE.md", ".gitattributes")
_OVERRIDES: Final = Path(".agents/code-style/overrides")


def _supported(relative: Path) -> bool:
    """Never treat the backup as authority to write arbitrary project files."""
    return (
        relative.as_posix() in _PRIMARY or
        (relative.parent == _OVERRIDES and relative.suffix == ".md") or
        (relative.parent == Path("Config") and relative.suffix == ".ini" and relative.name.startswith("Default"))
    )


def _read(project: Path, relative: Path) -> bytes:
    path = project / relative
    if (
        not _supported(relative) or
        not path.is_file() or
        path.resolve() != path or
        path.is_symlink() or
        path.stat().st_nlink != 1
    ):
        raise ValueError(f"Missing or unsafe external file: {relative}")
    return path.read_bytes()


def _rewriter(prefix: str, paths: dict[Path, Path]) -> Callable[[bytes], bytes]:
    """Use the same restricted transformation to check the journal on restore."""
    mapping = {prefix: MODERN_ROOT.as_posix()}
    for original, target in paths.items():
        mapping[f"{prefix}/{original.as_posix()}"] = (MODERN_ROOT / target).as_posix()

    pattern = re.compile(
        r"[a-zA-Z][\w+.-]*://[^\s)\]>]+|(?<![\w./\\-])(" +
        "|".join(map(re.escape, sorted(mapping, key=len, reverse=True))) +
        r")(?![\w.-])"
    )

    def rewrite(content: bytes) -> bytes:
        return pattern.sub(lambda match: mapping.get(match[1], match[0]), content.decode("utf-8")).encode("utf-8")

    return rewrite


def plan_edits(
    project: Path,
    source: Path,
    paths: dict[Path, Path],
    references: set[Path],
) -> dict[Path, tuple[bytes, bytes]]:
    """Rewrite only rooted workflow references, leaving unrelated names and URLs alone."""
    rewrite = _rewriter(source.relative_to(project).as_posix(), paths)
    edits: dict[Path, tuple[bytes, bytes]] = {}
    for relative in sorted(references):
        if not _supported(relative):
            continue

        before = _read(project, relative)
        after = rewrite(before)
        if before != after:
            print(f"Journal external edit: {relative}")
            edits[relative] = (before, after)
    return edits


def _lfs_paths(project: Path, names: list[str]) -> list[str]:
    if not names or not any((parent / ".git").exists() for parent in (project, *project.parents)):
        return []
    result = subprocess.run(
        ["git", "check-attr", "-z", "--stdin", "filter"],
        cwd=project,
        input=("\0".join(names) + "\0").encode("utf-8"),
        capture_output=True,
        check=True,
    )
    fields = result.stdout.decode("utf-8").split("\0")
    return [name for name, _, value in zip(*[iter(fields)] * 3) if value == "lfs"]


def save_record(directory: Path, edits: dict[Path, tuple[bytes, bytes]], project: Path, files: list[str]) -> None:
    """Save exact worktree bytes, including local edits, BOM and line endings."""
    entries = {
        path.as_posix(): {
            "before": before.decode("utf-8"),
            "after": after.decode("utf-8"),
        }
        for path, (before, after) in edits.items()
    }
    data = {"files": entries, "lfs": _lfs_paths(project, files)}
    payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
    with (directory / _RECORD).open("xb") as stream:
        envelope = {"sha256": hashlib.sha256(payload).hexdigest(), "data": data}
        stream.write(json.dumps(envelope, ensure_ascii=False, indent=2).encode("utf-8"))


def restore_plan(
    project: Path,
    directory: Path,
    destination: Path,
    paths: dict[Path, Path],
    files: list[str],
) -> tuple[dict[Path, tuple[bytes, bytes]], list[str]]:
    """Check all external files before moving the first directory."""
    record = directory / _RECORD
    if not record.is_file() or record.resolve() != record:
        raise ValueError(f"Missing or linked migration record: {record}")
    envelope = json.loads(record.read_bytes())
    if not isinstance(envelope, dict) or not isinstance(envelope.get("data"), dict):
        raise ValueError("Invalid migration record.")
    data = envelope["data"]
    payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
    if hashlib.sha256(payload).hexdigest() != envelope.get("sha256"):
        raise ValueError("Damaged migration record.")

    edits: dict[Path, tuple[bytes, bytes]] = {}
    conflicts: list[str] = []
    rewrite = _rewriter(destination.relative_to(project).as_posix(), paths)
    for name, entry in data["files"].items():
        path = Path(name)
        before = entry["before"].encode("utf-8")
        after = entry["after"].encode("utf-8")
        if rewrite(before) != after:
            raise ValueError(f"Unexpected change in migration record: {path}")
        current = _read(project, path)
        if current == before:
            print(f"Already restored: {path}")
        elif current == after:
            print(f"Restore external file: {path}")
            edits[path] = (after, before)
        else:
            conflicts.append(name)

    if conflicts:
        raise ValueError("External edits conflict with restore: " + ", ".join(conflicts))
    if not set(data["lfs"]).issubset(files):
        raise ValueError("Unexpected LFS paths in migration record.")
    return edits, data["lfs"]


def verify_lfs(project: Path, expected: list[str]) -> None:
    """Confirm the original LFS filters are active after restoring attributes."""
    missing = set(expected) - set(_lfs_paths(project, expected))
    if missing:
        raise ValueError(f"Missing restored Git LFS attributes: {sorted(missing)[:10]}")
    print(f"Verified original LFS filters: {len(expected)}")


def _replace(project: Path, relative: Path, expected: bytes, replacement: bytes) -> None:
    path = project / relative
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        temporary = Path(directory) / path.name
        temporary.write_bytes(replacement)
        shutil.copymode(path, temporary)
        if _read(project, relative) != expected:
            raise ValueError(f"Concurrent external edit: {relative}")
        os.replace(temporary, path)


@contextmanager
def apply_edits(project: Path, edits: dict[Path, tuple[bytes, bytes]]) -> Iterator[None]:
    """Roll back completed replacements if the tree switch or verification fails."""
    applied: list[Path] = []
    try:
        for relative, (before, after) in edits.items():
            _replace(project, relative, before, after)
            applied.append(relative)
        yield
    except BaseException:
        # Include interruptions so a cancelled switch cannot leave half the references migrated.
        for relative in reversed(applied):
            before, after = edits[relative]
            _replace(project, relative, after, before)
        raise
