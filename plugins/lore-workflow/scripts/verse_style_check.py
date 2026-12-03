#!/usr/bin/env python3
"""Check the Verse files of a Lore working copy that changed since the last check.

Lore has no commit hook, and the UEFN editor commits on its own, so code a
person writes and submits from the editor never passes a gate. This script
closes that gap after the fact: it remembers the content hash of every `.verse`
file it has checked, runs the `check_style.py` of the code-style pack on the
files whose content is new to it, and reports the findings. A file synced from
another person's revision and a file edited locally but not committed yet are
both new content, so both are caught.

A file with errors stays in the report on every run until it is fixed, so a
finding cannot disappear just because it was reported once.

The checker belongs to another pack, so it is asked for by name: the launcher
that started this script knows where packs are installed. Without the launcher,
or without that pack, the check cannot run and says so.

Usage:
    python verse_style_check.py              # report changes since the last check
    python verse_style_check.py --all        # check every .verse file again
    python verse_style_check.py --hook       # session-start hook: JSON on stdout, silent when clean

Environment:
    LORE_WORKFLOW_HOME   directory for the record of what was checked (default:
                         state/lore-workflow in the user data area, which is
                         $ADF_HOME or ~/.adf)
    CODE_STYLE_CHECKER   path of a check_style.py to run instead of the installed one

Exit codes:
    0  no errors (always 0 in --hook mode, so a session never fails to start)
    1  errors reported
    2  the check could not run (no Lore working copy, Verse profile not selected,
       check_style.py missing or failing)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Final

LOGGER: Final = logging.getLogger(__name__)

# A Verse profile in the list of profiles a project selected: any owner, the layer named "verse".
# The checker tells profiles apart by that layer name as well.
VERSE_PROFILE_PATTERN: Final = re.compile(r"(?<![\w./-])[\w.-]+/verse(?![\w./-])")

# Where the code-style pack records the profiles a project selected, relative to the project root.
MANIFEST_RELATIVE_PATH: Final = Path(".agents") / "code-style" / "cache-manifest.md"

# Where earlier versions of the code-style pack recorded them (legacy), read when the new one is missing.
LEGACY_MANIFEST_RELATIVE_PATH: Final = Path(".claude") / "code-style" / "cache-manifest.md"

# Variable that moves the framework's user data area.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Folder of the user data area in the home directory when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# Where this pack keeps its state, relative to the user data area.
STATE_RELATIVE_PATH: Final = Path("state") / "lore-workflow"

# Variable that names a directory to keep the state in instead.
STATE_HOME_VARIABLE: Final = "LORE_WORKFLOW_HOME"

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# Option with which the launcher says whether a script of a pack is installed, without running it.
LAUNCHER_LOCATE_OPTION: Final = "--locate"

# The checker: a script of another pack, named by pack and path.
CHECKER_ADDRESS: Final = ("code-style", "scripts/check_style.py")

# Variable that names a check_style.py to run instead of the installed one.
CHECKER_VARIABLE: Final = "CODE_STYLE_CHECKER"

# Upper bound for asking the launcher where a script is, in seconds.
LOCATE_TIMEOUT_SECONDS: Final = 15

# Event name a harness expects back when the hook input does not carry one.
DEFAULT_HOOK_EVENT_NAME: Final = "SessionStart"

# Directories that hold generated or tool-owned files, never project Verse code.
EXCLUDED_DIRECTORIES: Final = frozenset({
    ".agents",
    ".claude",
    ".git",
    ".lore",
    ".urc",
    "Binaries",
    "DerivedDataCache",
    "Intermediate",
    "Saved",
    "node_modules",
})

# Findings listed per file in the report; the rest are counted.
FINDINGS_PER_FILE: Final = 5

# Upper bound for one check_style.py run, in seconds.
CHECK_TIMEOUT_SECONDS: Final = 60


class CheckUnavailableError(Exception):
    """The check cannot run here; the message says why."""


@dataclass(frozen=True)
class FileResult:
    """What check_style.py reported for one file."""

    # Path relative to the working copy root, with forward slashes.
    relative_path: str

    # Number of findings of severity "error".
    error_count: int

    # Number of findings of severity "warn".
    warning_count: int

    # Report lines for the first findings, already formatted.
    finding_lines: tuple[str, ...]


def find_working_copy_root(start: Path) -> Path:
    """The nearest directory from `start` upward that holds `.lore/`."""
    for directory in (start, *start.parents):
        if (directory / ".lore").is_dir():
            return directory
    raise CheckUnavailableError(f"not inside a Lore working copy: {start}")


def require_verse_profile(root: Path) -> None:
    """Refuse to run unless the project's code-style cache includes the Verse profile."""
    manifest = root / MANIFEST_RELATIVE_PATH
    if not manifest.is_file():
        manifest = root / LEGACY_MANIFEST_RELATIVE_PATH
    if not manifest.is_file():
        raise CheckUnavailableError("code-style is not initialized here (no cache-manifest.md)")
    text = manifest.read_text(encoding="utf-8", errors="replace")
    if VERSE_PROFILE_PATTERN.search(text) is None:
        raise CheckUnavailableError("no Verse profile is in the code-style cache")


