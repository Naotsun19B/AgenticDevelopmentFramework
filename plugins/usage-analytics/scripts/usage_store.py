"""Persist normalized events and resume file imports transactionally."""

from __future__ import annotations

import importlib.util
import json
import os
import sqlite3
import subprocess
from urllib.parse import urlsplit
from collections.abc import Callable
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from time import monotonic, sleep
from types import ModuleType
from typing import Any, BinaryIO, Final

from usage_events import TOKEN_FIELDS, UsageEvent, digest, object_value

SCHEMA_VERSION: Final = 2
_PROJECT_SCHEMA: Final = """
CREATE TABLE IF NOT EXISTS project_names (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL
) WITHOUT ROWID;
"""
_ANCHOR_BYTES: Final = 4096
_PROGRESS_INTERVAL_SECONDS: Final = 2
_DATABASE_TIMEOUT_SECONDS: Final = 30
_SCHEMA: Final = """
CREATE TABLE IF NOT EXISTS events (
    adapter TEXT NOT NULL,
    identity TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    session TEXT,
    parent TEXT,
    provider TEXT,
    model TEXT,
    project TEXT,
    subagent INTEGER,
    granularity TEXT NOT NULL,
    measurement TEXT NOT NULL,
    input INTEGER,
    output INTEGER,
    cache_read INTEGER,
    cache_write INTEGER,
    reasoning INTEGER,
    total INTEGER,
    source_counters TEXT NOT NULL,
    PRIMARY KEY (adapter, identity)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS events_by_timestamp ON events(timestamp);
CREATE INDEX IF NOT EXISTS events_by_project ON events(project, timestamp);
CREATE INDEX IF NOT EXISTS events_by_model ON events(model, timestamp);
CREATE TABLE IF NOT EXISTS checkpoints (
    adapter TEXT NOT NULL,
    file_key TEXT NOT NULL,
    signature TEXT NOT NULL,
    offset INTEGER NOT NULL,
    anchor TEXT NOT NULL,
    state TEXT NOT NULL,
    issues INTEGER NOT NULL,
    tail INTEGER NOT NULL,
    PRIMARY KEY (adapter, file_key)
) WITHOUT ROWID;
"""
_UPSERT: Final = """
INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(adapter, identity) DO UPDATE SET
    timestamp = MIN(events.timestamp, excluded.timestamp),
    session = COALESCE(events.session, excluded.session),
    parent = COALESCE(events.parent, excluded.parent),
    provider = COALESCE(events.provider, excluded.provider),
    model = COALESCE(events.model, excluded.model),
    project = COALESCE(events.project, excluded.project),
    subagent = COALESCE(events.subagent, excluded.subagent),
    input = COALESCE(excluded.input, events.input),
    output = COALESCE(excluded.output, events.output),
    cache_read = COALESCE(excluded.cache_read, events.cache_read),
    cache_write = COALESCE(excluded.cache_write, events.cache_write),
    reasoning = COALESCE(excluded.reasoning, events.reasoning),
    total = COALESCE(excluded.total, events.total),
    source_counters = excluded.source_counters
WHERE (excluded.output IS NOT NULL AND (events.output IS NULL OR excluded.output > events.output))
    OR (excluded.output IS events.output AND excluded.source_counters >= events.source_counters)
"""


def _enable_wal(database: sqlite3.Connection) -> None:
    """Retry the journal-mode transition when a concurrent first opener holds the database."""
    deadline = monotonic() + _DATABASE_TIMEOUT_SECONDS
    while True:
        try:
            database.execute("PRAGMA journal_mode = WAL").fetchone()
            return
        except sqlite3.OperationalError as error:
            # Changing journal mode can return SQLITE_BUSY without using SQLite's busy timeout.
            if error.sqlite_errorcode != sqlite3.SQLITE_BUSY or monotonic() >= deadline:
                raise
            sleep(0.05)


