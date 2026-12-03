"""The hook after a shell command gives the index lease back once a raw commit has emptied the index.

Plays a committing session beside a bystander in two throwaway repositories. The
hook before the command takes the index lease as it does for real; the commands
themselves are run here, and the hook after the command is then given the command
line. The lease must come back only when the calling session holds it and nothing
is left staged, only in the repositories the commit ran in, and never for a wrapper
or for a command that is not a commit. Whatever the input, the hook must end with
exit code 0 and print nothing.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Final

# The scenario acquires real leases. It only runs where the caller has pointed the state at a
# directory of its own and named the variables that stand in for an agent's session.
if not os.environ.get("ADF_SESSION_COORDINATION_STATE"):
    sys.exit("run this scenario through tests/test_session_coordination.py")

# Scripts of the pack under test.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent.parent / "scripts"

# The coordinator, run as the command line it is.
COORD_SCRIPT: Final = SCRIPTS_DIRECTORY / "coord.py"

# The hook that takes the lease before a shell command.
BEFORE_HOOK_SCRIPT: Final = SCRIPTS_DIRECTORY / "hook_before_shell.py"

# The hook under test.
AFTER_HOOK_SCRIPT: Final = SCRIPTS_DIRECTORY / "hook_after_shell.py"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import coord  # noqa: E402

# The session that stages and commits.
COMMITTER_SESSION: Final = "committer"

# Another session working in the same repositories.
BYSTANDER_SESSION: Final = "bystander"

# A session that is named by the hook input only, as with an agent that sets no session variable.
INPUT_ONLY_SESSION: Final = "input-only"

# Seconds the leases taken directly in this scenario last; long enough that none expires on its own here.
LEASE_TTL_SECONDS: Final = "600"

# Exit code and standard output of a hook that ended without failing and without printing.
QUIET_OUTCOME: Final = (0, "")

# Labels of the checks that failed.
failures: list[str] = []


def check(label: str, actual: object, expected: object) -> None:
    """Print one check's outcome and remember it when it failed."""
    is_passed = (actual == expected)
    suffix = ("" if is_passed else f" (expected {expected!r})")
    print(f"{'PASS' if is_passed else 'FAIL'}  {label}: {actual!r}{suffix}")
    if not is_passed:
        failures.append(label)


def session_environment(session: str | None) -> dict[str, str]:
    """Return the environment of a process of the given session, or of an agent that names no session."""
    environment = dict(os.environ)
    environment.pop("TEST_SESSION_ID", None)
    environment.pop("TEST_SESSION_PID", None)
    if session:
        environment["TEST_SESSION_ID"] = session

    return environment


def run_coord(session: str, *arguments: str) -> subprocess.CompletedProcess[str]:
    """Run coord.py as the given session."""
    return subprocess.run(
        [sys.executable, str(COORD_SCRIPT), *arguments],
        capture_output=True,
        text=True,
        env=session_environment(session),
        check=False,
    )


def run_hook(
    hook_script: Path,
    stdin_text: str,
    working_directory: str,
    environment: dict[str, str],
) -> subprocess.CompletedProcess[str]:
    """Run one hook with the given input, in the given directory."""
    return subprocess.run(
        [sys.executable, str(hook_script)],
        input=stdin_text,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        cwd=working_directory,
        env=environment,
        check=False,
    )


def shell_input(command: str, working_directory: str, session: str | None = None) -> str:
    """Return the hook input of a shell tool call, with the session identifier when one is given."""
    hook_input: dict[str, object] = {
        "tool_name": "Bash",
        "tool_input": {"command": command},
        "cwd": working_directory,
    }
    if session:
        hook_input["session_id"] = session

    return json.dumps(hook_input)


def fire_before(session: str, command: str, working_directory: str) -> None:
    """Run the hook before a shell command as the given session, as the agent would."""
    run_hook(
        BEFORE_HOOK_SCRIPT,
        shell_input(command, working_directory),
        working_directory,
        session_environment(session),
    )


def fire_after(label: str, session: str, command: str, working_directory: str) -> None:
    """Run the hook after a shell command as the given session, and check that it neither failed nor printed."""
    completed_hook = run_hook(
        AFTER_HOOK_SCRIPT,
        shell_input(command, working_directory),
        working_directory,
        session_environment(session),
    )
    check(f"{label}: the hook ends quietly with exit code 0", hook_outcome(completed_hook), QUIET_OUTCOME)


def hook_outcome(completed_hook: subprocess.CompletedProcess[str]) -> tuple[int, str]:
    """Return the exit code and the standard output of a hook run, to compare with QUIET_OUTCOME."""
    return completed_hook.returncode, completed_hook.stdout


