"""A person's view of the leases (`overview`) and a person's removal of one (`evict`).

Plays several sessions holding leases in two repositories and on one shared
resource, then looks at them the way a tool outside every session does: the
list must name each repository and shared resource, tell held, expired and
ended holders apart, and name the holder. A removal must take away exactly the
lease the person saw - also a live one, also a shared one - and leave alone a
lease that was given back and taken again in the meantime. Releasing somebody
else's lease through `release` must stay refused.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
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

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import coord  # noqa: E402

# Seconds a lease lasts when it is meant to stay held throughout the scenario.
LONG_TTL_SECONDS: Final = "600"

# Seconds to wait so that a lease taken again gets a later acquisition time, which has whole seconds.
ACQUISITION_CLOCK_STEP_SECONDS: Final = 1.1

# Name the removing tool gives itself, as the Paseo screen does.
REQUESTER_NAME: Final = "overview scenario"

# Labels of the checks that failed.
failures: list[str] = []


def check(label: str, actual: object, expected: object) -> None:
    """Print one check's outcome and remember it when it failed."""
    is_passed = (actual == expected)
    suffix = ("" if is_passed else f" (expected {expected!r})")
    print(f"{'PASS' if is_passed else 'FAIL'}  {label}: {actual!r}{suffix}")
    if not is_passed:
        failures.append(label)


def run_coord(*arguments: str, records_directory: str = "") -> subprocess.CompletedProcess[str]:
    """Run coord.py with no session in the environment, optionally with a directory of session records."""
    environment = dict(os.environ)
    environment.pop("TEST_SESSION_ID", None)
    environment.pop("TEST_SESSION_PID", None)
    environment[coord.SESSION_RECORD_DIRECTORIES_VARIABLE] = records_directory
    return subprocess.run(
        [sys.executable, str(COORD_SCRIPT), *arguments],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=environment,
        check=False,
    )


def acquire(session: str, resource: str, *arguments: str) -> int:
    """Take a lease as the given session and return the exit code."""
    return run_coord("acquire", resource, "--session-id", session, *arguments).returncode


def overview(records_directory: str = "") -> dict:
    """Return what `overview` prints."""
    completed_overview = run_coord("overview", records_directory=records_directory)
    if completed_overview.returncode != 0 or not completed_overview.stdout.strip():
        print(completed_overview.stderr)
        return {}

    return json.loads(completed_overview.stdout)


def key_entry_of(overview_document: dict, key: str) -> dict:
    """Return the overview's entry of one key, or an empty dict when it is not listed."""
    for key_entry in overview_document.get("keys") or []:
        if key_entry.get("key") == key:
            return key_entry

    return {}


def lease_of(key_entry: dict, resource: str) -> dict:
    """Return one lease of an overview entry, or an empty dict when it is not listed."""
    for lease in key_entry.get("leases") or []:
        if lease.get("resource") == resource:
            return lease

    return {}


def evict(lease: dict, *scope: str, reason: str = "in the way") -> tuple[int, dict]:
    """Remove a lease as a person who saw it as `lease`; return the exit code and the printed outcome."""
    completed_evict = run_coord(
        "evict",
        str(lease.get("resource")),
        *scope,
        "--holder",
        str(lease.get("holder") or ""),
        "--acquired-at",
        str(lease.get("acquired_at") or ""),
        "--reason",
        reason,
        "--requested-by",
        REQUESTER_NAME,
    )
    printed_outcome = (json.loads(completed_evict.stdout) if completed_evict.stdout.strip() else {})
    return completed_evict.returncode, printed_outcome


def finished_process_pid() -> int:
    """Return the pid of a process that has already exited."""
    finished_process = subprocess.Popen([sys.executable, "-c", "pass"])
    finished_process.wait()
    return finished_process.pid


repository = tempfile.mkdtemp(prefix="overview-")
second_repository = tempfile.mkdtemp(prefix="overview-second-")
records_directory = tempfile.mkdtemp(prefix="overview-records-")
for repository_path in (repository, second_repository):
    subprocess.run(["git", "init", "-q"], cwd=repository_path, check=True)

uproject = "D:/Projects/Sample/Sample.uproject"
repository_key = coord.repo_key(repository)[0]
second_repository_key = coord.repo_key(second_repository)[0]
shared_key = coord.SHARED_KEY_PREFIX + coord.repo_key(uproject)[0]
repository_state = coord.coordination_root() / repository_key
second_repository_state = coord.coordination_root() / second_repository_key
shared_state = coord.coordination_root() / shared_key
unknown_state = coord.coordination_root() / ("0" * 40)