def find_checker() -> list[str]:
    """Return the command that runs the checker of the code-style pack.

    A path in CODE_STYLE_CHECKER wins. Otherwise the launcher that started this
    script is asked whether the checker is installed, and the checker is then
    run through the launcher.
    """
    configured_path = os.environ.get(CHECKER_VARIABLE)
    if configured_path:
        if not Path(configured_path).is_file():
            raise CheckUnavailableError(f"check_style.py not found: {configured_path}")

        return [sys.executable, configured_path]

    launcher_path = os.environ.get(LAUNCHER_VARIABLE, "")
    if not launcher_path or not Path(launcher_path).is_file():
        raise CheckUnavailableError("this script was not started through the launcher, so the checker cannot be found")

    try:
        located = subprocess.run(
            [sys.executable, launcher_path, LAUNCHER_LOCATE_OPTION, *CHECKER_ADDRESS],
            capture_output=True,
            text=True,
            timeout=LOCATE_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise CheckUnavailableError(f"the launcher did not answer: {error}") from error

    if located.returncode != 0:
        raise CheckUnavailableError("the code-style pack is not installed")

    return [sys.executable, launcher_path, *CHECKER_ADDRESS]


def state_home() -> Path:
    """Return the directory this pack keeps its state in."""
    configured_home = os.environ.get(STATE_HOME_VARIABLE)
    if configured_home:
        return Path(configured_home)

    configured_user_data = os.environ.get(USER_DATA_VARIABLE)
    user_data_root = (Path(configured_user_data) if configured_user_data else Path.home() / USER_DATA_DIRECTORY)
    return user_data_root / STATE_RELATIVE_PATH


def state_path(root: Path) -> Path:
    """Where the hashes of one working copy are kept, outside the working copy."""
    key = hashlib.sha256(str(root.resolve()).casefold().encode("utf-8")).hexdigest()[:16]
    return state_home() / "verse-check" / f"{key}.json"


def load_state(path: Path) -> dict[str, dict[str, object]]:
    """Per-file state from the last run; empty when there is none or it is unreadable."""
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        LOGGER.warning("ignoring unreadable state %s: %s", path, error)
        return {}
    files = data.get("files", {})
    return (files if isinstance(files, dict) else {})


def save_state(path: Path, root: Path, files: dict[str, dict[str, object]]) -> None:
    """Write the state atomically, so an interrupted run leaves the previous state intact."""
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "root": str(root),
        "checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "files": files,
    }
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def verse_files(root: Path) -> dict[str, Path]:
    """Every project `.verse` file, keyed by its path relative to the root."""
    found: dict[str, Path] = {}
    for path in sorted(root.rglob("*.verse")):
        parts = path.relative_to(root).parts
        if any(part in EXCLUDED_DIRECTORIES for part in parts[:-1]):
            continue
        found["/".join(parts)] = path
    return found


def content_hash(path: Path) -> str:
    """SHA-256 of the file's bytes."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_checker(checker_command: list[str], root: Path, relative_paths: list[str]) -> list[FileResult]:
    """Run check_style.py on the given files and group its findings per file."""
    command = [*checker_command, "--json", "--all", *relative_paths]
    try:
        completed = subprocess.run(
            command,
            cwd=str(root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=CHECK_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise CheckUnavailableError(f"check_style.py did not run: {error}") from error

    # 0 = clean, 1 = findings; anything else means the run measured nothing.
    if completed.returncode not in (0, 1):
        message = (completed.stderr.strip() or f"exit code {completed.returncode}")
        raise CheckUnavailableError(f"check_style.py failed: {message}")
    try:
        payload = json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise CheckUnavailableError("check_style.py printed no JSON") from error

    findings_by_path: dict[str, list[dict[str, object]]] = {path: [] for path in relative_paths}
    for finding in payload.get("findings", []):
        findings_by_path.setdefault(str(finding.get("path", "")), []).append(finding)

    results: list[FileResult] = []
    for relative_path in relative_paths:
        findings = findings_by_path.get(relative_path, [])
        lines = tuple(
            f"{finding.get('line')}:{finding.get('column')} [{finding.get('severity')}] "
            f"{finding.get('ruleId')} {finding.get('message')}"
            for finding in findings[:FINDINGS_PER_FILE]
        )
        results.append(
            FileResult(
                relative_path=relative_path,
                error_count=sum(1 for finding in findings if finding.get("severity") == "error"),
                warning_count=sum(1 for finding in findings if finding.get("severity") == "warn"),
                finding_lines=lines,
            )
        )
    return results


@dataclass(frozen=True)
class CheckReport:
    """The outcome of one run."""

    # Results for the files whose content was new to the check.
    checked: tuple[FileResult, ...]

    # Files that were not re-checked but still had errors last time.
    still_failing: tuple[str, ...]

    # Files the previous state knew that no longer exist.
    removed_count: int


def check(root: Path, checker_command: list[str], should_check_all: bool) -> CheckReport:
    """Check the changed files, update the state, and return what was found."""
    path = state_path(root)
    previous = load_state(path)
    current = verse_files(root)

    hashes = {relative_path: content_hash(file_path) for relative_path, file_path in current.items()}
    changed = [
        relative_path
        for relative_path, digest in hashes.items()
        if should_check_all or previous.get(relative_path, {}).get("sha256") != digest
    ]
    results = (run_checker(checker_command, root, changed) if changed else [])

    state: dict[str, dict[str, object]] = {}
    for relative_path, digest in hashes.items():
        if relative_path in previous and relative_path not in changed:
            state[relative_path] = previous[relative_path]
    for result in results:
        state[result.relative_path] = {
            "sha256": hashes[result.relative_path],
            "errors": result.error_count,
            "warnings": result.warning_count,
        }
    save_state(path, root, state)

    still_failing = tuple(
        relative_path
        for relative_path in sorted(state)
        if relative_path not in changed and int(state[relative_path].get("errors", 0)) > 0
    )
    removed_count = sum(1 for relative_path in previous if relative_path not in current)
    return CheckReport(checked=tuple(results), still_failing=still_failing, removed_count=removed_count)


def format_report(report: CheckReport) -> str:
    """Human-readable report, in Japanese like the rest of the plugin's output."""
    lines: list[str] = []
    failing = [result for result in report.checked if result.error_count or result.warning_count]
    lines.append(
        f"Verse のスタイル検査: 新しい内容のファイル {len(report.checked)} 件のうち指摘あり {len(failing)} 件"
    )
    for result in failing:
        lines.append(f"## {result.relative_path}  (error {result.error_count} / warn {result.warning_count})")
        lines.extend(f"  {line}" for line in result.finding_lines)
        hidden = result.error_count + result.warning_count - len(result.finding_lines)
        if hidden > 0:
            lines.append(f"  ...ほか {hidden} 件")
    if report.still_failing:
        lines.append(f"前回から未修正で error が残るファイル: {', '.join(report.still_failing)}")
    return "\n".join(lines)


