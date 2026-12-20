"""
Cross-session coordination primitives for repositories worked on by more than one
AI session at a time.

The whole point of this tool is to stay invisible when a repository has only one
active session. Nothing here registers a session up front, nothing runs in the
background, and every operation is a handful of local file operations.

Design rules that the rest of this file follows:

  * fail-open. A corrupt state file, a permission error or an unreadable clock
    must never stop somebody from building or committing. The cost of skipping
    coordination is "occasionally two sessions collide", which is exactly the
    situation that exists today. The cost of failing closed is "work stops".
  * fail-open, but never silently. Every skipped evaluation is written to the
    event log and printed to stderr, so that a coordinator that has quietly
    stopped working is visible in `coord doctor` instead of looking like a
    repository where no contention ever happens.
  * leases, not locks. Sessions are killed, crash, and are closed mid-hold. A
    holder that stops renewing loses the lease; nothing needs a clean release.

State lives outside the repository, under <state root>/<repo-key>/, so it can
never be committed by accident and needs no per-project .gitignore entry. The
state root is a directory of the framework's user data area unless the user
names another one (see coordination_root).

This script names no agent product. What it needs to know about the agent that
started it - which environment variables carry the session's identifier and the
agent's pid, and where live sessions are recorded - reaches it through the
variables the framework's launcher sets. Without them it still coordinates:
callers then have to pass --session-id, and no session has a name.

Usage:
  coord.py acquire <resource> --ttl <seconds> [--purpose TEXT] [--params-hash H]
  coord.py renew   <resource> --ttl <seconds>
  coord.py release <resource>
  coord.py inspect <resource>
  coord.py touch-edit
  coord.py sessions
  coord.py status
  coord.py doctor
  coord.py peers
  coord.py state-root
  coord.py want --engine V (--test PATTERN... | --decline | --clear) [--note TEXT]
  coord.py window-open    --engine V [--departs-in MINUTES]
  coord.py window-status  --engine V
  coord.py window-wait    --engine V [--timeout SECONDS]
  coord.py window-collect --engine V
  coord.py window-close   --engine V [--result SESSION=EXIT_CODE=REPORT_DIR]... [--abort REASON]
  coord.py window-result  --engine V
  coord.py retire [--session-id ID] [--pid AGENT_PID]
  coord.py overview
  coord.py evict <resource> (--key KEY | --repo PATH | --shared PATH) --holder SESSION --acquired-at TIME
                 [--reason TEXT] [--requested-by NAME]

Looking from outside (a person, not a session):
  `overview` prints, as one JSON document, every repository and shared resource
  under the state root that has a lease or a present session: its leases with
  their holders and how each stands, the sessions present there, and the live
  agent sessions. A key is a hash of the path it was made from, so the path is
  looked up in what the key's own records name (see Coordinator.key_path) and
  is null when none names it.

  `evict` removes one lease whoever holds it, for a person who has decided the
  lease is in the way. It is not `release`: that one refuses every caller but
  the holder, because a session releasing somebody else's lease is a bug. The
  caller names the lease as it saw it - the holder and the acquisition time -
  and the lease is removed only while it is still that one, so a lease that was
  given back and taken again while the person looked is left alone. --key is a
  key directory as `overview` printed it; with it, a shared lease cannot be
  looked for on the repository side by mistake. The event log records the
  removal as `release-forced`, with the reason.

Ending a session:
  `retire` gives back, under every repository and shared resource, the leases
  the ending session holds and removes its presence records. A lease whose pid
  is another process that is still running (a build the session started in the
  background) is kept: that process gives it back itself. --pid names the agent
  process, whose leases are released; by default it is read from the environment.
  The session-end hook does the same, in its own process, when the agent ends
  or clears a conversation.

Engine windows:
  A window gathers the automation-test runs several sessions need on one engine
  version that is not the tree's usual one, so that the tree is built for that
  engine once rather than once per session (and switched back once rather than
  once per session). The driver opens it, other sessions register what they
  want run (`want`) or decline, and the driver collects, builds, runs each
  requester's tests and closes it. Nothing here negotiates: the window leaves at
  its departure time, or earlier once every invited session has answered.

Exit codes:
  0 = the caller may proceed (acquired, released, or coordination unavailable)
  3 = the resource is held by another live session (`acquire`, `window-open`,
      `window-collect`)
  4 = there is no such window, or the caller is not its driver, or `window-wait`
      ran out of time; for `evict`, the lease was not removed: there is none, it
      is no longer the one the caller saw, another process is moving it right
      now, or it could not be deleted (the printed `outcome` says which)
  1 = usage error

  `evict` fails open like every command: when coordination is unavailable it
  exits with 0 and prints nothing on stdout. A caller reads the outcome from the
  printed JSON, never from the exit code alone.
"""

import argparse
import ctypes
import errno
import hashlib
import json
import os
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Final

SCHEMA_VERSION: Final = 1

# Environment variable that names the directory all state lives in. It outranks the user's
# configuration file; the tests use it to keep their state apart from the real one.
STATE_ROOT_VARIABLE: Final = 'ADF_SESSION_COORDINATION_STATE'

# Environment variable that moves the framework's user data area away from its default place.
USER_DATA_VARIABLE: Final = 'ADF_HOME'

# Directory of the user data area below the home directory, when the variable is not set.
USER_DATA_DIRECTORY: Final = '.adf'

# The user's configuration of this pack, relative to the user data area.
CONFIG_RELATIVE_PATH: Final = Path('config') / 'session-coordination.json'

# Key of the configuration that names the directory all state lives in.
CONFIG_STATE_ROOT_KEY: Final = 'stateRoot'

# Where all state lives when nothing names another place, relative to the user data area.
DEFAULT_STATE_RELATIVE_PATH: Final = Path('state') / 'session-coordination'

# Variable in which the launcher lists the environment variables that carry the identifier of
# the agent session, separated by commas.
SESSION_ID_VARIABLES_VARIABLE: Final = 'ADF_SESSION_ID_VARIABLES'

# Variable in which the launcher lists the environment variables that carry the pid of the
# agent process, separated by commas.
SESSION_PID_VARIABLES_VARIABLE: Final = 'ADF_SESSION_PID_VARIABLES'

# Variable in which the launcher lists the directories that hold one JSON record per live agent
# session, separated like the entries of the executable search path.
SESSION_RECORD_DIRECTORIES_VARIABLE: Final = 'ADF_SESSION_RECORD_DIRECTORIES'

SESSIONS_DIRNAME = 'sessions'
LEASES_DIRNAME = 'leases'
GRAVEYARD_DIRNAME = 'graveyard'
EVENTS_FILENAME: Final = 'events.log'

# One file per engine window, per engine version, beside the leases.
WINDOWS_DIRNAME: Final = 'windows'

# One file per session and engine version: the tests that session wants run on that
# engine, or its "not this time".
DEMANDS_DIRNAME: Final = 'demands'

# What a closed window left for each of its requesters to read.
WINDOW_RESULTS_DIRNAME: Final = 'window-results'

# How long a window waits for answers when its opener names no time. Long enough for
# a session in the middle of a short tool call to see the message and answer it.
DEFAULT_WINDOW_DEPARTS_IN_MINUTES: Final = 10

# How long a running window may keep the build lease: one build plus every
# requester's test run. A driver that dies mid-run frees the tree after this.
WINDOW_RUN_TTL_SECONDS: Final = 3 * 60 * 60

# A gathering window nobody collected this long after its departure time is
# abandoned, and the next opener for the same engine may replace it.
WINDOW_ABANDONED_AFTER_SECONDS: Final = 30 * 60

# A demand older than this is forgotten: the work it described has moved on.
DEMAND_TTL_SECONDS: Final = 4 * 60 * 60

# How often window-wait looks again.
WINDOW_WAIT_POLL_SECONDS: Final = 5.0

# Recorded as the build lease's parameter identity while a window runs, so that a
# build of anything else sees "different parameters" and waits instead of joining.
WINDOW_PARAMS_HASH_PREFIX: Final = 'engine-window:'

# The first line of every message about a window. The receiving side's hook matches
# on it, so it is spelled once here and once in that hook.
WINDOW_MESSAGE_PREFIX: Final = '[session-coordination] engine window'

# A session record older than this is treated as gone. Long enough that a session
# reading a large file or waiting on a build is not declared dead, short enough
# that yesterday's sessions do not make a repository look busy forever.
SESSION_PRESENCE_TTL_SECONDS = 4 * 60 * 60

# Windows can fail os.replace() while a reader holds the file open. The retry
# window is deliberately tiny: readers open, read and close in one go.
REPLACE_RETRY_ATTEMPTS = 3
REPLACE_RETRY_SLEEP_SECONDS = 0.05

# Only one session at a time may move a given lease aside. The marker sits beside
# the lease it guards. Ten seconds is far longer than the few milliseconds an
# eviction takes, and short enough that a session killed mid-eviction does not
# leave the resource unevictable: past it, the marker is treated as abandoned.
# State for a resource no repository owns is keyed by the resource itself. The
# prefix keeps the two namespaces apart in coordination/ and makes it obvious at a
# glance which kind a directory is.
SHARED_KEY_PREFIX = 'shared-'

EVICTION_RIGHT_SUFFIX = '.evict'
EVICTION_RIGHT_STALE_SECONDS = 10

# Error OpenProcess reports on Windows for a pid no process has. It is the only answer that
# proves a process is gone; every other failure to open one leaves it alive (see is_pid_alive).
WINDOWS_ERROR_INVALID_PARAMETER = 87

# Error OpenProcess reports on Windows for a process that exists but may not be opened, such
# as one of another user or an elevated one. Named so the tests can play it.
WINDOWS_ERROR_ACCESS_DENIED: Final = 5

# Access right that is enough to read a process's exit code, and is granted for far more
# processes than the full query right.
WINDOWS_PROCESS_QUERY_LIMITED_INFORMATION: Final = 0x1000

# Exit code Windows reports for a process that has not exited yet.
WINDOWS_STILL_ACTIVE: Final = 259

# Kind of the event-log line written when a person removes a lease that may be somebody else's.
FORCED_RELEASE_EVENT: Final = "release-forced"

# Exit code of `evict` when the lease was not removed (see the module docstring).
EVICT_NOT_REMOVED_EXIT_CODE: Final = 4

# How each lease stands in `overview`: inside its lifetime with a holder that may be working.
LEASE_STATE_HELD: Final = "held"

# How each lease stands in `overview`: past its expiry time.
LEASE_STATE_EXPIRED: Final = "expired"

# How each lease stands in `overview`: inside its lifetime, but the process it names has ended.
LEASE_STATE_HOLDER_GONE: Final = "holder-gone"

# What a key directory coordinates: a repository, keyed by its top level.
KEY_KIND_REPOSITORY: Final = "repository"

# What a key directory coordinates: a resource no repository owns, keyed with SHARED_KEY_PREFIX.
KEY_KIND_SHARED: Final = "shared"


class CoordinationUnavailable(Exception):
    """Raised when coordination cannot be evaluated. Always resolves to fail-open."""


