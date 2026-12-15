"""Inspect and validate a project, or explicitly migrate its workflow tree."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Final

from migration_checks import backup_directory, check_references, is_preserved, target_path
from migration_references import apply_edits, plan_edits, restore_plan, save_record, verify_lfs
from workflow_paths import LEGACY_ROOT, MODERN_ROOT, child, kebab_name, uses_kebab, workflow_root

_SUMMARY: Final = Path(__file__).with_name("document-summary.js")


def _summary(project: Path, *, should_normalize: bool = False) -> dict[str, list[object]]:
    """Use the exact parser shipped to both panels, also for the staging tree."""
    result = subprocess.run(["node", str(_SUMMARY), str(project)], capture_output=True, encoding="utf-8")
    if result.returncode:
        raise ValueError(result.stderr)

    entries = json.loads(result.stdout)
    summary = {(kebab_name(name) if should_normalize else name): values for name, *values in entries}
    if len(summary) != len(entries):
        raise ValueError("Ambiguous feature names after normalization.")

    return summary


def _ignored(project: Path, paths: list[str]) -> None:
    """Check actual leaf paths, including local excludes and global Git ignore rules."""
    if not paths:
        return

    payload = ("\0".join(paths) + "\0").encode("utf-8")
    command = ["git", "check-ignore", "--no-index", "--stdin", "-z"]
    result = subprocess.run(command, cwd=project, input=payload, capture_output=True)
    if result.returncode == 1:
        return

    if result.returncode != 0:
        raise ValueError(result.stderr.decode("utf-8", errors="replace"))

    explanation = subprocess.run(
        [*command, "--verbose"],
        cwd=project,
        input=result.stdout,
        capture_output=True,
        check=True,
    )
    fields = explanation.stdout.decode("utf-8", errors="replace").split("\0")
    reasons = [
        f"{file} ({source}:{line} {pattern})"
        for source, line, pattern, file in zip(*[iter(fields)] * 4)
    ]
    raise ValueError("Git ignores workflow paths:\n" + "\n".join(reasons))


def _plan(source: Path, *, is_legacy_plan: bool = False) -> dict[Path, Path]:
    """Reject collisions before writing, even on a case-sensitive host."""
    paths: dict[Path, Path] = {}
    seen: set[str] = set()
    for directory, folders, files in os.walk(source, onerror=_raise_walk_error):
        for name in sorted(folders + files):
            entry = Path(directory) / name
            if entry.is_symlink() or entry.resolve() != entry.absolute() or name in (".git", ".gitignore"):
                raise ValueError(f"Review linked or nested repository data separately: {entry}")

            relative = entry.relative_to(source)
            target = (
                Path(*(kebab_name(part) for part in relative.parts))
                if is_legacy_plan
                else target_path(relative, entry.is_dir())
            )
            key = target.as_posix().casefold()
            if key in seen:
                raise ValueError(f"Name collision: {target}")

            seen.add(key)
            paths[relative] = target
    return paths


def _raise_walk_error(error: OSError) -> None:
    """Never silently omit an unreadable directory from the migration."""
    raise error


def _rewriter(paths: dict[Path, Path]) -> tuple[re.Pattern[str], dict[str, str]]:
    """Rewrite known paths in internal references without changing prose or IDs."""
    replacements = {LEGACY_ROOT.as_posix(): MODERN_ROOT.as_posix()}
    for original, target in paths.items():
        for index in range(len(original.parts)):
            old = Path(*original.parts[index:]).as_posix()
            new = Path(*target.parts[index:]).as_posix()
            if old != new and ("/" in old or original.suffix):
                replacements[old] = new

        if not original.suffix:
            replacements[original.as_posix() + "/"] = target.as_posix() + "/"

    pattern = "|".join(map(re.escape, sorted(replacements, key=len, reverse=True)))
    # Skip URLs as a unit so a matching basename does not rewrite external links.
    expression = r"[a-zA-Z][\w+.-]*://[^\s)\]>]+|(?<![\w.-])(" + pattern + r")(?![\w.-])"
    return re.compile(expression), replacements


def _fingerprints(source: Path, files: list[Path]) -> dict[Path, bytes]:
    """Catch concurrent edits before switching the active directory."""
    return {name: hashlib.sha256((source / name).read_bytes()).digest() for name in files}


def _migrate(project: Path, source: Path, should_apply: bool, has_accepted_references: bool) -> None:
    """Stage a complete tree and verify it before switching roots."""
    destination = project / MODERN_ROOT
    storage = backup_directory(project)
    active = storage / "active"
    backup = active / ("legacy" if source != destination else "modern")
    if not source.is_dir() or source.resolve() != source.absolute() or destination.resolve() != destination.absolute():
        raise ValueError("Run migration in the document repository, not through a link.")

    if (project / LEGACY_ROOT).exists() and destination.exists():
        raise ValueError("Both roots exist. Resolve links or conflicts first.")

    paths = _plan(source)

    files = [old for old in paths if (source / old).is_file()]
    if not files:
        raise ValueError("No documents found.")

    for old in files:
        print(f"{source / old} -> {destination / paths[old]}")

    if any((parent / ".git").exists() for parent in (project, *project.parents)):
        _ignored(project, [(destination / paths[old]).relative_to(project).as_posix() for old in files])
        _ignored(project, [(source / old).relative_to(project).as_posix() for old in files])
    else:
        print("No Git worktree detected. Ignore checks unavailable.")

    if source == destination and all(old.parts == new.parts for old, new in paths.items()):
        print("Already migrated.")
        return

    for existing in (project / ".workflow-backup", storage / "legacy", storage / "modern", active):
        if existing.exists() or existing.is_symlink():
            raise ValueError(f"Backup already exists: {existing}")

    protected = [path for path in files if is_preserved(path)]
    print(f"Preserving {len(protected)} files byte-for-byte.")
    references = check_references(project, source, paths, protected)
    edits = plan_edits(project, source, paths, references)
    if references and should_apply and not has_accepted_references:
        raise ValueError("Review references before applying. Explicit acknowledgement: --accept-references")

    fingerprints = _fingerprints(source, files)
    before = _summary(project, should_normalize=True)
    if not should_apply:
        print(f"Dry run. Backup on apply: {backup}")
        return

    with tempfile.TemporaryDirectory(dir=project) as temporary:
        staging = Path(temporary) / MODERN_ROOT
        staging.mkdir(parents=True)
        pattern, replacements = _rewriter(paths)
        for old, new in paths.items():
            output = staging / new
            if (source / old).is_dir():
                output.mkdir(parents=True, exist_ok=True)
                continue

            content = (source / old).read_bytes()
            if not is_preserved(old) and old.suffix.lower() in (".md", ".html"):
                text = content.decode("utf-8")
                rewritten = pattern.sub(lambda match: replacements.get(match[1], match[0]), text)
                content = rewritten.encode("utf-8")
            output.write_bytes(content)

        for original in protected:
            if hashlib.sha256((staging / paths[original]).read_bytes()).digest() != fingerprints[original]:
                raise ValueError(f"Protected file changed: {original}")

        if before != _summary(Path(temporary), should_normalize=True):
            raise ValueError("Migration changes parsed workflow state.")

        if _plan(source) != paths or fingerprints != _fingerprints(source, files):
            raise ValueError("Source changed during migration.")

        destination.parent.mkdir(exist_ok=True)
        active.mkdir(parents=True)
        try:
            save_record(active, edits, project, [(source / path).relative_to(project).as_posix() for path in files])
            with apply_edits(project, edits):
                source.rename(backup)
                try:
                    staging.rename(destination)
                except BaseException:
                    # Keep the original tree available if activation fails.
                    backup.rename(source)
                    raise
        except BaseException:
            # Retain the journal for diagnosis without blocking a retry after a successful rollback.
            if not backup.exists():
                active.rename(Path(tempfile.mkdtemp(prefix="failed-", dir=storage)) / "record")
            raise
    print(f"Verified {len(files)} files. Original tree retained at {backup}")


def _restore(project: Path, source: Path, should_apply: bool) -> None:
    """Restore the original layout and archive the current tree without overwriting either."""
    if source != project / MODERN_ROOT or not source.is_dir() or source.resolve() != source:
        raise ValueError("Restore requires a local .agents/workflow directory.")

    storage = backup_directory(project)
    previous = project / ".workflow-backup"
    active = storage / "active"
    if active.is_symlink() or active.resolve() != active:
        raise ValueError(f"Unsafe backup directory: {active}")
    candidates = [
        path for path in (active / "legacy", active / "modern", storage / "legacy", storage / "modern", previous)
        if path.exists() or path.is_symlink()
    ]
    if len(candidates) != 1:
        raise ValueError("Restore requires exactly one backup.")

    backup = candidates[0]
    if not backup.is_dir() or backup.is_symlink() or backup.resolve() != backup:
        raise ValueError(f"Invalid backup: {backup}")

    destination = (source if backup.name == "modern" else project / LEGACY_ROOT)
    if destination != source and (destination.exists() or destination.is_symlink()):
        raise ValueError(f"Restore destination exists: {destination}")

    originals = _plan(backup, is_legacy_plan=backup == previous)
    current = _plan(source, is_legacy_plan=backup == previous)
    files = [path for path in originals if (backup / path).is_file()]
    expected = {originals[path].as_posix() for path in files}
    actual = {path.as_posix() for path in current if (source / path).is_file()}
    if not files or expected != actual:
        raise ValueError(f"Backup and current file sets differ: {sorted(expected ^ actual)[:10]}")

    for path in files:
        if is_preserved(path) and (backup / path).read_bytes() != (source / originals[path]).read_bytes():
            raise ValueError(f"Protected content differs: {path}")

    edits: dict[Path, tuple[bytes, bytes]] = {}
    expected_lfs: list[str] = []
    names = [(destination / path).relative_to(project).as_posix() for path in files]
    if backup.parent == active:
        edits, expected_lfs = restore_plan(project, active, destination, originals, names)
    else:
        print("No external record in this older backup. Check external references and LFS manually.")
    print(f"Restore {len(files)} files: {backup} -> {destination}")
    print(f"Archive current tree under {storage}. Git index is unchanged.")
    if backup == previous:
        print("Legacy backup: assuming the original root was .ai-work. Verify before applying.")
    if not should_apply:
        return

    storage.mkdir(parents=True, exist_ok=True)
    archive = Path(tempfile.mkdtemp(prefix="restored-", dir=storage)) / "workflow"
    with apply_edits(project, edits):
        source.rename(archive)
        try:
            backup.rename(destination)
            try:
                if backup.parent == active:
                    verify_lfs(project, expected_lfs)
                    active.rename(archive.parent / "record")
            except BaseException:
                # Undo the directory switch before rolling back the external files.
                destination.rename(backup)
                raise
        except BaseException:
            archive.rename(source)
            raise
    print(f"Retained pre-restore tree at {archive}")
    if any((parent / ".git").exists() for parent in (project, *project.parents)):
        subprocess.run(["git", "--no-optional-locks", "status", "--short"], cwd=project, check=True)


def main() -> int:
    """Report the active layout, validate state, or preview and apply a migration."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("inspect", "status", "validate", "migrate"))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true", help="preview migration (default)")
    parser.add_argument("--restore", action="store_true", help="restore workflow and archive the current tree")
    parser.add_argument("--accept-references", action="store_true", help="acknowledge outstanding references")
    arguments = parser.parse_args()
    if arguments.action != "migrate" and (
        arguments.apply or
        arguments.dry_run or
        arguments.restore or
        arguments.accept_references
    ):
        parser.error("migration options require migrate")
    if arguments.accept_references and (arguments.restore or not arguments.apply):
        parser.error("--accept-references requires a forward migration with --apply")

    project = Path.cwd().resolve()
    source = workflow_root(project)
    if arguments.action == "migrate":
        if arguments.restore:
            _restore(project, source, arguments.apply)
        else:
            _migrate(project, source, arguments.apply, arguments.accept_references)
    elif arguments.action == "inspect":
        print(f"root={source} kebab={uses_kebab(source)} features={child(source, 'Features')}")
        for folder in ("Knowledge", "ADRs", "Specs"):
            print(child(source, folder))
    elif arguments.action == "status":
        print(json.dumps(_summary(project), ensure_ascii=False, indent=2))
    else:
        if not source.is_dir():
            raise ValueError(f"Missing workflow directory: {source}")

        print(f"Validated {len(_summary(project))} features in {source}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