def has_anything_to_report(report: CheckReport) -> bool:
    """Whether the run found a finding or a file that still fails."""
    has_finding = any(result.error_count or result.warning_count for result in report.checked)
    return (has_finding or bool(report.still_failing))


def hook_output(report: CheckReport, hook_event_name: str) -> dict[str, object]:
    """Session-start hook JSON: a short line for the user, the details for the agent."""
    errors = sum(result.error_count for result in report.checked)
    warnings = sum(result.warning_count for result in report.checked)
    summary = (
        f"lore-workflow: Verse のスタイル検査で error {errors} / warn {warnings}"
        f"（新しい内容 {len(report.checked)} ファイル）、未修正 {len(report.still_failing)} ファイル"
    )
    context = (
        "lore-workflow がセッション開始時に、前回の検査以降に内容が変わった .verse を code-style で検査した。"
        "人間が書いたコードを含む。最初の応答でこの結果をユーザーに伝える。"
        "修正はユーザーが求めたときだけ行う。\n\n" + format_report(report)
    )
    return {
        "systemMessage": summary,
        "hookSpecificOutput": {"hookEventName": hook_event_name, "additionalContext": context},
    }


def read_hook_input() -> dict[str, object]:
    """Return the hook input from stdin, or an empty object when there is none or it is unreadable."""
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        return {}

    return (payload if isinstance(payload, dict) else {})


def main(arguments: list[str]) -> int:
    """Parse the arguments, run the check, and print the report."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("path", nargs="?", default=None, help="a path inside the working copy (default: cwd)")
    parser.add_argument("--all", action="store_true", help="check every .verse file, not only changed ones")
    parser.add_argument("--hook", action="store_true", help="run as a session-start hook")
    options = parser.parse_args(arguments)

    # The session's working directory and the name of the event come from the hook input.
    hook_input = (read_hook_input() if options.hook else {})
    hook_event_name = str(hook_input.get("hook_event_name") or DEFAULT_HOOK_EVENT_NAME)
    start = Path(str(hook_input.get("cwd") or "") or options.path or os.getcwd())
    try:
        root = find_working_copy_root(start.resolve())
        require_verse_profile(root)
    except CheckUnavailableError as error:
        # A session in a project this check does not cover starts silently.
        if options.hook:
            return 0
        print(f"検査できませんでした: {error}", file=sys.stderr)
        return 2

    try:
        report = check(root, find_checker(), options.all)
    except CheckUnavailableError as error:
        # The project asked for the check, so a check that cannot run is said out loud.
        if options.hook:
            print(json.dumps({"systemMessage": f"lore-workflow: Verse のスタイル検査を実行できませんでした: {error}"}))
            return 0
        print(f"検査できませんでした: {error}", file=sys.stderr)
        return 2

    if options.hook:
        if has_anything_to_report(report):
            # ASCII escapes keep the JSON intact whatever code page reads the pipe.
            print(json.dumps(hook_output(report, hook_event_name)))
        return 0

    print(format_report(report))
    has_errors = (any(result.error_count for result in report.checked) or bool(report.still_failing))
    return (1 if has_errors else 0)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