def user_data_root() -> Path:
    """The framework's user data area on this machine."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, '')
    return (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)


def coordination_root() -> Path:
    """
    The directory all state lives in. Kept out of the repository on purpose (see
    the module docstring).

    Every caller on a machine has to arrive at the same directory, or two
    sessions coordinate against separate state and never see each other. The
    answer therefore depends on nothing a single caller could differ in: the
    environment variable, then the user's configuration file, then the default
    place in the user data area.

    A configuration file that exists but cannot be used is not skipped: falling
    back to the default would move this caller to a directory the user did not
    choose, without a word. It is reported as coordination being unavailable.
    """
    named_root = os.environ.get(STATE_ROOT_VARIABLE, '')
    if named_root:
        return Path(named_root)

    config_path = user_data_root() / CONFIG_RELATIVE_PATH
    if not config_path.is_file():
        return user_data_root() / DEFAULT_STATE_RELATIVE_PATH

    try:
        with open(config_path, 'r', encoding='utf-8') as handle:
            configuration = json.load(handle)
    except (OSError, ValueError) as error:
        raise CoordinationUnavailable(f'cannot read {config_path}: {error}')

    if not isinstance(configuration, dict):
        raise CoordinationUnavailable(f'{config_path} must hold a JSON object')

    configured_root = configuration.get(CONFIG_STATE_ROOT_KEY)
    if configured_root is None:
        return user_data_root() / DEFAULT_STATE_RELATIVE_PATH
    if not isinstance(configured_root, str) or not configured_root.strip():
        raise CoordinationUnavailable(f"'{CONFIG_STATE_ROOT_KEY}' in {config_path} must be a directory path")

    return Path(configured_root.strip()).expanduser()


def named_environment_values(list_variable: str) -> list[str]:
    """
    The values of the environment variables that another variable lists by name.

    The launcher says which variables the installed agents use; the values are
    then read from this process's own environment. Unset and empty ones are left out.
    """
    values: list[str] = []
    for variable_name in os.environ.get(list_variable, '').split(','):
        value = os.environ.get(variable_name.strip(), '').strip()
        if variable_name.strip() and value:
            values.append(value)
    return values


def utc_now():
    return datetime.now(timezone.utc)


def to_iso(moment):
    return moment.isoformat(timespec='seconds')


def parse_iso(text):
    try:
        parsed = datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


def normalize_repo_path(path):
    """
    Produce the string a repository is keyed by.

    Two spellings of the same repository must land on the same key or the two
    sessions coordinate against separate state and never see each other. The
    known ways to get two spellings on this platform are a lowercase drive letter
    (VS Code launches its terminal that way) and a symlinked checkout, so both are
    resolved here rather than trusted.
    """
    resolved = Path(path).resolve()
    text = str(resolved).replace('\\', '/').rstrip('/')
    if os.name == 'nt':
        text = text.lower()
    return text


def find_repo_root(start=None):
    """Return the git top level for 'start', or None when it is not a repository."""
    try:
        completed = subprocess.run(
            ['git', 'rev-parse', '--show-toplevel'],
            cwd=start or os.getcwd(),
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception:
        return None
    if completed.returncode != 0:
        return None
    top_level = completed.stdout.strip()
    return top_level or None


def repo_key(repo_root):
    normalized = normalize_repo_path(repo_root)
    digest = hashlib.sha1(normalized.encode('utf-8')).hexdigest()
    return digest, normalized


def key_kind(key: str) -> str:
    """Whether a key directory's name is that of a repository or of a shared resource."""
    return (KEY_KIND_SHARED if key.startswith(SHARED_KEY_PREFIX) else KEY_KIND_REPOSITORY)


def key_of_normalized_path(normalized_path: str, kind: str) -> str:
    """The key directory name an already normalized path of the given kind is kept under."""
    digest = hashlib.sha1(normalized_path.encode("utf-8")).hexdigest()
    return (SHARED_KEY_PREFIX + digest if kind == KEY_KIND_SHARED else digest)


def is_key_name(text: str) -> bool:
    """True for a name that can only be one directory directly under the state root."""
    return (
        bool(text) and
        text not in (".", "..") and
        "/" not in text and
        "\\" not in text and
        ":" not in text
    )


def one_line(text: str) -> str:
    """Text with its tabs and line breaks turned into spaces, so it stays one field of the event log."""
    return " ".join(text.split())


def session_id(explicit=None):
    """
    Identify the caller.

    The agent's own session identifier is the strongest signal: it is stable for
    a whole conversation and is inherited by subagents, which is what lets a lease
    taken when files were staged still cover the subagent that writes the commit.

    What matters about an identity is not that it is unique per invocation but
    that it is *the same* one across them. coord.py acquires in one process and
    releases in another, so an identity derived from the clock differs between
    the two calls and the holder can no longer release its own lease: the release
    is refused as foreign and the resource sits idle until its TTL expires. That
    is the same shape as I-1 (see the pack's README) - a value read from the short-lived
    coord.py process instead of from the long-lived one that owns the lease.

      * explicit (--session-id): named by a long-running caller that outlives
        these invocations. This is what build.py passes.
      * the agent's session identifier, then the agent's pid, read from the
        environment variables the launcher names: stable for the whole session.
      * last resort: derived from the clock, and therefore NOT stable across
        invocations. A caller that will later release, renew, or inspect its own
        lease must pass --session-id rather than rely on this.
    """
    if explicit and explicit.strip():
        return explicit.strip()
    session_values = [
        *named_environment_values(SESSION_ID_VARIABLES_VARIABLE),
        *named_environment_values(SESSION_PID_VARIABLES_VARIABLE),
    ]
    if session_values:
        return session_values[0]
    return f'pid-{os.getppid()}-{int(time.time())}'


def holder_pid(bind_to_this_process, explicit_pid=None):
    """
    Decide which pid, if any, should shorten this lease's life.

    Getting this wrong is worse than not recording a pid at all. The obvious
    choice - os.getpid() - is wrong for every caller that acquires and exits,
    which is most of them: a hook or a wrapper script is gone milliseconds later,
    so its pid is dead while the session that owns the lease is very much alive,
    and every other session would read that as "expired" and take the lease.

    That includes this very script when it is invoked as a subprocess: os.getpid()
    is then the pid of a coord.py that exits immediately, not of the build holding
    the lease. A long-running caller therefore passes its own pid explicitly.

      * explicit_pid (--pid): the process that will hold the lease, named by the
        caller. This is what build.py uses.
      * bind_to_this_process (--bind-pid): only correct when coord.py itself is the
        long-lived holder, which is rare.
      * otherwise: the agent process, which lives as long as the session that
        owns the lease does.
      * none of the above: no pid at all, and the TTL alone decides.
    """
    if explicit_pid:
        return explicit_pid
    if bind_to_this_process:
        return os.getpid()
    session_processes = named_environment_values(SESSION_PID_VARIABLES_VARIABLE)
    session_process = (session_processes[0] if session_processes else '')
    if session_process.isdigit():
        candidate = int(session_process)
        # Record it only if this process can actually see it: an unverifiable pid
        # is worse than no pid, because no pid falls back to the TTL, which is the
        # only thing that was ever supposed to end a lease on its own.
        #
        # A pid is left out only when the system says no such process exists. One
        # this process merely cannot open is recorded, and is_pid_alive() keeps
        # calling it alive (see there).
        if is_pid_alive(candidate):
            return candidate
        return None
    return None


def is_pid_alive(pid):
    """
    Best-effort liveness for a lease holder.

    Only ever used to expire a lease sooner than its TTL would. The answer is
    never the sole reason to take a lease away, because a wrong "dead" here would
    hand a resource to two sessions at once.
    """
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return True
    if os.name == 'nt':
        return is_windows_pid_alive(pid)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        # A process owned by somebody else. It exists.
        return True
    except OSError as error:
        if error.errno == errno.ESRCH:
            return False
        # Anything unrecognised: assume alive and let the TTL settle it.
        return True
    except Exception:
        return True


