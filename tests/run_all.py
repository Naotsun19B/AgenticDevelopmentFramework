"""Run every test in the repository that needs nothing outside it, and report what ran and what was left out.

Usage, from the repository root:

    python tests/run_all.py                            # run everything
    python tests/run_all.py --list                     # print the plan and run nothing
    python tests/run_all.py plugins/peer tests/deploy  # run only the targets below these paths
    python tests/run_all.py --jobs 6                   # run six targets at the same time

The targets are found by walking the repository, not listed by hand, so a new test is picked up without
editing this file. Only files below a folder named "tests" are considered:

- Python: every folder that holds test_*.py files, run with "python -m unittest discover -s <folder>".
- Node: every *.test.ts, *.test.js, *.test.mjs and *.test.tsx file, run with Node's own test runner and
  the module resolver that docs/conventions.md section 7 names for the place of the test.
- Shell: every test_*.sh file, run with the POSIX shell the launcher uses (the one that comes with Git
  on Windows, or the one named by ADF_BASH).
- Check scripts: every verify_*.js and verify_*.py file, run from its own folder.

A test that needs something a clean machine does not have (a harness login, Unreal Engine, a harness's
own test runner) is listed in EXCLUDED_TESTS with the reason. Every excluded file is printed with its
reason, and an entry that no longer matches any file stops the run, so nothing drops out silently.

A target passes only when it exits with 0 and reports at least one test case: a target that ran nothing
is a failure, not a pass.

Every target gets the Python this runner runs on in ADF_TEST_PYTHON, unless the caller already set it. A
test that is not itself Python (a Node test, a check script, a shell test) starts Python with that
variable, and with "python" when it is not set. Started as "python3 tests/run_all.py", the whole run then
works on a machine that has no "python" command.

Exit code: 0 when every selected target passed, 1 when any failed or the plan is broken, 2 for a usage
error.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Repository root, one level above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent

# The launcher knows which POSIX shell runs shell scripts on this machine. It imports nothing but the
# standard library, so it is safe to load here.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy" / "launchers"))

from adf_launch import shell_command  # noqa: E402

# Reason shared by the tests that drive a Claude Code extension through the harness's own test API.
_NEEDS_HARNESS_TEST_API: Final = (
    "drives the extension through Claude Code's own test API; runs with 'claude plugin test .' in the "
    "generated plugin"
)

# Tests that are not run, by the path of a file or of a folder (relative to the repository root, with
# forward slashes), each with the reason. A folder entry covers every test file below it.
EXCLUDED_TESTS: Final = {
    "environments/vscode/tests/verify_usage.js": (
        "reads the credentials of the logged-in harnesses; run it on your own machine only"
    ),
    "environments/vscode/tests/verify_grammar.js": (
        "needs 'npm install' in its folder and VSCODE_APP_ROOT pointing at an installed VS Code"
    ),
    "environments/vscode/tests/verify_projects.py": "checks real Unreal Engine projects and needs UE_PROJECTS_ROOT",
    "harnesses/claude/extensions/agent-guards/tests/register.test.ts": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/code-style/tests/register.test.ts": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/command-buttons/tests/register.test.tsx": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/lightweight-router/tests": (
        "imports modules that only the generated plugin holds (vendored-modules) and matchers the Node "
        "stand-in lacks; runs with 'claude plugin test .' in the generated plugin"
    ),
    "harnesses/claude/extensions/peer-message-view/tests/register.test.ts": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/question-assist/tests/register.test.ts": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/session-coordination/tests/register.test.ts": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/subagent-monitor/tests/register.test.tsx": _NEEDS_HARNESS_TEST_API,
    "harnesses/claude/extensions/work-status-band/tests": (
        "imports modules that only the generated plugin holds (vendored-modules) and Claude Code's own "
        "test API; runs with 'claude plugin test .' in the generated plugin"
    ),
}

# Folder name below which test files are looked for.
_TESTS_FOLDER: Final = "tests"

# Folders that are never walked: dependencies and caches. Hidden folders are skipped as well.
_SKIPPED_FOLDERS: Final = frozenset({"node_modules", "__pycache__"})

# File name endings of the tests Node's test runner runs.
_NODE_TEST_SUFFIXES: Final = (".test.ts", ".test.js", ".test.mjs", ".test.tsx")

# Module resolvers loaded into Node's test runner, by the path prefix of the tests that need them. The
# first match wins, so the empty prefix that matches every test comes last.
_NODE_RESOLVERS: Final = (
    ("harnesses/claude/extensions/", "./harnesses/claude/tests/support/resolve-ts.mjs"),
    ("", "./tests/support/resolve-ts.mjs"),
)

# Variable that tells a test which command starts Python. The runner sets it to the Python it runs on.
TEST_PYTHON_VARIABLE: Final = "ADF_TEST_PYTHON"

# Longest time one target may run, in seconds, before it counts as failed.
_TARGET_TIMEOUT_SECONDS: Final = 900

# Number of output lines shown for a target that failed.
_FAILURE_OUTPUT_LINES: Final = 60

# Kind of a folder of Python tests, run with unittest's discovery.
KIND_PYTHON: Final = "python"

# Kind of a test file run with Node's own test runner.
KIND_NODE: Final = "node"

# Kind of a shell script that runs its own cases and prints a PASS line for each.
KIND_SHELL: Final = "shell"

# Kind of a check script that runs its own cases and prints an OK or PASS line for each.
KIND_CHECK: Final = "check"

# Summary line of unittest; the number of tests is captured.
_UNITTEST_RAN: Final = re.compile(r"^Ran (\d+) tests? in ", re.MULTILINE)

# Count of skipped tests in unittest's result line; the number is captured.
_UNITTEST_SKIPPED: Final = re.compile(r"skipped=(\d+)")

# Count of tests in the summary of Node's TAP reporter; the number is captured.
_TAP_TESTS: Final = re.compile(r"^# tests (\d+)$", re.MULTILINE)

# Count of skipped tests in the summary of Node's TAP reporter; the number is captured.
_TAP_SKIPPED: Final = re.compile(r"^# skipped (\d+)$", re.MULTILINE)

# One passed case in the output of a shell test or a check script.
_PASSED_CASE_LINE: Final = re.compile(r"^(?:PASS|OK)\s", re.MULTILINE)


@dataclass(frozen=True)
class TestTarget:
    """One unit the runner starts as a single process."""

    # How the target is run and counted: one of the KIND_* values.
    kind: str

    # Path of the test folder (Python) or file (the other kinds), relative to the root, with forward slashes.
    relative_path: str


@dataclass(frozen=True)
class TargetResult:
    """What running one target produced."""

    # The target that was run.
    target: TestTarget

    # Whether the target exited with 0 and reported at least one test case.
    has_passed: bool

    # Number of test cases the target reported, or None when its output gave no count.
    case_count: int | None

    # Number of test cases the target reported as skipped inside itself.
    skipped_case_count: int

    # Wall-clock time the target took, in seconds.
    elapsed_seconds: float

    # Exit code of the process, or None when it was stopped for running too long.
    exit_code: int | None

    # Standard output and standard error of the process, interleaved.
    output_text: str


@dataclass(frozen=True)
class Plan:
    """The targets to run and the test files left out, found by one walk of the repository."""

    # Targets to run, in a stable order.
    targets: tuple[TestTarget, ...]

    # Test files left out, each as its relative path and the reason.
    excluded_files: tuple[tuple[str, str], ...]

    # Entries of EXCLUDED_TESTS that matched no test file.
    unused_exclusions: tuple[str, ...]


def relative_text(path: Path) -> str:
    """Return a path relative to the repository root, with forward slashes."""
    return path.relative_to(REPOSITORY_ROOT).as_posix()


def is_below_tests_folder(relative_path: str) -> bool:
    """Return whether a file lies below a folder named "tests"."""
    return _TESTS_FOLDER in relative_path.split("/")[:-1]


def exclusion_of(relative_path: str) -> str | None:
    """Return the EXCLUDED_TESTS entry that covers a test file, or None when the file is run."""
    for excluded_path in EXCLUDED_TESTS:
        if relative_path == excluded_path or relative_path.startswith(excluded_path + "/"):
            return excluded_path

    return None


def kind_of_file(file_name: str) -> str | None:
    """Return the kind of target a file is, or None when it is not a test file."""
    if file_name.startswith("test_") and file_name.endswith(".py"):
        return KIND_PYTHON

    if file_name.endswith(_NODE_TEST_SUFFIXES):
        return KIND_NODE

    if file_name.startswith("test_") and file_name.endswith(".sh"):
        return KIND_SHELL

    if file_name.startswith("verify_") and file_name.endswith((".js", ".py")):
        return KIND_CHECK

    return None


def find_test_files() -> list[tuple[str, str]]:
    """Return the kind and relative path of every test file below a "tests" folder, sorted by path."""
    found_files: list[tuple[str, str]] = []
    for folder_text, folder_names, file_names in os.walk(REPOSITORY_ROOT):
        # Hidden folders (.git, .github, .agents) and dependency folders hold no tests of this repository.
        folder_names[:] = [
            folder_name
            for folder_name in folder_names
            if not folder_name.startswith(".") and folder_name not in _SKIPPED_FOLDERS
        ]
        for file_name in file_names:
            relative_path = relative_text(Path(folder_text) / file_name)
            file_kind = kind_of_file(file_name)
            if file_kind is not None and is_below_tests_folder(relative_path):
                found_files.append((file_kind, relative_path))

    return sorted(found_files, key=lambda found_file: found_file[1])


def build_plan() -> Plan:
    """Walk the repository and sort its test files into targets to run and files left out."""
    targets: list[TestTarget] = []
    python_folders: set[str] = set()
    excluded_files: list[tuple[str, str]] = []
    used_exclusions: set[str] = set()
    for file_kind, relative_path in find_test_files():
        excluded_path = exclusion_of(relative_path)
        if excluded_path is not None:
            used_exclusions.add(excluded_path)
            excluded_files.append((relative_path, EXCLUDED_TESTS[excluded_path]))
            continue

        # unittest discovers a whole folder at once, so a Python target is the folder, not the file.
        if file_kind == KIND_PYTHON:
            python_folders.add(relative_path.rsplit("/", 1)[0])
        else:
            targets.append(TestTarget(file_kind, relative_path))

    targets.extend(TestTarget(KIND_PYTHON, python_folder) for python_folder in python_folders)
    return Plan(
        targets=tuple(sorted(targets, key=lambda target: (target.relative_path, target.kind))),
        excluded_files=tuple(excluded_files),
        unused_exclusions=tuple(sorted(set(EXCLUDED_TESTS) - used_exclusions)),
    )


def is_selected(target: TestTarget, selected_paths: list[str]) -> bool:
    """Return whether a target lies at or below one of the paths given on the command line."""
    if not selected_paths:
        return True

    return any(
        target.relative_path == selected_path or target.relative_path.startswith(selected_path + "/")
        for selected_path in selected_paths
    )


def node_resolver_for(relative_path: str) -> str:
    """Return the module resolver Node's test runner loads for a test file."""
    for path_prefix, resolver_path in _NODE_RESOLVERS:
        if relative_path.startswith(path_prefix):
            return resolver_path

    raise AssertionError("the empty prefix matches every path")


