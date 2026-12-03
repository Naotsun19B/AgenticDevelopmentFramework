"""The hook at the end of a session gives back what the ending session holds, and nothing else.

Plays a conversation being cleared: one agent process (this scenario's own pid)
holds the editor, the index and leases without a pid under its old identifier,
has a build running in the background under the same identifier, and shares the
machine with a bystander session. The hook then runs with the old identifier in
its input while the environment already names the new session, which is the
case nobody has confirmed either way. Afterwards the new session must get the
editor and the index at once, the running build and the bystander must keep
theirs, and the old session must no longer be counted as present.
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

# The hook under test.
HOOK_SCRIPT: Final = SCRIPTS_DIRECTORY / "hook_session_end.py"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import coord  # noqa: E402

# Identifier of the session that ends when the conversation is cleared.
OLD_SESSION: Final = "old-conversation"

# Identifier the same agent process goes on with after the clear.
NEW_SESSION: Final = "new-conversation"

# Another session on the same machine, in another agent process.
BYSTANDER_SESSION: Final = "bystander"

# Seconds every lease in this scenario lasts; long enough that none expires on its own here.
LEASE_TTL_SECONDS: Final = "600"

# Labels of the checks that failed.
failures: list[str] = []


def check(label: str, actual: object, expected: object) -> None:
    """Print one check's outcome and remember it when it failed."""
    is_passed = (actual == expected)
    suffix = ("" if is_passed else f" (expected {expected!r})")
    print(f"{'PASS' if is_passed else 'FAIL'}  {label}: {actual!r}{suffix}")
    if not is_passed:
        failures.append(label)


def session_environment(session: str | None, agent_pid: int | None) -> dict[str, str]:
    """Return the environment of a process of the given session, with or without an agent pid."""
    environment = dict(os.environ)
    environment.pop("TEST_SESSION_ID", None)
    environment.pop("TEST_SESSION_PID", None)
    if session:
        environment["TEST_SESSION_ID"] = session

    if agent_pid:
        environment["TEST_SESSION_PID"] = str(agent_pid)

    return environment


def run_coord(session: str, agent_pid: int | None, *arguments: str) -> subprocess.CompletedProcess[str]:
    """Run coord.py as the given session."""
    return subprocess.run(
        [sys.executable, str(COORD_SCRIPT), "--session-id", session, *arguments],
        capture_output=True,
        text=True,
        env=session_environment(session, agent_pid),
        check=False,
    )


def run_hook(stdin_text: str, environment: dict[str, str]) -> subprocess.CompletedProcess[str]:
    """Run the session-end hook with the given input and environment."""
    return subprocess.run(
        [sys.executable, str(HOOK_SCRIPT)],
        input=stdin_text,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=environment,
        check=False,
    )


def lease_holder(state_directory: Path, resource: str) -> str | None:
    """Return who holds a lease under one key, or None when nobody does."""
    lease_path = state_directory / "leases" / f"{resource}.json"
    if not lease_path.exists():
        return None

    return json.loads(lease_path.read_text(encoding="utf-8")).get("holder")


def finished_process_pid() -> int:
    """Return the pid of a process that has already exited."""
    finished_process = subprocess.Popen([sys.executable, "-c", "pass"])
    finished_process.wait()
    return finished_process.pid


repository = tempfile.mkdtemp(prefix="sessionend-")
project = tempfile.mkdtemp(prefix="sessionend-project-")
subprocess.run(["git", "init", "-q"], cwd=repository, check=True)
uproject = (Path(project) / "Demo.uproject").as_posix()
repository_state = coord.coordination_root() / coord.repo_key(repository)[0]
editor_state = coord.coordination_root() / (coord.SHARED_KEY_PREFIX + coord.repo_key(uproject)[0])

# Stands in for a build the old conversation started in the background, still running after the clear.
background_build = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
agent_pid = os.getpid()