def query_windows_process(pid: int) -> tuple[int, int | None]:
    """
    Ask Windows about one pid: the error opening it, and its exit code.

    The error is 0 when the process was opened. The exit code is None when the
    process could not be opened, or when Windows would not tell it. Kept apart
    from is_windows_pid_alive() so that the tests can play answers no real
    process gives on demand, such as a refused open.
    """
    # Imported here because the module only describes the types of the Windows API.
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL

    process_handle = kernel32.OpenProcess(WINDOWS_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not process_handle:
        return ctypes.get_last_error(), None

    try:
        exit_code = wintypes.DWORD()
        has_exit_code = kernel32.GetExitCodeProcess(process_handle, ctypes.byref(exit_code))
        return 0, (exit_code.value if has_exit_code else None)
    finally:
        kernel32.CloseHandle(process_handle)


def is_windows_pid_alive(pid: int) -> bool:
    """
    Liveness of a pid on Windows, asked of the system rather than signalled.

    os.kill(pid, 0) cannot answer this on Windows: CPython turns signal 0 into a
    console Ctrl+C event, which fails with error 87 for every process outside the
    caller's console group, running or not. Measured: an absent pid and the live
    agent host gave the same error, so every stale lease looked held until its TTL.

    Opening the process and reading its exit code tells the cases apart. Only two
    answers count as dead: OpenProcess saying no process has the pid (87), and an
    exit code other than still-active. A process that exists but may not be opened,
    and any failure nobody can explain, count as alive - a false "dead" hands one
    resource to two sessions, while a false "alive" only waits out the TTL. For the
    same reason a process that happened to exit with code 259, and a pid a later
    process has taken over, read as alive.
    """
    try:
        open_error, exit_code = query_windows_process(pid)
    except (OSError, AttributeError, ValueError, ctypes.ArgumentError):
        return True

    if open_error == WINDOWS_ERROR_INVALID_PARAMETER:
        return False

    if open_error:
        return True

    return (exit_code is None or exit_code == WINDOWS_STILL_ACTIVE)


def session_record_directories() -> list[Path]:
    """The directories in which the installed agents keep one record per live session."""
    listed_directories = os.environ.get(SESSION_RECORD_DIRECTORIES_VARIABLE, '')
    return [Path(directory) for directory in listed_directories.split(os.pathsep) if directory]


def read_session_records() -> list[dict]:
    """
    Every live agent session's own record, or an empty list.

    An agent that supports it writes one JSON file per running session, holding
    the session id (`sessionId`, the same value a lease records as its holder),
    the name other sessions can message it by (`name`), its status and its
    working directory (`cwd`). That makes it the one place a script can turn a
    lease holder into somebody another session can message. It is not a published
    format, so every failure to read it means "no peers known", never an error -
    and so does an agent that keeps no such records.
    """
    records: list[dict] = []
    entries: list[Path] = []
    for directory in session_record_directories():
        try:
            entries.extend(sorted(directory.glob('*.json')))
        except OSError:
            continue

    for entry in entries:
        try:
            with open(entry, 'r', encoding='utf-8') as handle:
                record = json.load(handle)
        except (OSError, ValueError):
            continue
        if isinstance(record, dict) and record.get('sessionId'):
            records.append(record)
    return records


def session_record(session: str | None) -> dict:
    """The agent's own record of one session, or an empty dict when it is not live."""
    if not session:
        return {}
    for record in read_session_records():
        if record.get('sessionId') == session:
            return record
    return {}


def clean_engine_version(engine: str) -> str:
    """The engine version as a file name, or an empty string when nothing usable is left."""
    return ''.join(character for character in engine.strip() if character.isalnum() or character in '._-')


def window_bell_text(window: dict, window_path: Path) -> str:
    """
    The message the driver sends to every invited session when a window opens.

    The first line is what the receiving hook recognises; the record path on the
    last line is what it reads to confirm the sender really is this window's driver.
    """
    engine = window.get('engine')
    driver = window.get('driver_name') or window.get('driver')
    return '\n'.join([
        f'{WINDOW_MESSAGE_PREFIX} {engine} open until {window.get("departs_at")}',
        f'{driver} will build this repository once with UE {engine} at that time and run, one session '
        f'after another, the automation tests other sessions register for it.',
        f'If your own work needs a UE {engine} test run and is ready to be tested, register those tests; '
        f'otherwise decline, so the window can leave as soon as everyone has answered. '
        f'Do nothing else because of this message.',
        'How: the join-window skill of session-coordination',
        f'Window record: {window_path.as_posix()}',
    ])


def window_result_text(result: dict, result_path: Path) -> str:
    """The message the driver sends to one requester once the window has closed."""
    engine = result.get('engine')
    outcome = result.get('outcome')
    if outcome == 'completed':
        detail = (
            f'Your tests ({", ".join(result.get("tests") or [])}) ran with exit code '
            f'{result.get("exit_code")}; the report is in {result.get("report_path")}.'
        )
    elif outcome == 'aborted':
        detail = (
            f'The window was called off before your tests ran: {result.get("reason")}. '
            f'Your request is still registered for the next one.'
        )
    else:
        detail = 'Your tests were not run in this window; your request is still registered for the next one.'
    return '\n'.join([
        f'{WINDOW_MESSAGE_PREFIX} {engine} finished: {outcome}',
        detail,
        'How: the join-window skill of session-coordination',
        f'Result record: {result_path.as_posix()}',
    ])


class Coordinator:
    """Leases, presence and engine windows of one repository (or one shared resource) for one session."""

    def __init__(
        self,
        repo_root: str,
        session: str | None = None,
        shared_key: str | None = None,
        state_directory: Path | None = None,
    ) -> None:
        self.repo_root = repo_root
        if state_directory is not None:
            # An existing key directory, found by listing the state root rather than
            # by naming what it is keyed by. The path it was keyed by is not stored
            # anywhere, so it stays unknown.
            self.key, self.normalized_path = state_directory.name, ""
        elif shared_key:
            # Keyed by the shared thing, not by a repository. Prefixed so the two
            # namespaces can never collide, and so `coordination/` stays readable
            # when something goes wrong.
            digest, normalized = repo_key(shared_key)
            self.key, self.normalized_path = SHARED_KEY_PREFIX + digest, normalized
        else:
            self.key, self.normalized_path = repo_key(repo_root)
        self.root = (state_directory if state_directory is not None else coordination_root() / self.key)
        self.sessions_dir = self.root / SESSIONS_DIRNAME
        self.leases_dir = self.root / LEASES_DIRNAME
        self.graveyard_dir = self.leases_dir / GRAVEYARD_DIRNAME
        self.events_path = self.root / EVENTS_FILENAME
        self.session = session_id(session)

    # -- infrastructure ---------------------------------------------------

    def ensure_directories(self):
        try:
            self.graveyard_dir.mkdir(parents=True, exist_ok=True)
            self.sessions_dir.mkdir(parents=True, exist_ok=True)
        except Exception as error:
            raise CoordinationUnavailable(f'cannot create state directory: {error}')

    def log_event(self, kind, detail=''):
        """
        Append one line to the event log.

        Append-only rather than a counter file: several sessions increment at once,
        and a read-modify-write counter loses updates precisely when contention is
        highest, which is when the number matters. Nothing here is load-bearing, so
        a failure to log is swallowed.
        """
        line = f'{to_iso(utc_now())}\t{self.session}\t{kind}\t{detail}\n'
        try:
            self.events_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.events_path, 'a', encoding='utf-8') as handle:
                handle.write(line)
        except Exception:
            pass

    def read_json(self, path, retries=0):
        """
        Read a small JSON file. Opens, reads and closes in one go (see REPLACE_RETRY).

        A lease is claimed by creating the file and filled in immediately after, so
        a reader can arrive while it is still empty. That window means "somebody is
        taking it right now", not "the resource is free", and reporting it as free
        is how two sessions end up holding the same lease. Callers that are about
        to make that decision pass retries.
        """
        for attempt in range(retries + 1):
            try:
                with open(path, 'r', encoding='utf-8') as handle:
                    return json.load(handle)
            except FileNotFoundError:
                return None
            except Exception:
                if attempt < retries:
                    time.sleep(REPLACE_RETRY_SLEEP_SECONDS)
                    continue
                return None
        return None

    def replace_json(self, path, payload):
        """Overwrite an existing file atomically. Used for renewals, never to acquire."""
        temp_path = Path(str(path) + f'.{uuid.uuid4().hex}.tmp')
        try:
            with open(temp_path, 'w', encoding='utf-8') as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=2)
        except Exception as error:
            raise CoordinationUnavailable(f'cannot write {path.name}: {error}')

        for attempt in range(REPLACE_RETRY_ATTEMPTS):
            try:
                os.replace(temp_path, path)
                return
            except PermissionError:
                # Windows: a reader has the destination open right now.
                if attempt == REPLACE_RETRY_ATTEMPTS - 1:
                    break
                time.sleep(REPLACE_RETRY_SLEEP_SECONDS)
            except Exception as error:
                try:
                    temp_path.unlink()
                except Exception:
                    pass
                raise CoordinationUnavailable(f'cannot replace {path.name}: {error}')
        try:
            temp_path.unlink()
        except Exception:
            pass
        raise CoordinationUnavailable(f'cannot replace {path.name}: locked by a reader')

    # -- presence ---------------------------------------------------------

    def session_path(self, identifier=None):
        safe = (identifier or self.session).replace('/', '_').replace('\\', '_')
        return self.sessions_dir / f'{safe}.json'

    def record_presence(self, last_edit=False):
        """
        Write this session's presence record.

        Called from the operations that already coordinate, so a session that only
        reads never appears and never makes the repository look contended. That is
        also why there is no explicit registration step: being present is a
        side effect of doing something worth coordinating.
        """
        path = self.session_path()
        existing = self.read_json(path) or {}
        payload = {
            'schema': SCHEMA_VERSION,
            'session': self.session,
            'pid': os.getpid(),
            'repo': self.normalized_path,
            'paseo_agent_id': os.environ.get('PASEO_AGENT_ID'),
            'first_seen': existing.get('first_seen') or to_iso(utc_now()),
            'last_seen': to_iso(utc_now()),
            'last_edit': to_iso(utc_now()) if last_edit else existing.get('last_edit'),
        }
        try:
            self.sessions_dir.mkdir(parents=True, exist_ok=True)
            with open(path, 'w', encoding='utf-8') as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=2)
        except Exception as error:
            raise CoordinationUnavailable(f'cannot record presence: {error}')
        return payload

    def live_sessions(self):
        """Every session record still inside the presence TTL, most recent first."""
        records = []
        now = utc_now()
        try:
            entries = sorted(self.sessions_dir.glob('*.json'))
        except Exception:
            return records
        for entry in entries:
            record = self.read_json(entry)
            if not record:
                continue
            last_seen = parse_iso(record.get('last_seen'))
            if last_seen is None:
                continue
            age = (now - last_seen).total_seconds()
            if age > SESSION_PRESENCE_TTL_SECONDS:
                continue
            record['age_seconds'] = int(age)
            records.append(record)
        records.sort(key=lambda item: item.get('last_seen') or '', reverse=True)
        return records

    def other_live_sessions(self):
        return [record for record in self.live_sessions() if record.get('session') != self.session]

    # -- leases -----------------------------------------------------------

    def lease_path(self, resource):
        safe = resource.replace('/', '_').replace('\\', '_')
        return self.leases_dir / f'{safe}.json'

    def read_lease(self, resource, retries=0):
        return self.read_json(self.lease_path(resource), retries=retries)

    @staticmethod
    def lease_identity(lease):
        """What makes one lease distinguishable from the next one at the same path."""
        if not lease:
            return None
        return (lease.get('holder'), lease.get('acquired_at'), lease.get('expires_at'))

    def lease_is_expired(self, lease):
        expires_at = parse_iso(lease.get('expires_at'))
        if expires_at is None:
            # An unreadable expiry is treated as expired: a lease nobody can
            # reason about must not be able to block the resource forever.
            return True
        if utc_now() >= expires_at:
            return True
        # Only ever shortens a lease's life, never extends it.
        return not is_pid_alive(lease.get('pid'))

    def take_eviction_right(self, lock_path):
        """
        Become the only session allowed to move this lease aside, or decline.

        Re-checking the lease and renaming it are two steps, and between them the
        file can become a different, live lease that the rename then takes away.
        Re-reading harder does not help: whatever is read, the rename still lands
        later. What removes the window is making sure nobody else is renaming this
        path at the same time, so the only mutation that can slip in between is a
        release (whose rename simply fails) - and that is what this exclusive
        create buys.

        A holder that dies mid-eviction would otherwise block the resource for
        good, so a lock older than the few milliseconds an eviction takes is
        treated as abandoned. Clearing it is itself contended, and the create below
        settles that: whoever wins it holds the right.

        Serialising costs the redundancy that was hiding transient failures: while
        every contender attempted the rename, one of them failing did not matter.
        Both places that relied on it have to pay it back explicitly - the rename
        retries (see evict_expired_lease), and a caller that loses this right waits
        and looks again rather than reporting a refusal (see acquire).
        """
        try:
            with open(lock_path, 'x', encoding='utf-8') as handle:
                handle.write(to_iso(utc_now()))
            return True
        except FileExistsError:
            pass
        except Exception:
            return False

        try:
            age = time.time() - os.path.getmtime(lock_path)
        except Exception:
            return False
        if age < EVICTION_RIGHT_STALE_SECONDS:
            return False
        try:
            os.unlink(lock_path)
        except Exception:
            return False
        try:
            with open(lock_path, 'x', encoding='utf-8') as handle:
                handle.write(to_iso(utc_now()))
            return True
        except Exception:
            return False

    def restore_wrongly_moved_lease(self, target, path):
        """
        Put back a lease this caller moved aside by mistake - never over the top of
        whatever is at the path now.

        For as long as the rename lasted the path was free, and a session that
        claimed it in that window holds the resource. os.replace would overwrite
        that claim without a word and leave two sessions each believing the lease
        is theirs, which is the outcome the whole eviction dance exists to prevent.
        An exclusive create cannot do it: it either lands on a free path or fails.

        When it fails the moved lease stays in the graveyard, and its holder finds
        out the ordinary way - the read-back at the end of acquire(), or a renewal
        reporting it is no longer the holder.
        """
        try:
            body = target.read_text(encoding='utf-8')
        except Exception:
            self.log_event('evict-restore-failed', str(path.name))
            return
        try:
            with open(path, 'x', encoding='utf-8') as handle:
                handle.write(body)
        except FileExistsError:
            self.log_event('evict-restore-superseded', str(path.name))
            return
        except Exception:
            self.log_event('evict-restore-failed', str(path.name))
            return
        try:
            target.unlink()
        except Exception:
            pass

    def evict_expired_lease(self, path, judged_identity):
        """
        Move aside the lease this caller judged expired, and say whether it moved it.

        Renames rather than deletes: the rename is a single contended step, whereas
        delete-then-create lets two callers both succeed at the delete and both
        create afterwards.

        Serialised on the eviction right, so that the re-check below is still true
        when the rename happens. judged_identity is re-checked because the file may
        have been released or renewed since it was judged; taking away a lease that
        is no longer the one judged is how two sessions both come away believing
        they hold the resource.
        """
        lock_path = Path(str(path) + EVICTION_RIGHT_SUFFIX)
        if not self.take_eviction_right(lock_path):
            return False
        try:
            current = self.read_json(path, retries=REPLACE_RETRY_ATTEMPTS)
            if self.lease_identity(current) != judged_identity:
                return False

            target = self.graveyard_dir / f'{path.stem}.{uuid.uuid4().hex}.json'
            try:
                self.graveyard_dir.mkdir(parents=True, exist_ok=True)
            except Exception:
                return False

            # Retried, because this is now the only rename attempt there is. While
            # every contender tried it, one PermissionError from a reader holding
            # the file open was covered by the next contender; serialised, that
            # same error means nobody evicts and the stampede comes away with no
            # winner at all - a lease that outlives its expiry for no reason.
            for attempt in range(REPLACE_RETRY_ATTEMPTS):
                try:
                    os.replace(path, target)
                    break
                except PermissionError:
                    if attempt == REPLACE_RETRY_ATTEMPTS - 1:
                        return False
                    time.sleep(REPLACE_RETRY_SLEEP_SECONDS)
                except Exception:
                    # Gone: released, or evicted by somebody else first.
                    return False

            # The rename is not conditional on content. A renewal landing between
            # the re-check and the rename would change the lease under it, so
            # confirm what actually moved and put it back when it is not the one
            # that was judged.
            moved = self.read_json(target)
            if self.lease_identity(moved) != judged_identity:
                self.restore_wrongly_moved_lease(target, path)
                return False
            return True
        finally:
            try:
                os.unlink(lock_path)
            except Exception:
                pass

    def acquire(
        self,
        resource: str,
        ttl_seconds: float,
        purpose: str = '',
        params_hash: str = '',
        bind_pid: bool = False,
        explicit_pid: int | None = None,
        project_root: str = '',
    ) -> tuple[bool, dict | None]:
        """
        Try to take 'resource'. Returns (acquired, lease).

        Claims with O_CREAT|O_EXCL rather than a write-and-rename: the rename form
        overwrites unconditionally, so two sessions acquiring at the same moment
        would both believe they hold the lease and one would silently lose it.

        Ends by reading back what is actually at the path. Eviction of an expired
        lease is two steps (move the old one aside, create a new one) and nothing
        makes that pair atomic, so the file is the only authority on who holds the
        resource - and it can only ever hold one payload. A caller that created a
        lease and then finds somebody else's there has lost, and says so.
        """
        self.ensure_directories()
        path = self.lease_path(resource)

        for _ in range(3):
            payload = {
                'schema': SCHEMA_VERSION,
                'resource': resource,
                'holder': self.session,
                'pid': holder_pid(bind_pid, explicit_pid),
                'acquired_at': to_iso(utc_now()),
                'expires_at': to_iso(utc_now() + _seconds(ttl_seconds)),
                'purpose': purpose,
                'params_hash': params_hash,
                # Where the holder is working. A shared lease is keyed by something
                # no repository owns, so without this a waiter can name the holder
                # but cannot find anything it writes, such as its build progress.
                'project_root': project_root,
            }
            claimed = False
            try:
                # Claim and fill in one open: a reader that arrives mid-write sees an
                # empty file, which read_lease() retries through rather than reading
                # as "free".
                with open(path, 'x', encoding='utf-8') as handle:
                    json.dump(payload, handle, ensure_ascii=False, indent=2)
                    handle.flush()
                claimed = True
            except FileExistsError:
                pass
            except Exception as error:
                raise CoordinationUnavailable(f'cannot acquire {resource}: {error}')

            if claimed:
                confirmed = self.read_lease(resource, retries=REPLACE_RETRY_ATTEMPTS)
                if self.lease_identity(confirmed) == self.lease_identity(payload):
                    self.log_event('acquire', f'{resource} ttl={ttl_seconds}')
                    return True, payload
                # Evicted between creating and confirming; whoever is there now won.
                self.log_event('acquire-lost', f"{resource} to={(confirmed or {}).get('holder')}")
                return False, confirmed

            existing = self.read_lease(resource, retries=REPLACE_RETRY_ATTEMPTS)
            if existing is None:
                # Either it vanished between the failed create and the read, or a
                # concurrent claim is still filling it in. Try the whole thing again.
                time.sleep(REPLACE_RETRY_SLEEP_SECONDS)
                continue

            if existing.get('holder') == self.session:
                # Re-entrant by design: staging twice, or a subagent continuing the
                # session that staged, must not deadlock against itself.
                existing['expires_at'] = to_iso(utc_now() + _seconds(ttl_seconds))
                try:
                    self.replace_json(path, existing)
                except CoordinationUnavailable:
                    pass
                return True, existing

            if self.lease_is_expired(existing):
                if self.evict_expired_lease(path, self.lease_identity(existing)):
                    self.log_event('evict', f"{resource} previous_holder={existing.get('holder')}")
                    continue
                # Either somebody else evicted it first, or what sits there now is a
                # different, live lease. Re-read rather than assume which.
                current = self.read_lease(resource, retries=REPLACE_RETRY_ATTEMPTS)
                if current is None:
                    continue
                if self.lease_identity(current) == self.lease_identity(existing):
                    # Unchanged: another session holds the eviction right and has
                    # not finished. Reporting "held by <expired lease>" here would
                    # turn every loser of that one race into a refusal, and a
                    # stampede would end with nobody holding anything. Give the
                    # evictor its moment and look again.
                    time.sleep(REPLACE_RETRY_SLEEP_SECONDS)
                    continue
                return False, current

            return False, existing

        return False, self.read_lease(resource, retries=REPLACE_RETRY_ATTEMPTS)

    def renew(self, resource, ttl_seconds):
        path = self.lease_path(resource)
        lease = self.read_lease(resource)
        if not lease or lease.get('holder') != self.session:
            return False
        lease['expires_at'] = to_iso(utc_now() + _seconds(ttl_seconds))
        try:
            self.replace_json(path, lease)
        except CoordinationUnavailable:
            return False
        return True

    def release(self, resource):
        path = self.lease_path(resource)
        lease = self.read_lease(resource)
        if not lease:
            return True
        if lease.get('holder') != self.session:
            # Releasing somebody else's lease is always a bug in the caller.
            self.log_event('release-foreign-denied', f"{resource} holder={lease.get('holder')}")
            return False
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        except Exception as error:
            self.log_event('release-failed', f'{resource} {error}')
            return False
        self.log_event('release', resource)
        return True

    def remove_judged_lease(self, path: Path, judged_identity: tuple | None) -> bool:
        """
        Delete the lease judged to be this session's, unless it changed since it was judged.

        Used when a session ends and gives back what it held, which reads every
        lease first and decides afterwards. In between, a lease this session let
        expire can be evicted and the path claimed by somebody else; deleting by
        path alone would then take that claim away. Serialised on the same eviction
        right an eviction uses, so that the re-check is still true when the file
        goes.
        """
        lock_path = Path(f"{path}{EVICTION_RIGHT_SUFFIX}")
        if not self.take_eviction_right(lock_path):
            return False

        try:
            current = self.read_json(path, retries=REPLACE_RETRY_ATTEMPTS)
            if self.lease_identity(current) != judged_identity:
                return False

            try:
                path.unlink()
            except OSError:
                return False

            return True
        finally:
            try:
                os.unlink(lock_path)
            except OSError:
                pass

    def retire(self, agent_pid: int | None, note: str = "") -> dict:
        """
        Give back what this session holds under this key, because the session is ending.

        Every lease this session is the holder of is released - the editor, the
        index, a build lease, an engine window's run - with one exception: a lease
        whose pid is a different process that is still running. That is a process
        the ending session started and that outlives it, such as a build still
        running in the background. It holds the lease under the session's identity
        and its own pid, gives the lease back itself when it finishes, and releasing
        it here would let another session start a build on top of the running one.
        A lease without a pid, with the agent's own pid, or with a pid that is gone
        has nobody left to give it back.

        The presence record goes too, so that the next session in the same agent
        process does not count its predecessor as somebody else working here.

        Returns what was released, what was kept and why, and whether the presence
        record was removed. The note, if any, is added to the event log line.
        """
        released: list[str] = []
        kept: list[str] = []
        try:
            lease_paths = sorted(self.leases_dir.glob("*.json"))
        except OSError:
            lease_paths = []

        for lease_path in lease_paths:
            lease = self.read_json(lease_path)
            if not isinstance(lease, dict) or lease.get("holder") != self.session:
                continue

            lease_pid = lease.get("pid")
            resource = str(lease.get("resource") or lease_path.stem)
            is_lease_pid_usable = (isinstance(lease_pid, int) and not isinstance(lease_pid, bool) and lease_pid > 0)
            is_held_by_another_process = (
                is_lease_pid_usable and
                lease_pid != agent_pid and
                is_pid_alive(lease_pid)
            )
            if is_held_by_another_process:
                kept.append(f"{resource} pid={lease_pid}")
                continue

            if self.remove_judged_lease(lease_path, self.lease_identity(lease)):
                released.append(resource)
            else:
                # Renewed, evicted or being evicted since it was read; whoever did that owns the outcome.
                kept.append(f"{resource} changed")

        is_presence_removed = False
        try:
            self.session_path().unlink()
            is_presence_removed = True
        except FileNotFoundError:
            pass
        except OSError as error:
            self.log_event("retire-failed", f"presence {error}")

        if released or kept or is_presence_removed:
            detail = f"released={','.join(released) or '-'} kept={','.join(kept) or '-'}"
            note_text = (f" {note}" if note else "")
            self.log_event("retire", f"{detail} presence_removed={is_presence_removed}{note_text}")

        return {
            "key": self.key,
            "released": released,
            "kept": kept,
            "presence_removed": is_presence_removed,
        }

    def all_leases(self):
        leases = []
        try:
            entries = sorted(self.leases_dir.glob('*.json'))
        except Exception:
            return leases
        for entry in entries:
            lease = self.read_json(entry)
            if lease:
                lease['expired'] = self.lease_is_expired(lease)
                leases.append(lease)
        return leases

    def read_events(self, limit=200):
        try:
            with open(self.events_path, 'r', encoding='utf-8') as handle:
                lines = handle.read().splitlines()
        except Exception:
            return []
        return lines[-limit:]

    def key_path(self) -> tuple[str | None, str | None]:
        """
        The path this key was made from, and which record named it; (None, None) when none does.

        The key is a hash, and nothing stores the path beside it on purpose. What
        does store it: every presence record (`repo`, the normalized path the
        writer keyed by, for a shared resource as well) and, for a repository,
        a lease that names the holder's project root. A candidate counts only
        when hashing it gives this very key, so a record that wandered into the
        wrong directory can never put a wrong name on it.
        """
        kind = key_kind(self.key)
        try:
            presence_paths = sorted(self.sessions_dir.glob("*.json"))
        except OSError:
            presence_paths = []

        for presence_path in presence_paths:
            presence = self.read_json(presence_path)
            candidate = (presence.get("repo") if isinstance(presence, dict) else None)
            if isinstance(candidate, str) and candidate and key_of_normalized_path(candidate, kind) == self.key:
                return candidate, "presence"

        if kind != KEY_KIND_REPOSITORY:
            # A shared lease's project root is where its holder works, not the shared resource itself.
            return None, None

        try:
            lease_paths = sorted(self.leases_dir.glob("*.json"))
        except OSError:
            lease_paths = []

        for lease_path in lease_paths:
            lease = self.read_json(lease_path)
            project_root = (lease.get("project_root") if isinstance(lease, dict) else None)
            if not isinstance(project_root, str) or not project_root:
                continue

            try:
                candidate = normalize_repo_path(project_root)
            except (OSError, RuntimeError, ValueError):
                continue

            if key_of_normalized_path(candidate, kind) == self.key:
                return candidate, "lease"

        return None, None

    def force_release(
        self,
        resource: str,
        seen_holder: str,
        seen_acquired_at: str,
        reason: str,
        requested_by: str,
    ) -> dict:
        """
        Remove one lease whoever holds it, if it is still the one the caller saw.

        For a person who has decided the lease is in the way, which is why the
        holder is not asked. What the person saw is the holder and the time the
        lease was taken: a renewal moves only the expiry, so a lease that is
        merely kept alive is still the one they chose, while one given back and
        taken again - by anybody - has a new acquisition time and is left alone.

        Serialised on the same eviction right an eviction uses, so that the
        re-check is still true when the file goes; a caller that loses that race
        is told so rather than waiting, since a person is watching.

        Returns the outcome (released, absent, changed, busy or failed), the
        lease as it was when removed or as it is now, and whether its holder was
        live at the moment of removal.
        """
        path = self.lease_path(resource)
        lock_path = Path(f"{path}{EVICTION_RIGHT_SUFFIX}")
        if not path.exists():
            return {"outcome": "absent", "lease": None}

        if not self.take_eviction_right(lock_path):
            return {"outcome": "busy", "lease": self.read_json(path, retries=REPLACE_RETRY_ATTEMPTS)}

        try:
            current = self.read_json(path, retries=REPLACE_RETRY_ATTEMPTS)
            if current is None:
                return {"outcome": ("failed" if path.exists() else "absent"), "lease": None}

            is_same_lease = (
                (current.get("holder") or "") == seen_holder and
                (current.get("acquired_at") or "") == seen_acquired_at
            )
            if not is_same_lease:
                return {"outcome": "changed", "lease": current}

            was_holder_live = not self.lease_is_expired(current)
            try:
                path.unlink()
            except FileNotFoundError:
                return {"outcome": "absent", "lease": None}
            except OSError as error:
                self.log_event("release-forced-failed", f"{resource} {error}")
                return {"outcome": "failed", "lease": current, "error": str(error)}

            detail = " ".join([
                resource,
                f"holder={current.get('holder')}",
                f"acquired_at={current.get('acquired_at')}",
                f"holder_live={was_holder_live}",
                f"by={one_line(requested_by) or '-'}",
                f"reason={one_line(reason) or '-'}",
            ])
            self.log_event(FORCED_RELEASE_EVENT, detail)
            return {"outcome": "released", "lease": current, "was_holder_live": was_holder_live}
        finally:
            try:
                os.unlink(lock_path)
            except OSError:
                pass

    # -- peers ------------------------------------------------------------

    def peers(self) -> list[dict]:
        """
        Live agent sessions working in this repository, other than the caller.

        Each comes with the name another session can message it by. A name more than
        one live session shares is flagged: a message then needs whatever the agent
        uses to tell them apart at that moment, which no script can supply.
        """
        sender = os.environ.get('PASEO_AGENT_ID')
        if sender:
            if not Path(__file__).with_name('paseo_message.py').is_file():
                return []

            # One Paseo agent can change native threads without changing its address.
            recipients: dict[str, dict] = {}
            for presence in self.other_live_sessions():
                recipient = presence.get('paseo_agent_id')
                if recipient and recipient != sender and recipient not in recipients:
                    recipients[recipient] = {
                        'session': presence['session'],
                        'paseo_agent_id': recipient,
                        'name': None,
                        'is_name_ambiguous': False,
                    }
            return list(recipients.values())

        records = read_session_records()
        name_counts: dict[str, int] = {}
        for record in records:
            name = record.get('name') or ''
            name_counts[name] = name_counts.get(name, 0) + 1

        repository_by_directory: dict[str, str | None] = {}
        peer_records: list[dict] = []
        for record in records:
            if record.get('sessionId') == self.session:
                continue
            directory = record.get('cwd')
            if not directory:
                continue
            if directory not in repository_by_directory:
                top_level = find_repo_root(directory)
                repository_by_directory[directory] = (normalize_repo_path(top_level) if top_level else None)
            if repository_by_directory[directory] != self.normalized_path:
                continue
            name = record.get('name') or ''
            peer_records.append({
                'session': record.get('sessionId'),
                'name': name,
                'is_name_ambiguous': name_counts.get(name, 0) > 1,
                'status': record.get('status'),
                'kind': record.get('kind'),
                'entrypoint': record.get('entrypoint'),
                'host_session': record.get('hostSessionId'),
            })
        return peer_records

    # -- engine windows ---------------------------------------------------

    def window_path(self, engine: str) -> Path:
        """The one window file an engine version can have open at a time."""
        return self.root / WINDOWS_DIRNAME / f'{engine}.json'

    def demand_path(self, engine: str, session: str | None = None) -> Path:
        """Where a session's request for an engine's tests lives; the caller's by default."""
        safe_session = (session or self.session).replace('/', '_').replace('\\', '_')
        return self.root / DEMANDS_DIRNAME / engine / f'{safe_session}.json'

    def window_result_path(self, engine: str, session: str | None = None) -> Path:
        """Where the driver leaves a requester the outcome of its tests; the caller's by default."""
        safe_session = (session or self.session).replace('/', '_').replace('\\', '_')
        return self.root / WINDOW_RESULTS_DIRNAME / engine / f'{safe_session}.json'

    def read_window(self, engine: str) -> dict | None:
        """The engine's open window, or None when there is none."""
        return self.read_json(self.window_path(engine), retries=REPLACE_RETRY_ATTEMPTS)

    @staticmethod
    def window_is_abandoned(window: dict) -> bool:
        """
        True for a window nobody is going to finish.

        A gathering window its driver never collected, or a running one past the build
        lease its driver took for the run, would otherwise block every later window
        for the same engine. Both limits are far beyond anything a live driver needs.
        """
        state = window.get('state')
        if state == 'gathering':
            departs_at = parse_iso(window.get('departs_at'))
            return (
                departs_at is None or
                utc_now() > departs_at + _seconds(WINDOW_ABANDONED_AFTER_SECONDS)
            )
        if state == 'running':
            run_expires_at = parse_iso(window.get('run_expires_at'))
            return (run_expires_at is None or utc_now() > run_expires_at)
        return True

    def write_json(self, path: Path, payload: dict) -> None:
        """Write a whole file, creating its directory. For records with a single writer."""
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise CoordinationUnavailable(f'cannot create {path.parent.name}: {error}')
        self.replace_json(path, payload)

    def remove_abandoned_window(self, path: Path, judged: dict | None) -> None:
        """
        Remove a window judged abandoned, unless it changed since it was judged.

        Two openers can both judge the same window abandoned. Serialised on the same
        eviction right a lease uses, so the second one finds the first one's new
        window instead of deleting it.
        """
        lock_path = Path(str(path) + EVICTION_RIGHT_SUFFIX)
        if not self.take_eviction_right(lock_path):
            return
        try:
            current = self.read_json(path, retries=REPLACE_RETRY_ATTEMPTS)
            is_unchanged = (
                (current or {}).get('driver') == (judged or {}).get('driver') and
                (current or {}).get('opened_at') == (judged or {}).get('opened_at')
            )
            if not is_unchanged:
                return
            try:
                path.unlink()
            except FileNotFoundError:
                pass
            self.log_event('window-abandoned', f'{path.stem} driver={(judged or {}).get("driver")}')
        finally:
            try:
                os.unlink(lock_path)
            except OSError:
                pass

    def open_window(self, engine: str, departs_in_seconds: float) -> tuple[bool, dict | None]:
        """
        Open a window for one engine version, or report the one already open.

        Invites every live session in this repository at this moment. A session that
        starts later can still register, and is collected like any other.
        """
        self.ensure_directories()
        self.record_presence()
        path = self.window_path(engine)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise CoordinationUnavailable(f'cannot create window directory: {error}')

        driver_record = session_record(self.session)
        opened_at = utc_now()
        window = {
            'schema': SCHEMA_VERSION,
            'engine': engine,
            'driver': self.session,
            'driver_name': driver_record.get('name'),
            'driver_host_session': driver_record.get('hostSessionId'),
            'driver_paseo_agent_id': os.environ.get('PASEO_AGENT_ID'),
            'opened_at': to_iso(opened_at),
            'departs_at': to_iso(opened_at + _seconds(departs_in_seconds)),
            'state': 'gathering',
            'invited': [
                {
                    'session': peer.get('session'),
                    'paseo_agent_id': peer.get('paseo_agent_id'),
                    'name': peer.get('name'),
                    'is_name_ambiguous': peer.get('is_name_ambiguous'),
                }
                for peer in self.peers()
            ],
        }

        for _ in range(2):
            try:
                with open(path, 'x', encoding='utf-8') as handle:
                    json.dump(window, handle, ensure_ascii=False, indent=2)
                self.log_event('window-open', f'{engine} invited={len(window["invited"])}')
                return True, window
            except FileExistsError:
                pass
            except OSError as error:
                raise CoordinationUnavailable(f'cannot open window {engine}: {error}')

            existing = self.read_window(engine)
            if existing is not None and not self.window_is_abandoned(existing):
                return False, existing
            self.remove_abandoned_window(path, existing)
        return False, self.read_window(engine)

    def register_demand(self, engine: str, tests: list[str], is_declined: bool, note: str) -> dict:
        """Record what this session wants run on the engine, or that it wants nothing this time."""
        presence = self.record_presence()
        demand = {
            'schema': SCHEMA_VERSION,
            'engine': engine,
            'session': self.session,
            'name': session_record(self.session).get('name'),
            'paseo_agent_id': os.environ.get('PASEO_AGENT_ID'),
            'tests': list(tests),
            'declined': is_declined,
            'note': note,
            # Tells this registration from a later one by the same session, which the
            # timestamp cannot when both fall in the same second.
            'request_id': uuid.uuid4().hex,
            'registered_at': to_iso(utc_now()),
            'last_edit': presence.get('last_edit'),
        }
        self.write_json(self.demand_path(engine), demand)
        self.log_event('want', f'{engine} declined={is_declined} tests={len(tests)}')
        return demand

    def clear_demand(self, engine: str) -> None:
        """Withdraw this session's request for the engine, wanted or declined."""
        try:
            self.demand_path(engine).unlink()
        except FileNotFoundError:
            pass
        except OSError as error:
            raise CoordinationUnavailable(f'cannot clear demand: {error}')
        self.log_event('want-clear', engine)

    def active_demands(self, engine: str) -> list[dict]:
        """Every demand for the engine still inside its lifetime, oldest first."""
        demands: list[dict] = []
        try:
            entries = sorted((self.root / DEMANDS_DIRNAME / engine).glob('*.json'))
        except OSError:
            return demands

        now = utc_now()
        for entry in entries:
            demand = self.read_json(entry)
            if not demand:
                continue
            registered_at = parse_iso(demand.get('registered_at'))
            if registered_at is None or (now - registered_at).total_seconds() > DEMAND_TTL_SECONDS:
                continue
            demands.append(demand)
        demands.sort(key=lambda demand: demand.get('registered_at') or '')
        return demands

    def window_readiness(self, window: dict) -> dict:
        """
        Whether the window may leave now, and who it is still waiting for.

        It leaves at its departure time, or as soon as every session it invited has
        either registered tests or declined. A session that never answers - its
        message was held for approval, or it is stuck in one long tool call - only
        costs the wait until the departure time; it is never waited for beyond it.
        A window with nobody invited is ready at once, so a session working alone
        is never made to wait for anyone.
        """
        demands = self.active_demands(window.get('engine') or '')
        answered = {demand.get('session') for demand in demands}
        waiting_for = [invitee for invitee in window.get('invited') or [] if invitee.get('session') not in answered]
        departs_at = parse_iso(window.get('departs_at'))
        is_past_departure = (departs_at is None or utc_now() >= departs_at)
        if is_past_departure:
            reason = 'departure time reached'
        elif not waiting_for:
            reason = 'every invited session has answered'
        else:
            reason = 'waiting for answers'
        return {
            'is_ready': is_past_departure or not waiting_for,
            'reason': reason,
            'waiting_for': waiting_for,
            'requesters': [demand for demand in demands if not demand.get('declined')],
            'declined': [demand.get('session') for demand in demands if demand.get('declined')],
        }

    def collect_window(self, engine: str) -> tuple[int, dict]:
        """
        Start the run: take the tree for the whole of it, and fix who is in it.

        The build lease is held from here until window-close, across the build and
        every requester's test run. Without that, the moment the build released it a
        session waiting to build the usual engine would take the tree back and the
        tests would run against binaries of the wrong engine. While it is held, the
        lease's parameter identity names the window, so build.py reads any other
        build as "different parameters" and waits.
        """
        window = self.read_window(engine)
        if window is None:
            return 4, {'error': f'no window is open for UE {engine}'}
        if window.get('driver') != self.session:
            driver = window.get('driver_name') or window.get('driver')
            return 4, {'error': f'only the window\'s driver ({driver}) collects it'}
        if window.get('state') == 'running':
            # Collecting again only reports what was already collected.
            return 0, window

        acquired, lease = self.acquire(
            'build',
            WINDOW_RUN_TTL_SECONDS,
            purpose=f'engine window {engine}: one UE {engine} build, then each requester\'s tests',
            params_hash=WINDOW_PARAMS_HASH_PREFIX + engine,
        )
        if not acquired:
            holder = (lease or {}).get('holder')
            holder_name = session_record(holder).get('name')
            return 3, {
                'error': f'the build lease is held by {holder}' + (f' ({holder_name})' if holder_name else '') +
                         f' until {(lease or {}).get("expires_at")}; collect again once it is free',
            }

        readiness = self.window_readiness(window)
        window.update({
            'state': 'running',
            'collected_at': to_iso(utc_now()),
            'run_expires_at': (lease or {}).get('expires_at'),
            'requesters': readiness['requesters'],
            'declined': readiness['declined'],
            'no_answer': [invitee.get('session') for invitee in readiness['waiting_for']],
        })
        self.replace_json(self.window_path(engine), window)
        self.log_event('window-collect', f'{engine} requesters={len(readiness["requesters"])}')
        return 0, window

    def close_window(self, engine: str, results: dict[str, tuple[int, str]], abort_reason: str) -> tuple[int, dict]:
        """
        End the window: leave each requester its result, free the tree, say whom to tell.

        A requester whose tests ran gets its demand removed, unless it registered again
        after the window collected it - that newer request is for the next window. A
        requester whose tests did not run keeps its demand, so the next window for the
        same engine picks it up without the session having to ask again.
        """
        window = self.read_window(engine)
        if window is None:
            return 4, {'error': f'no window is open for UE {engine}'}
        if window.get('driver') != self.session:
            driver = window.get('driver_name') or window.get('driver')
            return 4, {'error': f'only the window\'s driver ({driver}) closes it'}

        requesters = (
            window.get('requesters')
            if window.get('state') == 'running'
            else self.window_readiness(window)['requesters']
        )
        finished_at = to_iso(utc_now())
        notifications: list[dict] = []
        for requester in requesters or []:
            session = requester.get('session')
            if abort_reason:
                outcome = 'aborted'
            elif session in results:
                outcome = 'completed'
            else:
                outcome = 'not-run'
            exit_code, report_path = results.get(session, (None, None))
            result = {
                'schema': SCHEMA_VERSION,
                'engine': engine,
                'session': session,
                'tests': requester.get('tests') or [],
                'outcome': outcome,
                'exit_code': exit_code,
                'report_path': report_path,
                'reason': abort_reason,
                'driver': window.get('driver'),
                'driver_name': window.get('driver_name'),
                'driver_host_session': window.get('driver_host_session'),
                'window_opened_at': window.get('opened_at'),
                'finished_at': finished_at,
            }
            result_path = self.window_result_path(engine, session)
            self.write_json(result_path, result)

            if outcome == 'completed':
                current = self.read_json(self.demand_path(engine, session))
                if (current or {}).get('request_id') == requester.get('request_id'):
                    try:
                        self.demand_path(engine, session).unlink()
                    except OSError:
                        pass

            if session == self.session:
                continue
            record = session_record(session)
            notifications.append({
                'session': session,
                'name': record.get('name') or requester.get('name'),
                'paseo_agent_id': requester.get('paseo_agent_id'),
                'outcome': outcome,
                'result_path': result_path.as_posix(),
                'message': window_result_text(result, result_path),
            })

        # A decline answers this window only. Left standing, it would count as an
        # answer to the next window too, which could then leave before the session
        # had looked at whether it has something to test by then.
        declined_sessions = (
            window.get('declined')
            if window.get('state') == 'running'
            else self.window_readiness(window)['declined']
        )
        for session in declined_sessions or []:
            if (self.read_json(self.demand_path(engine, session)) or {}).get('declined'):
                try:
                    self.demand_path(engine, session).unlink()
                except OSError:
                    pass

        if window.get('state') == 'running':
            self.release('build')
        try:
            self.window_path(engine).unlink()
        except FileNotFoundError:
            pass
        except OSError as error:
            raise CoordinationUnavailable(f'cannot close window {engine}: {error}')
        self.log_event('window-close', f'{engine} aborted={bool(abort_reason)} requesters={len(requesters or [])}')
        return 0, {
            'engine': engine,
            'outcome': ('aborted' if abort_reason else 'closed'),
            'notify': notifications,
        }