def git(directory: str, *arguments: str) -> None:
    """Run git in directory with a fixed author, no hooks and the variables that would redirect it removed."""
    environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    configuration = (
        "-c", "user.name=scenario",
        "-c", "user.email=scenario",
        "-c", "commit.gpgsign=false",
        "-c", f"core.hooksPath={hooks_directory}",
    )
    subprocess.run(["git", *configuration, *arguments], cwd=directory, check=True, env=environment, capture_output=True)


def write_and_stage(directory: str, *file_names: str) -> None:
    """Write a new version of each file and stage it."""
    for file_name in file_names:
        file_path = Path(directory) / file_name
        previous_text = (file_path.read_text(encoding="utf-8") if file_path.exists() else "")
        file_path.write_text(f"{previous_text}line\n", encoding="utf-8")
    git(directory, "add", *file_names)


def lease_holder(repository: str) -> str | None:
    """Return who holds the index lease of a repository, or None when nobody does."""
    lease_path = coord.coordination_root() / coord.repo_key(repository)[0] / "leases" / "index.json"
    if not lease_path.exists():
        return None

    return json.loads(lease_path.read_text(encoding="utf-8")).get("holder")


def acquire_index(session: str, repository: str) -> None:
    """Take the index lease of a repository directly, as the given session."""
    run_coord(session, "acquire", "index", "--ttl", LEASE_TTL_SECONDS, "--repo", repository)


def release_index(session: str, repository: str) -> None:
    """Give the index lease of a repository back directly, as the given session."""
    run_coord(session, "release", "index", "--repo", repository)


scratch = tempfile.mkdtemp(prefix="afterhook-")
hooks_directory = Path(scratch, "no-hooks").as_posix()
os.makedirs(hooks_directory)
repository = os.path.join(scratch, "repository")
other_repository = os.path.join(scratch, "other-repository")
repository_states = []
for directory in (repository, other_repository):
    os.makedirs(directory)
    git(directory, "init", "-q")
    git(directory, "commit", "-q", "--allow-empty", "-m", "base")
    repository_states.append(coord.coordination_root() / coord.repo_key(directory)[0])