def command_for(target: TestTarget, shell_path: str) -> tuple[list[str], Path]:
    """Return the command that runs a target and the folder it runs in."""
    if target.kind == KIND_PYTHON:
        return [sys.executable, "-m", "unittest", "discover", "-s", target.relative_path], REPOSITORY_ROOT

    if target.kind == KIND_NODE:
        resolver_path = node_resolver_for(target.relative_path)
        node_command = ["node", "--import", resolver_path, "--test", "--test-reporter=tap", target.relative_path]
        return node_command, REPOSITORY_ROOT

    if target.kind == KIND_SHELL:
        return [shell_path, target.relative_path], REPOSITORY_ROOT

    # A check script finds its fixtures relative to the folder it lies in, as its README runs it.
    script_path = REPOSITORY_ROOT / target.relative_path
    interpreter = (sys.executable if script_path.suffix == ".py" else "node")
    return [interpreter, script_path.name], script_path.parent


def counted_cases(target: TestTarget, output_text: str) -> tuple[int | None, int]:
    """Return how many test cases a target's output reports, and how many of them were skipped."""
    if target.kind == KIND_PYTHON:
        ran_match = _UNITTEST_RAN.search(output_text)
        skipped_match = _UNITTEST_SKIPPED.search(output_text)
        case_count = (int(ran_match.group(1)) if ran_match else None)
        return case_count, (int(skipped_match.group(1)) if skipped_match else 0)

    if target.kind == KIND_NODE:
        tests_match = _TAP_TESTS.search(output_text)
        skipped_match = _TAP_SKIPPED.search(output_text)
        case_count = (int(tests_match.group(1)) if tests_match else None)
        return case_count, (int(skipped_match.group(1)) if skipped_match else 0)

    return len(_PASSED_CASE_LINE.findall(output_text)), 0