try:
    # --- what the old conversation held ------------------------------------------------------
    repository_arguments = ("--repo", repository, "--ttl", LEASE_TTL_SECONDS)
    check(
        "old session takes the editor",
        run_coord(OLD_SESSION, agent_pid, "acquire", "editor", "--shared", uproject, "--ttl", "600").returncode,
        0,
    )
    check(
        "old session takes the index",
        run_coord(OLD_SESSION, agent_pid, "acquire", "index", *repository_arguments).returncode,
        0,
    )
    check(
        "old session takes a lease without a pid",
        run_coord(OLD_SESSION, None, "acquire", "no-pid", *repository_arguments).returncode,
        0,
    )
    gone_pid = str(finished_process_pid())
    check(
        "old session takes a lease whose process is gone",
        run_coord(OLD_SESSION, agent_pid, "acquire", "gone", *repository_arguments, "--pid", gone_pid).returncode,
        0,
    )
    build_pid = str(background_build.pid)
    check(
        "the background build takes the build lease under the old session",
        run_coord(OLD_SESSION, agent_pid, "acquire", "build", *repository_arguments, "--pid", build_pid).returncode,
        0,
    )
    check(
        "the bystander takes a lease of its own",
        run_coord(BYSTANDER_SESSION, None, "acquire", "tests", *repository_arguments).returncode,
        0,
    )
    editor_lease = json.loads((editor_state / "leases" / "editor.json").read_text(encoding="utf-8"))
    check("the editor lease carries the agent's pid", editor_lease.get("pid"), agent_pid)

    # Before the hook, the new session is refused by its own predecessor: the failure being fixed.
    check(
        "before the hook the new session is refused the editor",
        run_coord(NEW_SESSION, agent_pid, "acquire", "editor", "--shared", uproject, "--ttl", "600").returncode,
        3,
    )

    # --- the conversation is cleared -----------------------------------------------------------
    # The environment already names the new session; the input names the one that ends.
    hook_input = json.dumps({"session_id": OLD_SESSION, "reason": "clear", "cwd": repository})
    completed_hook = run_hook(hook_input, session_environment(NEW_SESSION, agent_pid))
    check("the hook ends with exit code 0", completed_hook.returncode, 0)
    check("the hook prints nothing to standard output", completed_hook.stdout, "")

    check("the editor is given back", lease_holder(editor_state, "editor"), None)
    check("the index is given back", lease_holder(repository_state, "index"), None)
    check("a lease without a pid is given back", lease_holder(repository_state, "no-pid"), None)
    check("a lease whose process is gone is given back", lease_holder(repository_state, "gone"), None)
    check("the running background build keeps its lease", lease_holder(repository_state, "build"), OLD_SESSION)
    check("the bystander keeps its lease", lease_holder(repository_state, "tests"), BYSTANDER_SESSION)

    check("the old presence record is gone", (repository_state / "sessions" / f"{OLD_SESSION}.json").exists(), False)
    check(
        "the old presence record under the editor is gone",
        (editor_state / "sessions" / f"{OLD_SESSION}.json").exists(),
        False,
    )
    present_sessions = json.loads(run_coord(NEW_SESSION, agent_pid, "sessions", "--repo", repository).stdout)
    check(
        "only the bystander is present in the repository",
        [record.get("session") for record in present_sessions],
        [BYSTANDER_SESSION],
    )

    events_text = (repository_state / "events.log").read_text(encoding="utf-8")
    check("the event log records the retirement", "\tretire\t" in events_text, True)
    check(
        "the event log names the session the environment pointed at",
        f"environment_session={NEW_SESSION}" in events_text,
        True,
    )

    check(
        "the new session takes the editor at once",
        run_coord(NEW_SESSION, agent_pid, "acquire", "editor", "--shared", uproject, "--ttl", "600").returncode,
        0,
    )
    check(
        "the new session takes the index at once",
        run_coord(NEW_SESSION, agent_pid, "acquire", "index", *repository_arguments).returncode,
        0,
    )
    check(
        "the new session still waits for the running build",
        run_coord(NEW_SESSION, agent_pid, "acquire", "build", *repository_arguments).returncode,
        3,
    )

    # --- without an identifier in the input, the environment names the session ----------------
    run_coord("environment-only", None, "acquire", "fallback", *repository_arguments)
    completed_hook = run_hook(json.dumps({"reason": "other"}), session_environment("environment-only", None))
    check("an input without an identifier ends with exit code 0", completed_hook.returncode, 0)
    check("the session the environment names is given back its lease", lease_holder(repository_state, "fallback"), None)

    # --- the hook never stands in the way of the session's end -----------------------------------
    broken_inputs = (
        ("unreadable input", "not json {"),
        ("an input that is not an object", "[1, 2]"),
        ("empty input", ""),
    )
    for label, stdin_text in broken_inputs:
        completed_hook = run_hook(stdin_text, session_environment(None, None))
        check(f"{label} ends with exit code 0", (completed_hook.returncode, completed_hook.stdout), (0, ""))

    check("the new session's leases survive the broken inputs", lease_holder(repository_state, "index"), NEW_SESSION)

    unusable_root = Path(tempfile.mkdtemp(prefix="sessionend-unusable-")) / "a-file"
    unusable_root.write_text("not a directory", encoding="utf-8")
    unusable_environment = {**session_environment(None, None), "ADF_SESSION_COORDINATION_STATE": str(unusable_root)}
    completed_hook = run_hook(json.dumps({"session_id": OLD_SESSION}), unusable_environment)
    check("an unusable state root ends with exit code 0", (completed_hook.returncode, completed_hook.stdout), (0, ""))
    check("and says so on standard error", "could not give back" in completed_hook.stderr, True)
    shutil.rmtree(unusable_root.parent, ignore_errors=True)

    # --- the command line form needs an identity ----------------------------------------------------
    completed_retire = subprocess.run(
        [sys.executable, str(COORD_SCRIPT), "retire"],
        capture_output=True,
        text=True,
        env=session_environment(None, None),
        check=False,
    )
    check("retire without an identity is refused as a usage error", completed_retire.returncode, 1)
    completed_retire = run_coord(NEW_SESSION, agent_pid, "retire")
    retired_keys = json.loads(completed_retire.stdout).get("keys") or []
    check(
        "retire on the command line gives back the new session's editor and index",
        sorted(resource for summary in retired_keys for resource in summary.get("released") or []),
        ["editor", "index"],
    )
finally:
    background_build.kill()
    background_build.wait()
    shutil.rmtree(repository, ignore_errors=True)
    shutil.rmtree(project, ignore_errors=True)
    shutil.rmtree(repository_state, ignore_errors=True)
    shutil.rmtree(editor_state, ignore_errors=True)

print()
print("FAILURES:", (failures if failures else "none"))
sys.exit((1 if failures else 0))