try:
    # --- what the sessions hold -----------------------------------------------------------------
    repository_scope = ("--repo", repository, "--ttl", LONG_TTL_SECONDS)
    check("alpha builds", acquire("alpha", "build", *repository_scope, "--purpose", "build the editor"), 0)
    check("alpha stages", acquire("alpha", "index", "--repo", repository, "--ttl", "0"), 0)
    gone_pid = str(finished_process_pid())
    check("a lease whose process has ended", acquire("gamma", "tests", *repository_scope, "--pid", gone_pid), 0)
    check(
        "beta drives the editor",
        acquire("beta", "editor", "--shared", uproject, "--ttl", LONG_TTL_SECONDS, "--project-root", repository),
        0,
    )
    second_scope = ("--repo", second_repository, "--ttl", LONG_TTL_SECONDS)
    check(
        "delta builds the second repository, naming it as its project root",
        acquire("delta", "build", *second_scope, "--project-root", second_repository),
        0,
    )
    # The second repository's sessions have ended: only the lease names the repository now.
    shutil.rmtree(second_repository_state / coord.SESSIONS_DIRNAME)

    # A key nothing under it names: a lease left without presence or project root.
    (unknown_state / coord.LEASES_DIRNAME).mkdir(parents=True)
    (unknown_state / coord.LEASES_DIRNAME / "build.json").write_text(
        json.dumps({
            "resource": "build",
            "holder": "nobody-knows",
            "pid": None,
            "acquired_at": "2026-01-01T00:00:00+00:00",
            "expires_at": "2099-01-01T00:00:00+00:00",
            "purpose": "",
        }),
        encoding="utf-8",
    )

    # --- the person's view ----------------------------------------------------------------------
    first_view = overview()
    check("the state root is named", first_view.get("state_root"), coord.coordination_root().as_posix())
    check("every key with a lease is listed", len(first_view.get("keys") or []), 4)
    check(
        "repositories come before shared resources, unknown paths last among them",
        [key_entry.get("kind") for key_entry in first_view.get("keys") or []],
        ["repository", "repository", "repository", "shared"],
    )

    repository_entry = key_entry_of(first_view, repository_key)
    check("the repository is named from a presence record", repository_entry.get("path"), coord.repo_key(repository)[1])
    check("and says where the name came from", repository_entry.get("path_source"), "presence")
    check(
        "the sessions present in the repository are listed",
        sorted(presence.get("session") for presence in repository_entry.get("present_sessions") or []),
        ["alpha", "gamma"],
    )
    build_lease = lease_of(repository_entry, "build")
    check("a held lease is held", build_lease.get("state"), coord.LEASE_STATE_HELD)
    check("its holder counts as live", build_lease.get("is_holder_live"), True)
    check(
        "its holder and purpose are shown",
        (build_lease.get("holder"), build_lease.get("purpose")),
        ("alpha", "build the editor"),
    )
    check("its remaining time is positive", 0 < (build_lease.get("remaining_seconds") or 0) <= 600, True)
    check("an expired lease is expired", lease_of(repository_entry, "index").get("state"), coord.LEASE_STATE_EXPIRED)
    tests_lease = lease_of(repository_entry, "tests")
    check(
        "a lease whose process ended reads as such",
        (tests_lease.get("state"), tests_lease.get("is_pid_alive"), tests_lease.get("is_holder_live")),
        (coord.LEASE_STATE_HOLDER_GONE, False, False),
    )

    second_entry = key_entry_of(first_view, second_repository_key)
    check(
        "a repository without presence is named from a lease's project root",
        (second_entry.get("path"), second_entry.get("path_source")),
        (coord.repo_key(second_repository)[1], "lease"),
    )

    shared_entry = key_entry_of(first_view, shared_key)
    check(
        "the shared resource is named by the path it is keyed by",
        (shared_entry.get("kind"), shared_entry.get("path")),
        ("shared", coord.repo_key(uproject)[1]),
    )
    editor_lease = lease_of(shared_entry, "editor")
    check(
        "a shared lease shows where its holder works",
        editor_lease.get("project_root"),
        repository,
    )

    unknown_entry = key_entry_of(first_view, unknown_state.name)
    check(
        "a key no record names has no path",
        (unknown_entry.get("path"), unknown_entry.get("path_source")),
        (None, None),
    )

    # The live sessions name the holders, and a live session's directory names an unnamed repository.
    unknown_repository = tempfile.mkdtemp(prefix="overview-unknown-")
    subprocess.run(["git", "init", "-q"], cwd=unknown_repository, check=True)
    unknown_repository_state = coord.coordination_root() / coord.repo_key(unknown_repository)[0]
    shutil.copytree(unknown_state, unknown_repository_state)
    Path(records_directory, "1.json").write_text(
        json.dumps({"sessionId": "alpha", "name": "builder", "status": "busy", "cwd": unknown_repository}),
        encoding="utf-8",
    )
    named_view = overview(records_directory)
    check(
        "the holder's name comes from its session record",
        lease_of(key_entry_of(named_view, repository_key), "build").get("holder_name"),
        "builder",
    )
    check(
        "the live sessions are listed",
        [(record.get("session"), record.get("name")) for record in named_view.get("sessions") or []],
        [("alpha", "builder")],
    )
    check(
        "a repository named by no record is found from a live session's directory",
        key_entry_of(named_view, unknown_repository_state.name).get("path_source"),
        "session-cwd",
    )
    shutil.rmtree(unknown_repository_state)
    shutil.rmtree(unknown_repository, ignore_errors=True)

    # --- release keeps refusing everybody but the holder --------------------------------------------
    foreign_release = run_coord("release", "build", "--repo", repository, "--session-id", "intruder")
    check(
        "release by another session is still refused",
        foreign_release.stdout.strip(),
        "not released (not the holder)",
    )
    check("and the lease stays", (repository_state / "leases" / "build.json").exists(), True)

    # --- a person removes a live lease ------------------------------------------------------------
    exit_code, outcome = evict(build_lease, "--key", repository_key)
    check("a live lease is removed", (exit_code, outcome.get("outcome")), (0, "released"))
    check("the outcome says its holder was live", outcome.get("was_holder_live"), True)
    check("the lease file is gone", (repository_state / "leases" / "build.json").exists(), False)
    events_text = (repository_state / "events.log").read_text(encoding="utf-8")
    forced_lines = [line for line in events_text.splitlines() if f"\t{coord.FORCED_RELEASE_EVENT}\t" in line]
    check("the event log records the removal once", len(forced_lines), 1)
    expected_parts = (REQUESTER_NAME, "holder=alpha", "holder_live=True", "reason=in the way")
    check(
        "with the requester, the holder and the reason",
        all(part in forced_lines[0] for part in expected_parts),
        True,
    )

    exit_code, outcome = evict(build_lease, "--key", repository_key)
    check("removing it again finds nothing", (exit_code, outcome.get("outcome")), (4, "absent"))

    # --- a lease given back and taken again while the person looked is left alone -------------------
    check("epsilon takes the build", acquire("epsilon", "build", *repository_scope), 0)
    replaced_view = overview()
    replaced_lease = lease_of(key_entry_of(replaced_view, repository_key), "build")
    epsilon_scope = ("--repo", repository, "--session-id", "epsilon")
    check("epsilon gives it back", run_coord("release", "build", *epsilon_scope).returncode, 0)
    # The same session takes it again a second later: only the acquisition time tells the two leases apart.
    time.sleep(ACQUISITION_CLOCK_STEP_SECONDS)
    check("epsilon takes the build again", acquire("epsilon", "build", *repository_scope), 0)
    exit_code, outcome = evict(replaced_lease, "--key", repository_key)
    check("a lease taken again is not removed", (exit_code, outcome.get("outcome")), (4, "changed"))
    check("the new lease is still there", (repository_state / "leases" / "build.json").exists(), True)
    check("and the outcome shows the lease that is there now", (outcome.get("lease") or {}).get("holder"), "epsilon")

    # A renewal moves only the expiry: the person's choice still names the same lease.
    renewed_view = overview()
    renewed_lease = lease_of(key_entry_of(renewed_view, repository_key), "build")
    check("epsilon renews", run_coord("renew", "build", *epsilon_scope, "--ttl", "1200").stdout.strip(), "renewed")
    exit_code, outcome = evict(renewed_lease, "--repo", repository)
    check("a renewed lease is still the one the person saw", (exit_code, outcome.get("outcome")), (0, "released"))

    # --- shared leases ----------------------------------------------------------------------------
    exit_code, outcome = evict(editor_lease, "--repo", repository)
    check("a shared lease is not found on the repository side", (exit_code, outcome.get("outcome")), (4, "absent"))
    check("and stays", (shared_state / "leases" / "editor.json").exists(), True)
    exit_code, outcome = evict(editor_lease, "--key", shared_key)
    check("a shared lease is removed through its key", (exit_code, outcome.get("outcome")), (0, "released"))
    shared_events_text = (shared_state / "events.log").read_text(encoding="utf-8")
    check("the shared event log records it", f"\t{coord.FORCED_RELEASE_EVENT}\t" in shared_events_text, True)

    check("beta drives the editor again", acquire("beta", "editor", "--shared", uproject, "--ttl", LONG_TTL_SECONDS), 0)
    again_lease = lease_of(key_entry_of(overview(), shared_key), "editor")
    exit_code, outcome = evict(again_lease, "--shared", uproject)
    check("a shared lease is removed through --shared as well", (exit_code, outcome.get("outcome")), (0, "released"))

    # --- what the caller has to say ----------------------------------------------------------------
    seen_lease = ("--holder", "a", "--acquired-at", "x")
    usage_cases = (
        ("no holder", ("evict", "build", "--key", repository_key, "--acquired-at", "x")),
        ("no scope", ("evict", "build", *seen_lease)),
        ("two scopes", ("evict", "build", "--key", repository_key, "--repo", repository, *seen_lease)),
        ("a key that is a path", ("evict", "build", "--key", "../outside", *seen_lease)),
    )
    for label, arguments in usage_cases:
        check(f"{label} is a usage error", run_coord(*arguments).returncode, 1)

    exit_code, outcome = evict({"resource": "build", "holder": "a", "acquired_at": "x"}, "--key", "f" * 40)
    check("a key with no directory finds nothing", (exit_code, outcome.get("outcome")), (4, "absent"))
finally:
    for directory in (repository, second_repository, records_directory):
        shutil.rmtree(directory, ignore_errors=True)
    for state_directory in (repository_state, second_repository_state, shared_state, unknown_state):
        shutil.rmtree(state_directory, ignore_errors=True)

print()
print("FAILURES:", (failures if failures else "none"))
sys.exit((1 if failures else 0))