def agent_process_pid() -> int | None:
    """The pid of the agent process, read from the variables the launcher names, or None."""
    for pid_text in named_environment_values(SESSION_PID_VARIABLES_VARIABLE):
        if pid_text.isdigit():
            return int(pid_text)
    return None


def retire_session(session: str, agent_pid: int | None) -> list[dict]:
    """
    Give back, under every key of the state root, what one ending session holds.

    A session's leases are spread over the keys of every repository and shared
    resource it touched, and nothing records which those were, so every key
    directory is looked at. That is a listing and a few small files per key,
    which keeps it within the short time a harness gives the end of a session.

    Returns one summary per key where something was released, kept or removed.
    """
    if not session.strip():
        raise ValueError("retiring needs the identity of the ending session")

    # The session variable is compared, not used: at the end of a session the
    # agent may already have moved it on to the next session in the same process.
    # The difference is written to the event log, where it shows which one it was.
    environment_sessions = named_environment_values(SESSION_ID_VARIABLES_VARIABLE)
    environment_session = (environment_sessions[0] if environment_sessions else "")
    note = (
        f"environment_session={environment_session}"
        if environment_session and environment_session != session.strip()
        else ""
    )

    state_root = coordination_root()
    try:
        key_directories = sorted(entry for entry in state_root.iterdir() if entry.is_dir())
    except FileNotFoundError:
        return []
    except OSError as error:
        raise CoordinationUnavailable(f"cannot list {state_root}: {error}")

    summaries: list[dict] = []
    for key_directory in key_directories:
        coordinator = Coordinator("", session=session, state_directory=key_directory)
        summary = coordinator.retire(agent_pid, note)
        if summary["released"] or summary["kept"] or summary["presence_removed"]:
            summaries.append(summary)
    return summaries