def run_target(target: TestTarget, shell_path: str) -> TargetResult:
    """Run one target to the end and collect its result."""
    command, working_folder = command_for(target, shell_path)
    started_at = time.monotonic()
    try:
        completed_process = subprocess.run(
            command,
            cwd=working_folder,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            timeout=_TARGET_TIMEOUT_SECONDS,
            check=False,
        )
        exit_code: int | None = completed_process.returncode
        output_bytes = completed_process.stdout
    except subprocess.TimeoutExpired as timeout_error:
        exit_code = None
        stop_note = f"\n(stopped after {_TARGET_TIMEOUT_SECONDS}s)\n"
        output_bytes = (timeout_error.output or b"") + stop_note.encode("utf-8")

    elapsed_seconds = time.monotonic() - started_at
    output_text = output_bytes.decode("utf-8", errors="replace").replace("\r\n", "\n")
    case_count, skipped_case_count = counted_cases(target, output_text)
    return TargetResult(
        target=target,
        has_passed=(exit_code == 0 and case_count is not None and case_count > 0),
        case_count=case_count,
        skipped_case_count=skipped_case_count,
        elapsed_seconds=elapsed_seconds,
        exit_code=exit_code,
        output_text=output_text,
    )


def describe_result(target_result: TargetResult) -> str:
    """Return the one-line report of a target's result."""
    status = ("PASS" if target_result.has_passed else "FAIL")
    count_text = ("no test count" if target_result.case_count is None else f"{target_result.case_count} cases")
    if target_result.skipped_case_count:
        count_text += f", {target_result.skipped_case_count} skipped inside"

    if not target_result.has_passed:
        exit_text = ("timed out" if target_result.exit_code is None else f"exit {target_result.exit_code}")
        count_text += f", {exit_text}"

    target = target_result.target
    elapsed_text = f"{target_result.elapsed_seconds:.1f}s"
    return f"{status}  {target.kind:<6}  {target.relative_path}  ({count_text}, {elapsed_text})"