try:
    # --- a raw commit that empties the index gives the lease back ------------------------------
    # With somebody else present, the hook before the command takes the lease as it does for real.
    run_coord(BYSTANDER_SESSION, "touch-edit", "--repo", repository)
    run_coord(BYSTANDER_SESSION, "touch-edit", "--repo", other_repository)
    fire_before(COMMITTER_SESSION, "git add first.txt", repository)
    check("the hook before staging takes the lease", lease_holder(repository), COMMITTER_SESSION)
    write_and_stage(repository, "first.txt")
    fire_before(COMMITTER_SESSION, 'git commit -m "first"', repository)
    git(repository, "commit", "-q", "-m", "first")
    fire_after("an emptying commit", COMMITTER_SESSION, 'git commit -m "first"', repository)
    check("an emptying commit gives the lease back", lease_holder(repository), None)

    # --- something left staged keeps the lease ---------------------------------------------------
    fire_before(COMMITTER_SESSION, "git add first.txt second.txt", repository)
    write_and_stage(repository, "first.txt", "second.txt")
    fire_after("a commit that failed", COMMITTER_SESSION, 'git commit -m "both"', repository)
    check("a commit that left the index as it was keeps the lease", lease_holder(repository), COMMITTER_SESSION)

    git(repository, "commit", "-q", "-m", "first only", "first.txt")
    fire_after("a partial commit", COMMITTER_SESSION, 'git commit -m "first only" first.txt', repository)
    check("a commit that left something staged keeps the lease", lease_holder(repository), COMMITTER_SESSION)

    git(repository, "commit", "-q", "-m", "second")
    fire_after("the rest committed", COMMITTER_SESSION, 'git commit -m "second"', repository)
    check("committing the rest gives the lease back", lease_holder(repository), None)

    # --- another session's lease is never given back ------------------------------------------
    acquire_index(BYSTANDER_SESSION, repository)
    fire_after("a commit beside a foreign lease", COMMITTER_SESSION, "git commit -m x", repository)
    check("another session's lease stays with its holder", lease_holder(repository), BYSTANDER_SESSION)
    release_index(BYSTANDER_SESSION, repository)

    # --- `git -C <another repository> commit` deals with that repository only -------------------
    acquire_index(COMMITTER_SESSION, repository)
    acquire_index(COMMITTER_SESSION, other_repository)
    fire_after(
        "a commit in another repository",
        COMMITTER_SESSION,
        f'git -C "{other_repository}" commit -m x',
        repository,
    )
    check("git -C <other> commit gives that repository's lease back", lease_holder(other_repository), None)
    check("git -C <other> commit leaves this repository's lease", lease_holder(repository), COMMITTER_SESSION)

    acquire_index(COMMITTER_SESSION, other_repository)
    fire_after(
        "a commit reached through cd",
        COMMITTER_SESSION,
        f'cd "{other_repository}" && git commit -m x',
        repository,
    )
    check("cd <other> && git commit gives that repository's lease back", lease_holder(other_repository), None)
    check("cd <other> && git commit leaves this repository's lease", lease_holder(repository), COMMITTER_SESSION)

    fire_after(
        "a commit in this repository from another",
        COMMITTER_SESSION,
        f'git -C "{repository}" commit -m x',
        other_repository,
    )
    check("git -C <this> commit from another repository gives this lease back", lease_holder(repository), None)

    # A commit the line does not let the hook read directly is taken to run in the session's
    # repository, as the hook before the command took the lease there.
    acquire_index(COMMITTER_SESSION, repository)
    fire_after("a commit inside a quoted argument", COMMITTER_SESSION, 'bash -c "git commit -m x"', repository)
    check("a commit inside a quoted argument gives the session's lease back", lease_holder(repository), None)

    # --- the wrappers are left alone --------------------------------------------------------------
    acquire_index(COMMITTER_SESSION, repository)
    for label, command in (
        ("commit-staged.sh", "printf x | bash ~/x/commit-staged.sh"),
        ("commit-staged.sh beside a raw commit", "git commit -m x; printf x | bash ~/x/commit-staged.sh"),
    ):
        fire_after(label, COMMITTER_SESSION, command, repository)
        check(f"{label}: the lease is left to the wrapper", lease_holder(repository), COMMITTER_SESSION)

    # --- commands that are not commits are left alone -----------------------------------------
    for label, command in (
        ("git status", "git status"),
        ("git add", "git add first.txt"),
        ("git log naming commit", "git log --grep commit"),
        ("an unrelated command", "ls -la"),
    ):
        fire_after(label, COMMITTER_SESSION, command, repository)
        check(f"{label}: the lease stays", lease_holder(repository), COMMITTER_SESSION)

    release_index(COMMITTER_SESSION, repository)

    # --- a session named by the hook input only -----------------------------------------------
    acquire_index(INPUT_ONLY_SESSION, repository)
    completed_hook = run_hook(
        AFTER_HOOK_SCRIPT,
        shell_input("git commit -m x", repository, INPUT_ONLY_SESSION),
        repository,
        session_environment(None),
    )
    check("input only: the hook ends with exit code 0", completed_hook.returncode, 0)
    check("input only: the session the input names gets its lease back", lease_holder(repository), None)

    # --- the hook never stands in the way of the tool's result ---------------------------------
    acquire_index(COMMITTER_SESSION, repository)
    for label, stdin_text in (
        ("unreadable input", "not json {"),
        ("an input that is not an object", "[1, 2]"),
        ("empty input", ""),
        ("a tool input that is not an object", json.dumps({"tool_input": "git commit -m x"})),
        ("a command that is not text", json.dumps({"tool_input": {"command": ["git", "commit"]}})),
        ("a working directory that is not text", json.dumps({"tool_input": {"command": "git commit"}, "cwd": 7})),
    ):
        completed_hook = run_hook(AFTER_HOOK_SCRIPT, stdin_text, scratch, session_environment(COMMITTER_SESSION))
        check(f"{label} ends quietly with exit code 0", hook_outcome(completed_hook), QUIET_OUTCOME)

    check("the broken inputs leave the lease with its holder", lease_holder(repository), COMMITTER_SESSION)

    unusable_root = Path(scratch, "a-file")
    unusable_root.write_text("not a directory", encoding="utf-8")
    unusable_environment = {
        **session_environment(COMMITTER_SESSION),
        "ADF_SESSION_COORDINATION_STATE": str(unusable_root),
    }
    completed_hook = run_hook(
        AFTER_HOOK_SCRIPT,
        shell_input("git commit -m x", repository),
        repository,
        unusable_environment,
    )
    check("an unusable state root ends quietly with exit code 0", hook_outcome(completed_hook), QUIET_OUTCOME)
    release_index(COMMITTER_SESSION, repository)
finally:
    shutil.rmtree(scratch, ignore_errors=True)
    for repository_state in repository_states:
        shutil.rmtree(repository_state, ignore_errors=True)

print()
print("FAILURES:", (failures if failures else "none"))
sys.exit((1 if failures else 0))