def describe_lease(lease_path: Path, lease: dict, records_by_session: dict[str, dict]) -> dict:
    """
    One lease as a person reads it: who holds it, what for, until when, and how it stands.

    The state separates the two ways a lease ends on its own: its expiry time has
    passed (`expired`), or the process it names has ended while the time has not
    (`holder-gone`). Everything else is `held`, including a lease with no pid,
    whose holder cannot be checked and is taken to be working until the expiry,
    as everywhere else in this file.
    """
    now = utc_now()
    expires_at = parse_iso(lease.get("expires_at"))
    is_past_expiry = (expires_at is None or now >= expires_at)
    lease_pid = lease.get("pid")
    has_pid = (isinstance(lease_pid, int) and not isinstance(lease_pid, bool) and lease_pid > 0)
    is_process_alive = (is_pid_alive(lease_pid) if has_pid else None)
    if is_past_expiry:
        state = LEASE_STATE_EXPIRED
    elif is_process_alive is False:
        state = LEASE_STATE_HOLDER_GONE
    else:
        state = LEASE_STATE_HELD

    holder = lease.get("holder")
    holder_record = (records_by_session.get(holder, {}) if isinstance(holder, str) else {})
    return {
        "resource": str(lease.get("resource") or lease_path.stem),
        "holder": holder,
        "holder_name": holder_record.get("name"),
        "is_holder_session_live": bool(holder_record),
        "purpose": lease.get("purpose") or "",
        "acquired_at": lease.get("acquired_at"),
        "expires_at": lease.get("expires_at"),
        "remaining_seconds": (None if expires_at is None else int((expires_at - now).total_seconds())),
        "is_expired": is_past_expiry,
        "pid": (lease_pid if has_pid else None),
        "is_pid_alive": is_process_alive,
        "state": state,
        "is_holder_live": (state == LEASE_STATE_HELD),
        "project_root": lease.get("project_root") or None,
        "params_hash": lease.get("params_hash") or "",
    }