def print_failure_output(target_result: TargetResult) -> None:
    """Print the end of a failed target's output, indented under its result line."""
    output_lines = target_result.output_text.rstrip("\n").split("\n")
    for output_line in output_lines[-_FAILURE_OUTPUT_LINES:]:
        print(f"      | {output_line}")


def print_plan(plan: Plan, targets: list[TestTarget]) -> None:
    """Print the files left out with their reasons, and how many targets will run."""
    for relative_path, reason in plan.excluded_files:
        print(f"SKIP  {relative_path}")
        print(f"      {reason}")

    print(f"Plan: {len(targets)} target(s) to run, {len(plan.excluded_files)} test file(s) left out.")


def parse_arguments(arguments: list[str]) -> argparse.Namespace:
    """Read the command line."""
    parser = argparse.ArgumentParser(description="Run the repository's self-contained tests.")
    parser.add_argument("--list", action="store_true", help="print the plan and run nothing")
    parser.add_argument("--jobs", type=int, default=1, metavar="N", help="run N targets at the same time")
    parser.add_argument("paths", nargs="*", help="run only the targets at or below these paths")
    return parser.parse_args(arguments)


def main(arguments: list[str]) -> int:
    """Run the selected targets and return the exit code."""
    # A failing test may print text the console's code page cannot show; the report must still come out.
    sys.stdout.reconfigure(errors="backslashreplace")
    parsed_arguments = parse_arguments(arguments)
    selected_paths = [selected_path.replace("\\", "/").rstrip("/") for selected_path in parsed_arguments.paths]
    plan = build_plan()
    if plan.unused_exclusions:
        for excluded_path in plan.unused_exclusions:
            print(f"error: EXCLUDED_TESTS names '{excluded_path}', which matches no test file; remove the entry")

        return 1

    targets = [target for target in plan.targets if is_selected(target, selected_paths)]
    print_plan(plan, targets)

    # The targets inherit this environment. A value the caller set wins, so that a run can pin another Python.
    os.environ.setdefault(TEST_PYTHON_VARIABLE, sys.executable)
    print(f"Python for the tests ({TEST_PYTHON_VARIABLE}): {os.environ[TEST_PYTHON_VARIABLE]}")
    if not targets:
        print("error: no target matches the given paths")
        return 1

    if parsed_arguments.list:
        for target in targets:
            print(f"      {target.kind:<6}  {target.relative_path}")

        return 0

    if any(target.kind in (KIND_NODE, KIND_CHECK) for target in targets) and shutil.which("node") is None:
        print("error: the 'node' command was not found; Node.js is needed for the Node tests")
        return 1

    shell_path = shell_command()
    started_at = time.monotonic()
    target_results: list[TargetResult] = []
    with ThreadPoolExecutor(max_workers=max(1, parsed_arguments.jobs)) as executor:
        # The results come in the order of the plan, whichever target ends first.
        for target_result in executor.map(lambda target: run_target(target, shell_path), targets):
            target_results.append(target_result)
            print(describe_result(target_result), flush=True)
            if not target_result.has_passed:
                print_failure_output(target_result)

    failed_results = [target_result for target_result in target_results if not target_result.has_passed]
    case_total = sum(target_result.case_count or 0 for target_result in target_results)
    skipped_case_total = sum(target_result.skipped_case_count for target_result in target_results)
    elapsed_seconds = time.monotonic() - started_at
    print(
        f"Summary: {len(target_results) - len(failed_results)} of {len(target_results)} target(s) passed, "
        f"{len(failed_results)} failed; {case_total} test case(s) ran ({skipped_case_total} skipped inside "
        f"targets); {len(plan.excluded_files)} test file(s) left out; {elapsed_seconds:.1f}s."
    )
    for failed_result in failed_results:
        print(f"FAILED  {failed_result.target.relative_path}")

    return (1 if failed_results else 0)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