def open_store(path: Path) -> sqlite3.Connection:
    """Open the private usage database and initialize its versioned schema."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    database = sqlite3.connect(path, timeout=_DATABASE_TIMEOUT_SECONDS)
    database.row_factory = sqlite3.Row
    try:
        version = database.execute("PRAGMA user_version").fetchone()[0]
        if version not in (0, 1, SCHEMA_VERSION):
            raise ValueError(f"Unsupported usage database schema {version}")
        if version == 0:
            _enable_wal(database)
        if version < SCHEMA_VERSION:
            database.executescript(
                f"BEGIN IMMEDIATE;\n{_SCHEMA}\n{_PROJECT_SCHEMA}\nPRAGMA user_version = {SCHEMA_VERSION};\nCOMMIT;"
            )
    except (ValueError, sqlite3.Error):
        database.close()
        raise

    return database


def backup_store(database: sqlite3.Connection, path: Path) -> None:
    """Write a consistent standalone SQLite backup without overwriting another file."""
    with path.open("xb"):
        pass
    with closing(sqlite3.connect(path)) as destination:
        database.backup(destination)


def load_adapters(script_directory: Path) -> tuple[ModuleType, ...]:
    """Load the adapters from the deployed runtime or a repository checkout."""
    packaged_paths = tuple(sorted((script_directory / "adapters").glob("*.py")))
    checkout = script_directory.parents[2] / "harnesses"
    paths = packaged_paths or tuple(sorted(checkout.glob("*/core/usage-analytics/usage_adapter.py")))
    modules = []
    for index, path in enumerate(paths):
        specification = importlib.util.spec_from_file_location(f"usage_adapter_{index}", path)
        if specification is None or specification.loader is None:
            raise ValueError("Cannot load usage adapter")
        module = importlib.util.module_from_spec(specification)
        specification.loader.exec_module(module)
        modules.append(module)

    return tuple(modules)


def _path_key(directory: str) -> str:
    """Normalize conventional Windows and WSL paths for configured aliases."""
    normalized = directory.replace("\\", "/").rstrip("/")
    if len(normalized) > 7 and normalized.startswith("/mnt/") and normalized[6] == "/":
        normalized = normalized[5] + ":" + normalized[6:]
    if len(normalized) >= 2 and normalized[1] == ":":
        return normalized.casefold()

    return normalized


def _stable_project(directory: str) -> tuple[str | None, str | None]:
    """Resolve a stable ID and a private display name without saving Git URLs."""
    root = Path(directory)
    if not root.is_absolute() or not root.is_dir():
        return None, None

    repository = _local_project_root(root)
    if repository is not None:
        return digest(_path_key(str(repository.resolve()))), repository.name

    try:
        common = subprocess.run(
            ["git", "-C", directory, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, encoding="utf-8", errors="replace", timeout=5, check=False,
        )
        if common.returncode != 0:
            return None, None

        remote = subprocess.run(
            ["git", "-C", directory, "config", "--get", "remote.origin.url"],
            capture_output=True, encoding="utf-8", errors="replace", timeout=5, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None, None

    # Paths and remotes may carry private names or credentials.
    repository_remote = remote.stdout.strip()
    if repository_remote.startswith(("https://", "http://", "ssh://", "git@")):
        remote_path = (
            repository_remote.partition(":")[2] if repository_remote.startswith("git@")
            else urlsplit(repository_remote).path
        )
        name = remote_path.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git")
        return digest(repository_remote.removesuffix(".git")), name or None

    common_path = Path(common.stdout.strip())
    name = common_path.parent.name if common_path.name == ".git" else common_path.name
    return digest(_path_key(str(common_path))), name or None


def _local_project_root(directory: Path) -> Path | None:
    """Find an explicit workspace or project marker without connecting to a source-control server."""
    configured_marker = os.environ.get("P4CONFIG", ".p4config")
    markers = {".p4config"}
    if configured_marker and Path(configured_marker).name == configured_marker and configured_marker not in (".", ".."):
        markers.add(configured_marker)

    for parent in (directory, *directory.parents):
        # Preserve the existing Git identity at the nearest repository boundary.
        if (parent / ".git").exists():
            return None
        if (parent / ".lore").is_dir() or any((parent / marker).is_file() for marker in markers):
            return parent
        if any(parent.glob("*.uproject")) or any(parent.glob("*.uefnproject")):
            return parent
    return None


class ProjectResolver:
    """Resolve configured aliases and exclusions before an event enters storage."""

    def __init__(self, config: dict[str, Any]) -> None:
        # Explicit aliases may point multiple worktree directories at one project.
        self._aliases = {
            _path_key(directory): name
            for directory, name in object_value(config.get("projects")).items()
            if isinstance(name, str) and name
        }
        # Nested explicit mappings take priority over enclosing projects.
        self._alias_roots = tuple(sorted(self._aliases, key=len, reverse=True))

        # These exclusions match a configured directory and its descendants.
        self._excluded_directories = tuple(
            _path_key(directory)
            for directory in config.get("exclude_directories", ())
            if isinstance(directory, str) and _path_key(directory)
        )

        # Project cache keeps Git queries out of the per-event hot path.
        self._cache: dict[str, tuple[str | None, str | None]] = {}

        # Pending display names are inserted with the events that discovered them.
        self._names: dict[str, str] = {}

        # Project IDs can also be excluded across every checkout.
        self.excluded_projects = tuple(
            project for project in config.get("exclude_projects", ()) if isinstance(project, str) and project
        )

    def resolve(self, directory: str | None) -> tuple[str | None, bool]:
        """Return a project ID and whether the event is excluded."""
        if directory is None:
            return None, False

        directory_key = _path_key(directory)
        if any(directory_key == root or directory_key.startswith(root + "/") for root in self._excluded_directories):
            return None, True

        if directory_key not in self._cache:
            alias = next(
                (self._aliases[root] for root in self._alias_roots
                 if directory_key == root or directory_key.startswith(root + "/")),
                None,
            )
            self._cache[directory_key] = (alias, alias) if alias else _stable_project(directory)

        project, name = self._cache[directory_key]
        if project and name and project not in self.excluded_projects:
            self._names.setdefault(project, name)
        return project, project in self.excluded_projects

    def save_names(self, database: sqlite3.Connection) -> None:
        """Save discovered names without changing event identities."""
        database.executemany("INSERT OR IGNORE INTO project_names VALUES (?, ?)", self._names.items())
        self._names.clear()


def _anchor(stream: BinaryIO, offset: int) -> str:
    """Fingerprint the file start and the last committed part of the prefix."""
    stream.seek(0)
    head = stream.read(min(offset, _ANCHOR_BYTES))
    stream.seek(max(0, offset - _ANCHOR_BYTES))
    tail = stream.read(min(offset, _ANCHOR_BYTES))
    stream.seek(offset)
    return sha256(head + tail).hexdigest()


def _values(adapter: str, event: UsageEvent, project: str | None) -> tuple[Any, ...]:
    """Bind the allowlisted event fields without saving paths or source text."""
    return (
        adapter, digest(event.identity), event.timestamp,
        digest(event.session) if event.session else None,
        digest(event.parent) if event.parent else None,
        event.provider, event.model, project, event.is_subagent, event.granularity, event.measurement,
        *(event.tokens.get(name) for name in TOKEN_FIELDS),
        json.dumps(event.source_counters, sort_keys=True, separators=(",", ":")),
    )


def _import_file(
    database: sqlite3.Connection, adapter: ModuleType, path: Path, resolver: ProjectResolver, policy: str,
) -> tuple[int, int, int]:
    """Commit a stable file prefix and adapter state together, under one writer transaction."""
    file_key = digest(os.path.normcase(str(path)))
    with database, path.open("rb") as stream:
        database.execute("BEGIN IMMEDIATE")
        before = os.fstat(stream.fileno())
        signature = f"{adapter.ADAPTER_VERSION}:{policy}:{before.st_ino}:{before.st_size}:{before.st_mtime_ns}"
        checkpoint = database.execute(
            "SELECT * FROM checkpoints WHERE adapter = ? AND file_key = ?", (adapter.ADAPTER_ID, file_key),
        ).fetchone()
        if checkpoint is not None and checkpoint["signature"] == signature:
            return 0, checkpoint["issues"], checkpoint["tail"]

        offset = 0
        issues = 0
        initial_state = getattr(adapter, "initial_state", None)
        state: dict[str, Any] = (initial_state(path) if initial_state is not None else {})
        checkpoint_prefix = f"{adapter.ADAPTER_VERSION}:{policy}:{before.st_ino}:"
        if (
            checkpoint is not None and checkpoint["signature"].startswith(checkpoint_prefix) and
            checkpoint["offset"] < before.st_size and
            _anchor(stream, checkpoint["offset"]) == checkpoint["anchor"]
        ):
            offset = checkpoint["offset"]
            issues = checkpoint["issues"]
            state = json.loads(checkpoint["state"])

        stream.seek(offset)
        seen = 0
        while offset < before.st_size:
            line = stream.readline(before.st_size - offset)
            if not line.endswith(b"\n"):
                break
            offset += len(line)
            if line.lstrip().startswith(b"{") and not adapter.is_candidate(line):
                continue
            try:
                record = json.loads(line)
            except (ValueError, UnicodeError):
                issues += 1
                continue

            event, has_issue = adapter.read_event(object_value(record), state)
            issues += int(has_issue)
            if event is not None:
                project, is_excluded = resolver.resolve(event.directory)
                if not is_excluded:
                    database.execute(_UPSERT, _values(adapter.ADAPTER_ID, event, project))
                    seen += 1

        resolver.save_names(database)
        tail = before.st_size - offset
        database.execute(
            "INSERT OR REPLACE INTO checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (adapter.ADAPTER_ID, file_key, signature, offset, _anchor(stream, offset),
             json.dumps(state, separators=(",", ":")), issues, tail),
        )
        return seen, issues, tail


def latest_event_timestamps(database: sqlite3.Connection) -> dict[str, str]:
    """Return the newest stored UTC timestamp of each adapter that has imported records."""
    return {
        row["adapter"]: row["latest"]
        for row in database.execute("SELECT adapter, MAX(timestamp) AS latest FROM events GROUP BY adapter")
    }


def _is_modified_since(path: Path, threshold: float) -> bool:
    """Tell whether a log file changed at or after the threshold, without opening the file.

    A file whose metadata cannot be read stays among the targets, so the import reports it
    as unreadable instead of silently leaving it out.
    """
    try:
        return path.stat().st_mtime >= threshold
    except OSError:
        return True


def import_logs(
    database: sqlite3.Connection,
    adapters: tuple[ModuleType, ...],
    configured_roots: dict[str, list[Path]],
    config: dict[str, Any],
    progress: Callable[[str, int, int], None] | None = None,
    modified_since: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Scan configured roots and import only new or changed file prefixes.

    When modified_since is given, each adapter whose ID it maps to an epoch time reads only
    the files modified at or after that time; adapters missing from it read every file.
    """
    resolver = ProjectResolver(config)
    # Publication and display settings never invalidate import checkpoints.
    import_config = {key: value for key, value in config.items() if key not in ("share_projects", "project_labels")}
    policy = digest(json.dumps(
        {"project_identity_version": 2, "config": import_config, "p4config": os.environ.get("P4CONFIG")},
        sort_keys=True,
    ))
    results = {}
    for adapter in adapters:
        roots = configured_roots.get(adapter.ADAPTER_ID)
        if roots is None:
            roots = list(adapter.default_roots()) if not configured_roots else []

        paths: set[Path] = set()
        missing_roots = 0
        for supplied_root in roots:
            root = supplied_root.expanduser().resolve()
            if root.is_file():
                paths.add(root)
            elif root.is_dir():
                paths.update(
                    path.resolve() for path in root.rglob("*.jsonl")
                    if path.is_file() and path.resolve().is_relative_to(root)
                )
            else:
                missing_roots += 1

        found_files = len(paths)
        threshold = (modified_since or {}).get(adapter.ADAPTER_ID)
        if threshold is not None:
            # Files untouched since the threshold hold no records newer than those already stored.
            paths = {path for path in paths if _is_modified_since(path, threshold)}

        imported = 0
        issues = 0
        partial_files = 0
        unreadable_files = 0
        total_files = len(paths)
        next_progress_at = 0.0
        if progress is not None and roots:
            progress(adapter.ADAPTER_ID, 0, total_files)
            next_progress_at = monotonic() + _PROGRESS_INTERVAL_SECONDS
        for index, path in enumerate(sorted(paths), start=1):
            try:
                count, file_issues, tail = _import_file(database, adapter, path, resolver, policy)
            except OSError:
                unreadable_files += 1
            else:
                imported += count
                issues += file_issues
                partial_files += int(tail > 0)

            if progress is not None:
                now = monotonic()
                if now >= next_progress_at or index == total_files:
                    progress(adapter.ADAPTER_ID, index, total_files)
                    next_progress_at = now + _PROGRESS_INTERVAL_SECONDS

        if roots:
            results[adapter.ADAPTER_ID] = {
                "scanned_files": len(paths), "missing_roots": missing_roots, "observed_records": imported,
                "issues": issues, "partial_files": partial_files, "unreadable_files": unreadable_files,
            }
            if modified_since is not None:
                results[adapter.ADAPTER_ID]["skipped_files"] = found_files - len(paths)

    return results