def resolve_paths_from_session_directories(key_entries: list[dict], session_records: list[dict]) -> None:
    """
    Name the repositories no record under their key names, from where the live sessions work.

    A repository whose presence records were all removed (their sessions ended)
    and whose leases name no project root - a build still running after its
    session ended - would otherwise be shown by its hash alone. Asking git for
    the top level of each live session's directory and hashing it recovers the
    ones somebody is still working in. Only runs when such a key exists, since
    it starts one git process per directory.
    """
    unresolved_entries = {
        key_entry["key"]: key_entry
        for key_entry in key_entries
        if key_entry["path"] is None and key_entry["kind"] == KEY_KIND_REPOSITORY
    }
    if not unresolved_entries:
        return

    directories = sorted({record["cwd"] for record in session_records if isinstance(record.get("cwd"), str)})
    for directory in directories:
        top_level = find_repo_root(directory)
        if not top_level:
            continue

        candidate = normalize_repo_path(top_level)
        key_entry = unresolved_entries.pop(key_of_normalized_path(candidate, KEY_KIND_REPOSITORY), None)
        if key_entry is not None:
            key_entry["path"] = candidate
            key_entry["path_source"] = "session-cwd"

        if not unresolved_entries:
            return


def state_overview() -> dict:
    """
    Every repository and shared resource with a lease or a present session, and the live agent sessions.

    Reads only. A key directory with neither leases nor present sessions is left
    out (and counted), since a state root collects one per repository ever
    coordinated and nothing removes them.
    """
    state_root = coordination_root()
    try:
        key_directories = sorted(entry for entry in state_root.iterdir() if entry.is_dir())
    except FileNotFoundError:
        key_directories = []
    except OSError as error:
        raise CoordinationUnavailable(f"cannot list {state_root}: {error}")

    session_records = read_session_records()
    records_by_session = {str(record.get("sessionId")): record for record in session_records}
    key_entries: list[dict] = []
    idle_key_count = 0
    for key_directory in key_directories:
        coordinator = Coordinator("", session="overview", state_directory=key_directory)
        try:
            lease_paths = sorted(coordinator.leases_dir.glob("*.json"))
        except OSError:
            lease_paths = []

        leases: list[dict] = []
        for lease_path in lease_paths:
            lease = coordinator.read_json(lease_path)
            if isinstance(lease, dict):
                leases.append(describe_lease(lease_path, lease, records_by_session))

        present_sessions = [
            {
                "session": presence.get("session"),
                "name": records_by_session.get(str(presence.get("session")), {}).get("name"),
                "is_live": str(presence.get("session")) in records_by_session,
                "last_seen": presence.get("last_seen"),
                "age_seconds": presence.get("age_seconds"),
                "last_edit": presence.get("last_edit"),
            }
            for presence in coordinator.live_sessions()
        ]
        if not leases and not present_sessions:
            idle_key_count += 1
            continue

        key_path, path_source = coordinator.key_path()
        key_entries.append({
            "key": coordinator.key,
            "kind": key_kind(coordinator.key),
            "path": key_path,
            "path_source": path_source,
            "leases": leases,
            "present_sessions": present_sessions,
        })

    resolve_paths_from_session_directories(key_entries, session_records)
    key_entries.sort(
        key=lambda key_entry: (
            key_entry["kind"] != KEY_KIND_REPOSITORY,
            key_entry["path"] is None,
            key_entry["path"] or key_entry["key"],
        ),
    )
    return {
        "state_root": state_root.as_posix(),
        "generated_at": to_iso(utc_now()),
        "keys": key_entries,
        "idle_key_count": idle_key_count,
        "sessions": [
            {
                "session": record.get("sessionId"),
                "name": record.get("name"),
                "status": record.get("status"),
                "cwd": record.get("cwd"),
                "kind": record.get("kind"),
            }
            for record in session_records
        ],
    }


def _seconds(value):
    from datetime import timedelta
    return timedelta(seconds=float(value))


def fail_open(message, context=''):
    """
    Report that coordination could not be evaluated, then let the caller proceed.

    Printing is not optional. A coordinator that has quietly stopped working looks
    exactly like a repository where nothing ever collides, and this project has
    already shipped one guard that skipped itself in silence for months.
    """
    print(f'coord: coordination unavailable ({message}); proceeding without it', file=sys.stderr)
    if context:
        print(f'coord: {context}', file=sys.stderr)
    return 0


def build_coordinator(args):
    """
    Resolve what this invocation coordinates against: a repository, or a shared
    thing on this machine that no repository owns.

    --repo is resolved through git rather than trusted as given, so that passing a
    subdirectory works and passing something that is not a repository at all fails
    open instead of silently creating state for a path nothing else will key on.

    --shared exists because not every contended resource belongs to a repository.
    UnrealBuildTool takes a mutex named after its own assembly path, so every build
    against one engine installation contends with every other - across projects and
    across repositories. A repo-keyed lease cannot see that: the two sessions write
    into different state directories and each concludes it is alone, which is how a
    build sat waiting on that mutex for 53 minutes while the lease said nothing was
    running. The key is the shared thing itself (the engine root), so anyone naming
    the same one lands in the same place regardless of where they were started.
    """
    shared = getattr(args, 'shared', None)
    if shared:
        return Coordinator(shared, session=getattr(args, 'session_id', None),
                           shared_key=shared)

    repo_root = find_repo_root(args.repo) if args.repo else find_repo_root()
    if not repo_root:
        raise CoordinationUnavailable(
            f'not a git repository: {args.repo or os.getcwd()}'
        )
    return Coordinator(repo_root, session=getattr(args, 'session_id', None))


def command_acquire(args):
    coordinator = build_coordinator(args)
    coordinator.record_presence()
    acquired, lease = coordinator.acquire(
        args.resource,
        args.ttl,
        purpose=args.purpose or '',
        params_hash=args.params_hash or '',
        bind_pid=args.bind_pid,
        explicit_pid=args.pid,
        project_root=args.project_root or '',
    )
    if acquired:
        print(f'acquired {args.resource} until {lease.get("expires_at")}')
        return 0

    if not lease:
        # Contended, but the holder's record could not be read. Still a refusal:
        # something is at that path, and guessing "free" is the one answer that
        # can put two sessions on the same resource.
        print(f'{args.resource} is held by another session (holder record unreadable)',
              file=sys.stderr)
        coordinator.log_event('contended', f'{args.resource} holder=unreadable')
        return 3

    holder = lease.get('holder', 'unknown')
    expires_at = lease.get('expires_at', 'unknown')
    remaining = ''
    parsed = parse_iso(expires_at)
    if parsed:
        remaining = f' ({max(0, int((parsed - utc_now()).total_seconds()))}s remaining)'
    purpose = lease.get('purpose', '')
    # The name is what another session can message the holder by; the session id alone gives
    # a blocked session nobody to ask.
    holder_name = session_record(holder).get('name')
    if holder_name:
        holder = f'{holder} ({holder_name})'
    print(f'{args.resource} held by {holder} until {expires_at}{remaining}'
          + (f' - {purpose}' if purpose else ''), file=sys.stderr)
    coordinator.log_event('contended', f'{args.resource} holder={holder}')
    return 3


def command_renew(args):
    coordinator = build_coordinator(args)
    print('renewed' if coordinator.renew(args.resource, args.ttl) else 'not the holder')
    return 0


def command_release(args):
    coordinator = build_coordinator(args)
    print('released' if coordinator.release(args.resource) else 'not released (not the holder)')
    return 0


def command_inspect(args):
    coordinator = build_coordinator(args)
    lease = coordinator.read_lease(args.resource)
    if not lease:
        print(json.dumps({'resource': args.resource, 'held': False}, ensure_ascii=False))
        return 0
    lease['held'] = not coordinator.lease_is_expired(lease)
    lease['is_mine'] = lease.get('holder') == coordinator.session
    lease['holder_name'] = session_record(lease.get('holder')).get('name')
    print(json.dumps(lease, ensure_ascii=False, indent=2))
    return 0


def command_touch_edit(args):
    coordinator = build_coordinator(args)
    coordinator.record_presence(last_edit=True)
    return 0


def command_sessions(args):
    coordinator = build_coordinator(args)
    print(json.dumps(coordinator.live_sessions(), ensure_ascii=False, indent=2))
    return 0


def command_status(args):
    coordinator = build_coordinator(args)
    others = coordinator.other_live_sessions()
    leases = coordinator.all_leases()

    print(f'repo:      {coordinator.normalized_path}')
    print(f'state:     {coordinator.root}')
    print(f'session:   {coordinator.session}')
    print(f'others:    {len(others)} live session(s)')
    for record in others:
        print(f'  - {record.get("session")} (last seen {record.get("age_seconds")}s ago)')
    if not leases:
        print('leases:    none')
        return 0
    print('leases:')
    for lease in leases:
        state = 'expired' if lease.get('expired') else 'held'
        mine = (' (mine)' if lease.get('holder') == coordinator.session else '')
        holder_name = session_record(lease.get('holder')).get('name')
        if holder_name:
            mine = f' ({holder_name})' + mine
        print(f'  - {lease.get("resource")}: {state} by {lease.get("holder")}{mine}'
              f' until {lease.get("expires_at")}')
    return 0


def command_doctor(args):
    coordinator = build_coordinator(args)
    events = coordinator.read_events(limit=500)
    counts = {}
    for line in events:
        parts = line.split('\t')
        if len(parts) >= 3:
            counts[parts[2]] = counts.get(parts[2], 0) + 1

    print(f'repo:            {coordinator.normalized_path}')
    print(f'state directory: {coordinator.root}')
    print(f'exists:          {coordinator.root.exists()}')
    print(f'live sessions:   {len(coordinator.live_sessions())}')
    print(f'events recorded: {len(events)} (last 500)')
    if counts:
        for kind in sorted(counts):
            print(f'  {kind}: {counts[kind]}')
    unavailable = counts.get('unavailable', 0)
    if unavailable:
        print(f'WARNING: coordination failed open {unavailable} time(s). '
              'Something is wrong with the state directory or the environment.')
    if events:
        print('recent events:')
        for line in events[-10:]:
            print(f'  {line}')
    return 0


def print_json(payload: object) -> None:
    """Print one JSON document to stdout, the form every window command answers in."""
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def command_peers(args: argparse.Namespace) -> int:
    """Print the live sessions in this repository and the names they can be messaged by."""
    coordinator = build_coordinator(args)
    print_json(coordinator.peers())
    return 0


def command_state_root(args: argparse.Namespace) -> int:
    """Print the directory all state lives in, for a tool that has to recognise a record's path."""
    print(coordination_root().as_posix())
    return 0


def command_want(args: argparse.Namespace) -> int:
    """Register, decline or withdraw this session's request for an engine's tests."""
    coordinator = build_coordinator(args)
    if args.clear:
        coordinator.clear_demand(args.engine)
        print_json({'engine': args.engine, 'cleared': True})
        return 0

    demand = coordinator.register_demand(args.engine, args.test or [], args.decline, args.note or '')
    window = coordinator.read_window(args.engine)
    window_state = (window or {}).get('state')
    if window_state == 'gathering':
        next_step = 'the open window will run these tests; wait for its driver\'s message'
    elif window_state == 'running':
        next_step = 'the open window has already collected its requests; the next window picks this one up'
    else:
        next_step = 'no window is open; the next one opened for this engine picks this up'
    print_json({
        'demand': demand,
        'window_state': window_state,
        'window_driver': (window or {}).get('driver_name') or (window or {}).get('driver'),
        'next': ('nothing to wait for; declined' if args.decline else next_step),
    })
    return 0


def command_window_open(args: argparse.Namespace) -> int:
    """Open a window and print the message each invited session is to be sent."""
    coordinator = build_coordinator(args)
    is_opened, window = coordinator.open_window(args.engine, args.departs_in * 60)
    if not is_opened:
        if window is None:
            raise CoordinationUnavailable(f'a window for UE {args.engine} exists but cannot be read')
        driver = window.get('driver_name') or window.get('driver')
        print(
            f'a UE {args.engine} window is already {window.get("state")} under {driver} '
            f'(departs {window.get("departs_at")}); register this session\'s tests with `want` instead',
            file=sys.stderr,
        )
        print_json(window)
        return 3

    window_path = coordinator.window_path(args.engine)
    print_json({
        'engine': args.engine,
        'window': window_path.as_posix(),
        'departs_at': window.get('departs_at'),
        'bell': window_bell_text(window, window_path),
        'send_to': window.get('invited'),
    })
    return 0


def command_window_status(args: argparse.Namespace) -> int:
    """Print the engine's window, if any, with who has answered it, and the standing requests."""
    coordinator = build_coordinator(args)
    window = coordinator.read_window(args.engine)
    if window is None:
        print_json({'engine': args.engine, 'is_open': False, 'demands': coordinator.active_demands(args.engine)})
        return 0

    print_json({
        'engine': args.engine,
        'is_open': True,
        'is_abandoned': coordinator.window_is_abandoned(window),
        'window': window,
        'readiness': coordinator.window_readiness(window),
    })
    return 0


def command_window_wait(args: argparse.Namespace) -> int:
    """
    Block until the window may leave.

    Always ends: the window is ready at its departure time at the latest. --timeout
    only cuts the wait shorter.
    """
    coordinator = build_coordinator(args)
    deadline = (None if args.timeout is None else time.monotonic() + args.timeout)
    while True:
        window = coordinator.read_window(args.engine)
        if window is None:
            print(f'no window is open for UE {args.engine}', file=sys.stderr)
            return 4

        readiness = coordinator.window_readiness(window)
        if readiness['is_ready'] or window.get('state') == 'running':
            print_json(readiness)
            return 0

        remaining = (None if deadline is None else deadline - time.monotonic())
        if remaining is not None and remaining <= 0:
            print(f'the UE {args.engine} window is still gathering; stopped waiting', file=sys.stderr)
            print_json(readiness)
            return 4

        poll_seconds = (WINDOW_WAIT_POLL_SECONDS if remaining is None else min(WINDOW_WAIT_POLL_SECONDS, remaining))
        time.sleep(poll_seconds)


def command_window_collect(args: argparse.Namespace) -> int:
    """Start the run: take the build lease for it and print the requests it is to serve."""
    coordinator = build_coordinator(args)
    exit_code, payload = coordinator.collect_window(args.engine)
    if exit_code:
        print(payload.get('error'), file=sys.stderr)
        return exit_code

    print_json({
        'engine': args.engine,
        'run_expires_at': payload.get('run_expires_at'),
        'requesters': [
            {
                'session': requester.get('session'),
                'name': requester.get('name'),
                'is_self': requester.get('session') == coordinator.session,
                'tests': requester.get('tests') or [],
                'note': requester.get('note') or '',
            }
            for requester in payload.get('requesters') or []
        ],
        'declined': payload.get('declined') or [],
        'no_answer': payload.get('no_answer') or [],
    })
    return 0


def parse_window_results(entries: list[str]) -> dict[str, tuple[int, str]]:
    """
    Read --result entries of the form SESSION=EXIT_CODE=REPORT_DIR.

    The report directory is the last field so that a path containing '=' survives.
    """
    results: dict[str, tuple[int, str]] = {}
    for entry in entries:
        fields = entry.split('=', 2)
        if len(fields) != 3 or not fields[0]:
            raise ValueError(f'--result expects SESSION=EXIT_CODE=REPORT_DIR, got {entry!r}')
        try:
            exit_code = int(fields[1])
        except ValueError:
            raise ValueError(f'--result exit code is not a number: {entry!r}') from None
        results[fields[0]] = (exit_code, fields[2])
    return results


def command_window_close(args: argparse.Namespace) -> int:
    """End the window and print the message each requester is to be sent."""
    try:
        results = parse_window_results(args.result or [])
    except ValueError as error:
        print(f'coord: {error}', file=sys.stderr)
        return 1

    coordinator = build_coordinator(args)
    exit_code, payload = coordinator.close_window(args.engine, results, args.abort or '')
    if exit_code:
        print(payload.get('error'), file=sys.stderr)
        return exit_code

    print_json(payload)
    return 0


def command_retire(args: argparse.Namespace) -> int:
    """
    Give back every lease and the presence records of an ending session, and print what was done.

    Works across the whole state root, so it needs no repository. The session is
    the one --session-id names; without it, the one the environment names. A
    caller with neither is refused rather than given a clock-derived identity,
    which would match nothing and report success.
    """
    environment_identities = [
        *named_environment_values(SESSION_ID_VARIABLES_VARIABLE),
        *named_environment_values(SESSION_PID_VARIABLES_VARIABLE),
    ]
    session = ((args.session_id or "").strip() or (environment_identities[0] if environment_identities else ""))
    if not session:
        print("coord: retire needs --session-id or a session in the environment", file=sys.stderr)
        return 1

    agent_pid = (args.pid if args.pid else agent_process_pid())
    print_json({"session": session, "agent_pid": agent_pid, "keys": retire_session(session, agent_pid)})
    return 0


def command_overview(args: argparse.Namespace) -> int:
    """Print every lease and present session under the state root, for a person looking from outside."""
    del args
    print_json(state_overview())
    return 0


def evict_coordinator(args: argparse.Namespace) -> Coordinator | None:
    """
    The coordinator of the key `evict` acts on, or None when --key names no directory there is.

    --key is taken as a directory name under the state root, never as a path,
    so that it cannot reach outside it. Without --key, --repo and --shared are
    resolved exactly as `acquire` resolves them.

    The session column of the event log names the person's tool (--requested-by)
    when the caller gives no session of its own: a clock-derived identity would
    tell a later reader nothing.
    """
    session = (args.session_id or args.requested_by or None)
    if not args.key:
        return build_coordinator(argparse.Namespace(**{**vars(args), "session_id": session}))

    key_directory = coordination_root() / args.key
    if not key_directory.is_dir():
        return None

    return Coordinator("", session=session, state_directory=key_directory)


def command_evict(args: argparse.Namespace) -> int:
    """Remove one lease whoever holds it, if it is still the one the caller saw, and print the outcome."""
    usage_errors: list[str] = []
    if not args.resource:
        usage_errors.append("evict requires a resource name")

    if args.holder is None or args.acquired_at is None:
        usage_errors.append("evict requires --holder and --acquired-at, as the caller saw the lease")

    if sum(1 for scope in (args.key, args.repo, args.shared) if scope) != 1:
        usage_errors.append("evict takes exactly one of --key, --repo or --shared")

    if args.key and not is_key_name(args.key):
        usage_errors.append(f"--key must be a directory name under the state root, got {args.key!r}")

    if usage_errors:
        for usage_error in usage_errors:
            print(f"coord: {usage_error}", file=sys.stderr)
        return 1

    coordinator = evict_coordinator(args)
    if coordinator is None:
        print_json({"outcome": "absent", "key": args.key, "resource": args.resource, "lease": None})
        return EVICT_NOT_REMOVED_EXIT_CODE

    result = coordinator.force_release(
        args.resource,
        args.holder,
        args.acquired_at,
        args.reason or "",
        args.requested_by or "",
    )
    print_json({"key": coordinator.key, "resource": args.resource, **result})
    return (0 if result["outcome"] == "released" else EVICT_NOT_REMOVED_EXIT_CODE)


def command_window_result(args: argparse.Namespace) -> int:
    """Print the outcome the last window for the engine left this session."""
    coordinator = build_coordinator(args)
    result = coordinator.read_json(coordinator.window_result_path(args.engine), retries=REPLACE_RETRY_ATTEMPTS)
    if result is None:
        print(f'no window for UE {args.engine} has left this session a result', file=sys.stderr)
        return 4

    print_json(result)
    return 0


COMMANDS: Final = {
    'acquire': command_acquire,
    'renew': command_renew,
    'release': command_release,
    'inspect': command_inspect,
    'touch-edit': command_touch_edit,
    'sessions': command_sessions,
    'status': command_status,
    'doctor': command_doctor,
    'peers': command_peers,
    'state-root': command_state_root,
    'want': command_want,
    'window-open': command_window_open,
    'window-status': command_window_status,
    'window-wait': command_window_wait,
    'window-collect': command_window_collect,
    'window-close': command_window_close,
    'window-result': command_window_result,
    "retire": command_retire,
    "overview": command_overview,
    "evict": command_evict,
}

# Commands that act on one engine version's window or requests.
ENGINE_COMMANDS: Final = (
    'want',
    'window-open',
    'window-status',
    'window-wait',
    'window-collect',
    'window-close',
    'window-result',
)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Cross-session coordination for a repository.')
    parser.add_argument('command', choices=sorted(COMMANDS))
    parser.add_argument('resource', nargs='?', help='Resource name (build, index, ...).')
    parser.add_argument('--ttl', type=float, default=900, help='Lease lifetime in seconds.')
    parser.add_argument('--purpose', help='Human-readable reason, shown to a blocked caller.')
    parser.add_argument('--params-hash', help='Opaque parameter identity (build lease).')
    parser.add_argument(
        '--project-root',
        help='Directory the holder is working in, recorded on the lease so a '
             'blocked caller can look at what the holder is doing. Most useful '
             'with --shared, whose key says nothing about who is using it.',
    )
    parser.add_argument('--repo', help='Repository path (defaults to the CWD repository).')
    parser.add_argument(
        '--shared',
        help='Coordinate on a resource no repository owns, keyed by this path '
             '(e.g. an engine root, for a tool that takes one mutex per install). '
             'Every caller naming the same path shares the lease, whatever '
             'repository they were started from. Mutually exclusive with --repo.',
    )
    parser.add_argument(
        '--pid',
        type=int,
        help='Pid of the process that will hold the lease. Pass this from a '
             'long-running caller (it is not this script, which exits at once). '
             'For retire: the agent process, whose leases are given back.',
    )
    parser.add_argument(
        '--bind-pid',
        action='store_true',
        help='Tie the lease to this coord.py process. Rarely correct; prefer --pid.',
    )
    parser.add_argument(
        '--session-id',
        help='Identity of the session holding the lease. Pass this from a '
             'long-running caller: without it, a caller that has no session '
             'environment gets a clock-derived identity that differs between '
             'acquire and release, and can never release its own lease.',
    )
    parser.add_argument('--engine', help='Engine version a window or request is for (e.g. 5.7).')
    parser.add_argument(
        '--test',
        action='append',
        help='Automation test filter to run on the engine (want). Repeatable.',
    )
    parser.add_argument('--decline', action='store_true', help='Answer a window with "nothing to run" (want).')
    parser.add_argument('--clear', action='store_true', help='Withdraw this session\'s request (want).')
    parser.add_argument('--note', help='What the tests are for, shown to the window\'s driver (want).')
    parser.add_argument(
        '--departs-in',
        type=float,
        default=DEFAULT_WINDOW_DEPARTS_IN_MINUTES,
        help='Minutes the window gathers before it leaves at the latest (window-open).',
    )
    parser.add_argument('--timeout', type=float, help='Stop waiting after this many seconds (window-wait).')
    parser.add_argument(
        '--result',
        action='append',
        help='SESSION=EXIT_CODE=REPORT_DIR for a requester whose tests ran (window-close). Repeatable.',
    )
    parser.add_argument('--abort', help='Close the window without running it, for this reason (window-close).')
    parser.add_argument(
        "--key",
        help="Key directory under the state root, as overview printed it (evict). Instead of --repo or --shared.",
    )
    parser.add_argument("--holder", help="Holder of the lease as the caller saw it (evict).")
    parser.add_argument("--acquired-at", help="Acquisition time of the lease as the caller saw it (evict).")
    parser.add_argument("--reason", help="Why the lease is removed; written to the event log (evict).")
    parser.add_argument("--requested-by", help="Who removes the lease, such as the name of a tool (evict).")
    args = parser.parse_args(argv)

    if args.command in ENGINE_COMMANDS:
        engine = clean_engine_version(args.engine or '')
        if not engine:
            parser.error(f'{args.command} requires --engine VERSION')
        args.engine = engine

    if args.command == 'want':
        chosen_forms = [form for form in (args.test, args.decline, args.clear) if form]
        if len(chosen_forms) != 1:
            parser.error('want takes exactly one of --test PATTERN..., --decline or --clear')

    if args.command in ('acquire', 'renew', 'release', 'inspect') and not args.resource:
        parser.error(f'{args.command} requires a resource name')
    if args.shared and args.repo:
        parser.error('--shared and --repo name different things to coordinate on; pass one')

    try:
        return COMMANDS[args.command](args)
    except CoordinationUnavailable as error:
        # Every path out of the coordinator ends here, and every one of them lets
        # the caller through. See the module docstring for why.
        #
        # The event is only recorded when there is a repository to record it
        # against. Logging it anywhere else would create a state directory keyed by
        # a path that will never coordinate - one per invocation, never read again.
        # The message still reaches the caller through fail_open() either way.
        try:
            repo_root = find_repo_root(args.repo) if args.repo else find_repo_root()
            if repo_root:
                Coordinator(repo_root).log_event('unavailable', str(error))
        except Exception:
            pass
        return fail_open(str(error))
    except Exception as error:  # noqa: BLE001 - deliberately broad; see fail-open rule
        return fail_open(f'unexpected error: {error}')


if __name__ == '__main__':
    sys.exit(main())
