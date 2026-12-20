"""
Generic UE project build helper.

Reads .agents/unreal-toolbox/ue-project-cache.json from the current working directory (creates it
automatically via setup_cache.py if missing), derives the build target from the
project name (or uses explicit 'build_target' field), then invokes Build.bat via
PowerShell so that paths with spaces are handled correctly.

Before building, the engine version recorded in the previous build receipt
(Binaries/<Platform>/<Target>.target) is compared with the engine that is about to
be used. When they differ, the UHT generated code directories (Intermediate/Build/
.../Inc) are deleted, because UBT does not regenerate them automatically and stale
*.gen.cpp files from another engine version fail to compile against the new engine.

Build output is echoed to stdout as it arrives and simultaneously written to a
pair of fixed-name files under Saved/UnrealToolbox/. Callers that run this script
in the background read those instead of the console scrollback: the paths never
change, so reading them needs no shell expansion. A third file, build-progress.json,
holds only the last '[done/total] action' line and is rewritten every two seconds,
so a status display can poll it without reading the whole log.

While another build holds this engine installation, the 'running' result carries an
'engine_wait' object (when the wait began, a heartbeat rewritten on every poll, and
the holder's purpose, lease expiry, project root and - when it can be read - its own
build progress). It is dropped once the lease is taken, and 'build_started_at' and
'engine_wait_seconds' record when UnrealBuildTool actually started and how long the
wait took. 'started_at' and 'duration_seconds' keep their meaning: they cover this
script's whole run, wait included.

After a successful build, any commands declared under the 'post_build_hooks' key of
.agents/unreal-toolbox/ue-project-cache.json are run from the project root, in order. Each entry is
{'command': [argv...], 'blocking': bool, 'timeout_seconds': int (optional)}. argv
entries may reference '{engine_root}', '{project_root}', or '{python}' (this
interpreter's own path); they are substituted with this build's own values, since
one project cache is shared across engine versions. Any other '{...}' token is a
configuration error for that hook, never left as literal text. A blocking hook
that exits non-zero, times out, or cannot even be started (missing
executable/script) makes this build report as failed - distinguishable from a
compile failure via the 'failure_stage' field in the result JSON and a separate
line in the console output. A non-blocking hook's failure is recorded as a warning
and does not affect the build's outcome. Hooks never run when the compile itself
failed or when this script exited before reaching the build step.

A malformed entry (missing/empty/non-list 'command', non-string argv items, a
'timeout_seconds' that is not a positive number, a non-bool 'blocking') is never
dropped: it is reported as a failed hook marked 'invalid_config', which fails the
build like any blocking hook failure. Only an entry that explicitly says
"blocking": false is downgraded to a warning. A 'post_build_hooks' value that is
not a list, or a project cache that cannot be read, is the same kind of failure.

Options:
  --engine-version VERSION   Override engine version (e.g. 5.4, 5.5). Resolved via
                             Windows Registry first, then known install paths.
                             Bypasses the engine version stored in the cache.
  --configuration CONFIG     Debug / DebugGame / Development (default) / Test /
                             Shipping. Editor targets accept only the first three.
  --target-type TYPE         Editor / Game / Client / Server. The target name is
                             derived from the project name.
  --target NAME              Explicit target name. Exclusive with --target-type.
                             Neither: the cache's 'build_target', else
                             <Project>Editor. Checked against Source/**/*.Target.cs.
  --platform PLATFORM        Target platform (default Win64).
  --ubt-arg=ARG              Extra UnrealBuildTool argument, repeatable.
                             An editor running this project only blocks an editor
                             target; other targets build while it stays open.
  --no-strict-includes       Disable -StrictIncludes (enabled by default).
  --clean-generated          Force deletion of UHT generated code before building.
  --no-auto-clean            Skip the automatic engine-change detection / cleanup.
  --no-post-build-hooks      Skip the 'post_build_hooks' declared in the project
                             cache, even when the build succeeds.
  --notify                   Ask the displays that notify (the Paseo plugin) to
                             announce this build's end. Recorded as 'notify': true;
                             without the option it is false. Not part of the
                             parameter identity, so it never stops one build from
                             adopting another's result.
A build that rides along on a running build of the same parameters and was given
--notify asks that build to announce its end: it leaves {"pid": <driver's pid>} in
Saved/UnrealToolbox/notify-request.json, and the driver raises its record's 'notify'
to true at its next write (the end of the build at the latest). Only the driver
writes the record, so the rider never overwrites a newer state of it. 'notify' is
never lowered: a rider without --notify leaves it as it is.

A build can be stopped by writing {"pid": <this script's pid>} to
Saved/UnrealToolbox/stop-request.json. The request is honoured both while waiting for
the engine and while Build.bat runs: the Build.bat process tree is ended, the leases are
released, and the result is recorded with 'cancelled': true and failure_stage
'cancelled'. 'stop_request_path' in the running record says this script honours it.

Options:
  --post-build-hooks-only    Run the configured hooks and exit, without building.
                             The engine is resolved exactly as for a build (so
                             --engine-version applies); no lease is taken and
                             last-build.json is not written. Exits with the code
                             a build would have after a successful compile, and
                             non-zero when hooks are configured but none of them
                             is valid. No hooks at all (key absent or an empty
                             list) exits 0.
"""

import argparse
import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import Final

sys.path.insert(0, os.path.dirname(__file__))
import build_outputs  # noqa: E402
import build_storage  # noqa: E402
import pack_calls  # noqa: E402
from task_watch import TaskWatch  # noqa: E402
from setup_cache import CACHE_FILENAME, cache_path_of, ensure_cache, find_ubt  # noqa: E402

# Where the machine-readable result and the full log are written, relative to the
# project root. Fixed names on purpose: a caller reading them never has to build a
# path at runtime, which is what makes the read verifiable without shell expansion.
# Saved/ is gitignored in every UE project, so nothing here reaches a commit.
RESULT_DIR = 'Saved/UnrealToolbox'
RESULT_FILENAME = 'last-build.json'
LOG_FILENAME = 'last-build.log'

# A small file a status display can poll instead of the whole log: the last
# '[done/total] action' line UBT printed, rewritten at most every
# PROGRESS_INTERVAL_SECONDS. Removed when a build starts, so a reader never shows
# the previous run's percentage while this one waits for the engine lease.
PROGRESS_FILENAME = 'build-progress.json'
PROGRESS_INTERVAL_SECONDS = 2.0
PROGRESS_LINE_PATTERN = re.compile(r'^\[(\d+)/(\d+)\]\s+(.+)$')

# A request to stop this build, left by a status bar button. It names the pid of the
# build it is meant for, so a request that outlived its build can never stop the next
# one. This script ends Build.bat itself and records the build as cancelled, which is
# what lets the leases go back at once instead of waiting out their TTL - a lease
# holder that is killed from outside is not reliably seen as dead on Windows.
STOP_REQUEST_FILENAME: Final = 'stop-request.json'
STOP_POLL_SECONDS: Final = 1.0

# A request from a build riding along on this one to announce this build's end. Like the
# stop request it names the pid of the build it is meant for, so a request that outlived
# its build is never read by the next one. The rider leaves it instead of editing the
# record because the record is rewritten whole by the driver, which would undo the edit.
NOTIFY_REQUEST_FILENAME: Final = "notify-request.json"

# How much of the build output the result file carries. The log file holds
# everything; these caps only bound what an automated reader gets handed.
MAX_RECORDED_ERRORS = 200
LOG_TAIL_LINES = 200

# Compiler / linker diagnostics. UBT prints MSVC diagnostics as
# 'foo.cpp(12): error C2065: ...' and link failures as 'error LNK2019: ...'.
ERROR_LINE_PATTERN = re.compile(r'(\berror\s+[A-Z]+\d+\b|\berror\s*:|\bfatal error\b)', re.IGNORECASE)
WARNING_LINE_PATTERN = re.compile(r'(\bwarning\s+[A-Z]+\d+\b|\bwarning\s*:)', re.IGNORECASE)

# {engine_root} etc. in a post-build hook's argv. Anything brace-delimited that
# looks like a name - no whitespace, quotes, colons or commas inside - counts as a
# placeholder, so a typo such as '{engine-root}' or '{Engine.Root}' is caught as
# unknown instead of reaching the hook as literal text. Those excluded characters
# keep a JSON literal ('{"a": 1}') and find's bare '{}' out of it.
HOOK_PLACEHOLDER_PATTERN = re.compile(r'\{([^{}\s"\':,]+)\}')

# Cross-session coordination. Optional by design: when it is missing the build runs
# exactly as it always did, which is also what happens for the single-session case
# this script spends most of its life in.
# The coordinator belongs to another pack, so it is named, not located: the launcher
# knows where packs are installed (see pack_calls.py).
COORDINATOR_ADDRESS: Final = ('session-coordination', 'scripts/coord.py')

# One build of one working tree. Renewed while the build runs, so the TTL only has
# to outlive a renewal interval, not the whole build.
BUILD_LEASE_TTL_SECONDS = 20 * 60
BUILD_LEASE_RENEW_INTERVAL_SECONDS = 60
# How long to wait between attempts at the engine's shared lease.
ENGINE_LEASE_POLL_SECONDS = 20

# How long a rider waits for the running build to finish before giving up. The wait
# happens in this process, so it is not bounded by any tool timeout - the caller is
# expected to have started this script in the background.
RIDER_WAIT_TIMEOUT_SECONDS = 30 * 60
RIDER_POLL_INTERVAL_SECONDS = 5

# Relative glob patterns (from a project or plugin root) that point at the
# directories UHT writes *.generated.h / *.gen.cpp into. Only directories named
# 'Inc' are ever deleted; the rest of Intermediate/ is left untouched.
GENERATED_INC_PATTERNS = (
    'Intermediate/Build/*/*/Inc',
    'Intermediate/Build/*/*/*/Inc',
)

# Directory names that never contain a .uplugin file. Pruned while scanning for
# plugin roots so the scan stays cheap on large projects.
PLUGIN_SCAN_PRUNE_DIRS = {
    'Intermediate', 'Binaries', 'Saved', 'Content', 'Source',
    'Config', 'Resources', 'Shaders', 'ThirdParty', 'DerivedDataCache', '.git',
}

# Build configurations UnrealBuildTool accepts, in UBT's own spelling.
CONFIGURATIONS: Final = ('Debug', 'DebugGame', 'Development', 'Test', 'Shipping')
DEFAULT_CONFIGURATION: Final = 'Development'

# An editor target only exists in these configurations. UBT rejects Test and
# Shipping for it, but only after spending time on setup, so this script refuses first.
EDITOR_CONFIGURATIONS: Final = ('Debug', 'DebugGame', 'Development')

# Target types and the suffix UE's project templates give each one's Target.cs
# ('MyGame.Target.cs', 'MyGameEditor.Target.cs', ...). Used to derive a target name
# from the project name when the caller asks for a type rather than a name.
TARGET_TYPE_SUFFIXES: Final = {'Editor': 'Editor', 'Game': '', 'Client': 'Client', 'Server': 'Server'}

DEFAULT_PLATFORM: Final = 'Win64'

# Target and platform names are spliced into a PowerShell command line unquoted, so
# they are held to the characters UBT's own names use.
IDENTIFIER_PATTERN: Final = re.compile(r'^[A-Za-z0-9_]+$')


def resolve_engine_root(ubt_path):
    if ubt_path and '/Engine/' in ubt_path:
        return ubt_path.split('/Engine/')[0] + '/Engine'
    return None


def discover_engine_root_from_uproject(uproject_path):
    search = Path(uproject_path).parent
    for _ in range(5):
        candidate = search / 'Engine' / 'Build' / 'BatchFiles' / 'Build.bat'
        if candidate.exists():
            return str(search / 'Engine').replace('\\', '/')
        search = search.parent
    return None


def read_json_file(path):
    """Return the parsed JSON at 'path', or None when missing / unreadable."""
    try:
        with open(path, 'r', encoding='utf-8-sig') as f:
            return json.load(f)
    except Exception:
        return None


def get_engine_version(engine_root):
    """Return the Engine/Build/Build.version dict of the engine about to be used."""
    if not engine_root:
        return None
    return read_json_file(os.path.join(engine_root, 'Build', 'Build.version'))


def get_target_receipt_path(project_root, build_target, platform, configuration):
    """Mirror UBT's TargetReceipt naming: the Development suffix is omitted."""
    name = build_target
    if configuration != 'Development':
        name = f'{build_target}-{platform}-{configuration}'
    return os.path.join(project_root, 'Binaries', platform, name + '.target')


def get_previous_engine_version(project_root, build_target, platform, configuration):
    """Return the Version dict of the last build, or None when there is no receipt."""
    receipt = read_json_file(
        get_target_receipt_path(project_root, build_target, platform, configuration)
    )
    if not receipt:
        return None
    version = receipt.get('Version')
    return version if isinstance(version, dict) else None


def describe_engine_version(version):
    if not version:
        return 'unknown'
    branch = version.get('BranchName', '')
    label = f"{version.get('MajorVersion', '?')}.{version.get('MinorVersion', '?')}"
    return f'{label} ({branch})' if branch else label


def get_engine_identity(version):
    """Identity used to decide whether the engine changed. None when undeterminable."""
    if not version:
        return None
    major = version.get('MajorVersion')
    minor = version.get('MinorVersion')
    if major is None or minor is None:
        return None
    return (major, minor, version.get('BranchName', ''))


def collect_generated_code_roots(project_root):
    """Return the project root plus every plugin root under Plugins/."""
    roots = [project_root]
    plugins_dir = os.path.join(project_root, 'Plugins')
    if not os.path.isdir(plugins_dir):
        return roots
    for dir_path, dir_names, file_names in os.walk(plugins_dir):
        dir_names[:] = [d for d in dir_names if d not in PLUGIN_SCAN_PRUNE_DIRS]
        if any(name.endswith('.uplugin') for name in file_names):
            roots.append(dir_path)
    return roots


def find_generated_code_dirs(project_root):
    """Return every UHT generated-code 'Inc' directory of the project and its plugins."""
    found = []
    for root in collect_generated_code_roots(project_root):
        for pattern in GENERATED_INC_PATTERNS:
            for path in Path(root).glob(pattern):
                if path.is_dir():
                    normalized = str(path).replace('\\', '/')
                    if normalized not in found:
                        found.append(normalized)
    return found


def clean_generated_code(project_root):
    """Delete the UHT generated-code directories. Returns True when nothing failed."""
    targets = find_generated_code_dirs(project_root)
    if not targets:
        print('No UHT generated code directories found; nothing to clean.')
        return True
    succeeded = True
    for path in targets:
        try:
            shutil.rmtree(path)
            print(f'Deleted UHT generated code: {path}')
        except Exception as error:
            succeeded = False
            print(f'WARNING: Failed to delete {path}: {error}', file=sys.stderr)
    return succeeded


def should_clean_for_engine_change(project_root, build_target, engine_root, platform, configuration):
    """True when the previous build used a different engine than the one about to run."""
    previous = get_previous_engine_version(project_root, build_target, platform, configuration)
    current = get_engine_version(engine_root)
    previous_identity = get_engine_identity(previous)
    current_identity = get_engine_identity(current)

    if previous_identity is None:
        # No receipt (first build) or an unreadable one: never force a full rebuild.
        print('Previous build engine: unknown (no target receipt) - skipping generated code check.')
        return False

    if current_identity is None:
        print('WARNING: Could not read Engine/Build/Build.version; '
              'skipping generated code check.', file=sys.stderr)
        return False

    if previous_identity == current_identity:
        print(f'Engine unchanged since last build: {describe_engine_version(current)}')
        return False

    print(f'Engine changed since last build: {describe_engine_version(previous)} '
          f'-> {describe_engine_version(current)}')
    return True


def timestamp_now():
    return datetime.now().astimezone().isoformat(timespec='seconds')


# --- build target selection -----------------------------------------------------
#
# The editor target in Development is what an edit-compile loop wants and stays the
# default. Everything else - a packaged-game check in Shipping, a dedicated server -
# is asked for by name or by type, and checked here before any lease is taken, so a
# combination UBT would reject never becomes the build other sessions wait on.


def parse_configuration(text: str) -> str:
    """argparse type for --configuration: any capitalisation of a UBT configuration."""
    for configuration in CONFIGURATIONS:
        if configuration.lower() == text.lower():
            return configuration
    raise argparse.ArgumentTypeError(f'unknown configuration {text!r}; choose from {", ".join(CONFIGURATIONS)}')


def parse_target_type(text: str) -> str:
    """argparse type for --target-type: any capitalisation of a key of TARGET_TYPE_SUFFIXES."""
    for target_type in TARGET_TYPE_SUFFIXES:
        if target_type.lower() == text.lower():
            return target_type
    raise argparse.ArgumentTypeError(
        f'unknown target type {text!r}; choose from {", ".join(TARGET_TYPE_SUFFIXES)}'
    )


def parse_identifier(text: str) -> str:
    """argparse type for --target / --platform: a name safe to splice into the command line."""
    if not IDENTIFIER_PATTERN.match(text):
        raise argparse.ArgumentTypeError(f'{text!r} may only contain letters, digits and underscores')
    return text


def quote_powershell_argument(argument: str) -> str:
    """Single-quote an argument for PowerShell; a quote inside is doubled."""
    return "'" + argument.replace("'", "''") + "'"


def list_project_targets(project_root: str) -> list[str]:
    """
    Names of the targets the project declares, from its Source/**/*.Target.cs files.

    Empty for a project without a Source directory, in which case the caller cannot
    check a target name and leaves that to UBT.
    """
    source_dir = Path(project_root) / 'Source'
    if not source_dir.is_dir():
        return []
    suffix = '.Target.cs'
    return sorted({path.name[:-len(suffix)] for path in source_dir.rglob('*' + suffix)})


def resolve_build_target(
    cached_target: str,
    uproject_path: str,
    explicit_target: str | None,
    target_type: str | None,
) -> str:
    """
    The target to hand to Build.bat.

    An explicit name wins. A type is turned into a name the way UE's templates name
    Target.cs files. With neither, the cache's 'build_target' (or '<Project>Editor')
    is used, which is what this script always built before the option existed.
    """
    if explicit_target:
        return explicit_target
    project_name = Path(uproject_path).stem
    if target_type:
        return project_name + TARGET_TYPE_SUFFIXES[target_type]
    return cached_target or project_name + 'Editor'


def is_editor_target(build_target: str, target_type: str | None) -> bool:
    """Whether the target is an editor target, from its type when known, else its name."""
    if target_type:
        return target_type == 'Editor'
    return build_target.endswith('Editor')


def validate_build_selection(
    project_root: str,
    build_target: str,
    is_editor: bool,
    configuration: str,
) -> str | None:
    """Return why this target/configuration cannot be built, or None when it can."""
    if is_editor and configuration not in EDITOR_CONFIGURATIONS:
        return (
            f'{build_target} is an editor target, which UBT cannot build in {configuration} '
            f'(editor targets support {", ".join(EDITOR_CONFIGURATIONS)}). '
            f'For a {configuration} build, pass --target-type Game (or --target <name>).'
        )

    declared_targets = list_project_targets(project_root)
    if declared_targets and build_target not in declared_targets:
        return (
            f'target {build_target!r} is not declared by this project '
            f'(Source/**/*.Target.cs declares: {", ".join(declared_targets)}).'
        )
    return None


# --- running-editor gate ------------------------------------------------------
#
# A running editor holds the DLLs this build is about to replace, so the link
# step fails. The builder agent already checks for one before it gets here, but
# that check lives in the agent's instructions and nothing else goes through
# them: an editor task or another agent calls this script directly and walks
# straight past it. Every build collision measured so far came from that path,
# so the check belongs here, where both routes meet.
#
# This decides only "is an editor for this project running", never "whose is
# it". Ownership needs the UAIP bridge, which is not reachable from a plain
# script, and it is not needed: the agent has already stopped an editor it owns
# (or refused) by the time it calls this, so anything still running here is
# something this build must not touch.


def editor_command_lines():
    """
    Command lines of every running UnrealEditor, or None if we cannot tell.

    None is not "no editor" - it means the question went unanswered, and the
    caller lets the build through rather than blocking on a broken detector.
    """
    if os.name != 'nt':
        return None

    # Two steps, because this runs before every build and the answer is almost
    # always "none". tasklist costs a few tens of milliseconds; the command-line
    # query behind it costs the better part of a second, and only earns that
    # when there is actually an editor to identify.
    try:
        listed = subprocess.run(
            ['tasklist', '/FI', 'IMAGENAME eq UnrealEditor.exe', '/NH'],
            capture_output=True, text=True, timeout=30,
        )
    except Exception:
        return None
    if listed.returncode != 0:
        return None
    if 'UnrealEditor.exe' not in listed.stdout:
        # tasklist says nothing matched. Its "no tasks" line carries no process
        # name, so this is a real answer rather than an unread one.
        return []

    try:
        completed = subprocess.run(
            ['powershell', '-NoProfile', '-Command',
             "Get-CimInstance Win32_Process -Filter \"Name='UnrealEditor.exe'\""
             " | Select-Object -ExpandProperty CommandLine"],
            capture_output=True, text=True, timeout=60,
        )
    except Exception:
        return None
    if completed.returncode != 0:
        return None
    return [line.strip() for line in completed.stdout.splitlines() if line.strip()]


def running_editor_for_project(uproject_path):
    """The command line of an editor holding this project open, if there is one."""
    lines = editor_command_lines()
    if not lines:
        # No editors at all, or the question went unanswered. Both let the build
        # proceed; an unanswered one is reported by the caller.
        return None if lines is None else False

    def normalise(text):
        return text.replace('\\', '/').lower()

    full = normalise(str(uproject_path))
    name = os.path.basename(full)
    for line in lines:
        flat = normalise(line)
        if full in flat or name in flat:
            return line
    return False


def check_no_editor_is_running(uproject_path):
    """Refuse to build while an editor holds this project open."""
    found = running_editor_for_project(uproject_path)
    if found is None:
        # Same rule as the coordinator: carry on, but do not do it quietly.
        print('NOTE: could not determine whether an editor is running; '
              'building anyway. A running editor will fail the link step.',
              file=sys.stderr)
        return
    if found is False:
        return
    print(
        'An editor has this project open, so the build would fail at the link '
        'step. Close it, or let the session that started it stop it, then run '
        'this again.\n'
        f'  {found}',
        file=sys.stderr,
    )
    sys.exit(1)


# --- cross-session coordination -----------------------------------------------
#
# Two sessions building the same working tree at the same time fight over the same
# object and DLL files, and both usually fail. The coordination here turns that into
# one build that both of them read: whoever gets the lease drives, and the other
# waits for the result instead of starting a second build.
#
# Everything below fails open. A missing or broken coordinator leaves the build
# working exactly as it did before, because a build that refuses to start is worse
# than two builds that collide - the collision is today's behaviour anyway.


def coordination_available():
    return pack_calls.is_script_installed(*COORDINATOR_ADDRESS)


# One identity for this process, reused by every coord.py call it makes. Why it is
# fixed here and not left to coord.py is told in pack_calls.session_identity().
SESSION_IDENTITY = pack_calls.session_identity()


def run_coord(*args):
    """Call coord.py. Returns (returncode, stdout, stderr), or (None, '', '') if unusable."""
    if not coordination_available():
        return None, '', ''
    coord_command = pack_calls.script_command(*COORDINATOR_ADDRESS)
    if coord_command is None:
        return None, '', ''
    try:
        completed = subprocess.run(
            [*coord_command, '--session-id', SESSION_IDENTITY, *args],
            capture_output=True, text=True, timeout=30,
        )
        return completed.returncode, completed.stdout, completed.stderr
    except Exception as error:
        print(f'NOTE: coordination call failed ({error}); building without it.', file=sys.stderr)
        return None, '', ''


def lease_held_beforehand(*resource_args: str) -> str | None:
    """
    The expiry of a lease this session already holds on the resource, or None.

    A session that has to keep a tree to itself across several builds - building
    on one engine and then switching back to the other is the usual case - takes
    the lease itself before the first one. coord.py's acquire is re-entrant for
    the same session, so this script's acquire then succeeds on that lease rather
    than creating its own, and a plain release at the end would end the session's
    window with the first build: another session took the tree within the same
    second when that happened. Knowing the lease was there before lets the build
    hand it back instead.
    """
    code, out, _ = run_coord('inspect', *resource_args)
    if code != 0:
        return None
    try:
        lease = json.loads(out)
    except ValueError:
        return None
    if lease.get('held') and lease.get('is_mine'):
        return lease.get('expires_at') or ''
    return None


def hand_back_lease(expires_at: str, *resource_args: str) -> None:
    """
    Leave a lease the session held before this build as the session left it.

    The acquire and the renewals of this build moved its expiry to their own short
    TTL, so the original expiry is put back. A lease whose original expiry passed
    while the build ran is released, which is what would have happened to it had
    the build not touched it.
    """
    expiry = parse_moment(expires_at)
    remaining = (0 if expiry is None else int((expiry - datetime.now().astimezone()).total_seconds()))
    if remaining > 0:
        run_coord('renew', *resource_args, '--ttl', str(remaining))
    else:
        run_coord('release', *resource_args)


def build_params_hash(build_target, platform, configuration, engine_root, extra_flags):
    """
    Identity of "the build somebody else is running".

    A rider may only adopt a driver's result when the driver is building the same
    thing. Without this, a 5.7 build would be read as a 5.8 build's result by a
    session that asked for 5.8, and the failure would surface much later as a
    mysterious link error.
    """
    material = '|'.join([
        build_target, platform, configuration,
        (engine_root or '').replace('\\', '/').lower(),
        ' '.join(sorted(extra_flags)),
    ])
    import hashlib
    return hashlib.sha1(material.encode('utf-8')).hexdigest()[:16]


def read_result_file(result_path):
    try:
        with open(result_path, 'r', encoding='utf-8') as handle:
            return json.load(handle)
    except Exception:
        return None


def parse_moment(text):
    """Parse an ISO timestamp into an aware datetime, or None."""
    try:
        parsed = datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        return parsed.astimezone()
    return parsed


def started_after(build_started_at, moment_text):
    """
    True when the build started after the given moment.

    Compared as instants, not as strings. The two timestamps come from different
    places and carry different UTC offsets - build.py stamps local time, the
    coordinator stamps UTC - and comparing those lexicographically gives the wrong
    answer whenever the offsets differ, which is most of the time here.

    Strictly after, because both stamps are truncated to the second. Two events
    inside one second are indistinguishable here, so an edit and a build start
    that share a second must be read as "the build might not have my edit" - a
    tie is exactly the doubt that §4's rule is about, and it costs one extra
    build rather than a success reported for a build that never saw the change.
    """
    build_moment = parse_moment(build_started_at)
    reference = parse_moment(moment_text)
    if build_moment is None or reference is None:
        return False
    return build_moment > reference


def session_last_edit():
    """
    When this session last changed a file, as recorded by the coordination hooks.

    Returns None when it cannot be determined, and the caller treats that as "my
    edits are not in the running build" - the safe side. Adopting somebody else's
    build result for code it never compiled is the one failure worth spending an
    extra build to avoid.
    """
    code, out, _ = run_coord('sessions')
    if code is None:
        return None
    try:
        records = json.loads(out or '[]')
    except Exception:
        return None
    mine = pack_calls.named_session_value()
    for record in records:
        if record.get('session') == mine:
            return record.get('last_edit')
    return None


def start_lease_renewal(stop_event):
    """Keep the build lease alive while the build runs, in a daemon thread."""
    import threading

    def renew_loop():
        while not stop_event.wait(BUILD_LEASE_RENEW_INTERVAL_SECONDS):
            run_coord('renew', 'build', '--ttl', str(BUILD_LEASE_TTL_SECONDS))

    thread = threading.Thread(target=renew_loop, daemon=True)
    thread.start()
    return thread


def request_notify(notify_request_path: str, lease: dict, last_edit: str) -> None:
    """
    Ask the running build this one rides along on to announce its end.

    Only a build whose result this rider can adopt is asked: one that took the tree
    after this session's last edit. A build that started before the edit is not
    adopted - the rider builds again for itself and announces its own end - so asking
    it would announce a build the caller never waited for. A lease that names no pid
    cannot be asked, and the adopted result is then not announced.
    """
    driver_pid = lease.get("pid")
    is_askable = (
        isinstance(driver_pid, int) and
        not isinstance(driver_pid, bool) and
        started_after(lease.get("acquired_at"), last_edit)
    )
    if not is_askable:
        return

    if write_result_file(notify_request_path, {"pid": driver_pid, "requested_at": timestamp_now()}):
        print("Asked the running build to announce its end (--notify).")
        sys.stdout.flush()


def wait_for_running_build(
    result_path: str,
    params_hash: str,
    started_before: str,
    notify_request_path: str | None = None,
) -> dict | None:
    """
    Wait for the driver's build and return its result payload, or None.

    Returns None when the wait timed out, when the driver's build turns out not to
    match this caller's parameters, or when it finished a build that started before
    this session's last edit - in each case the caller has to build for itself
    rather than adopt a result that does not describe its own code. A build that was
    stopped is not adopted either: it says nothing about this session's code, and
    whoever stopped it did not stop this session's build. An edit during compilation
    also disqualifies the result because the linked binaries may mix revisions.

    With a notify_request_path, a caller that rides along asks the driver to announce
    its end, as it would have announced its own (see request_notify).
    """
    deadline = time.monotonic() + RIDER_WAIT_TIMEOUT_SECONDS
    reported = False
    is_mismatch_reported = False

    while time.monotonic() < deadline:
        code, out, _ = run_coord('inspect', 'build')
        try:
            lease = json.loads(out or '{}')
        except Exception:
            lease = {}

        if not lease.get('held'):
            result = read_result_file(result_path)
            if (result and result.get('state') == 'completed'
                    and not result.get('cancelled')
                    and not result.get('sources_changed_during_build')
                    and result.get('params_hash') == params_hash
                    and started_after(result.get('started_at'), started_before)):
                return result
            # The build finished but its result is not usable for this caller.
            return None

        if lease.get('params_hash') and lease.get('params_hash') != params_hash:
            # Its result is no use to this caller, but its tree still is busy: it may
            # be another engine's build, or an engine window holding the tree across
            # a build and the test runs after it. Building now would compile over it,
            # so wait for the tree to be free and build afterwards.
            if not is_mismatch_reported:
                holder = lease.get('holder')
                if lease.get('holder_name'):
                    holder = f'{holder} ({lease.get("holder_name")})'
                print(
                    f'The running build has different parameters; not joining it. '
                    f'Waiting for the tree to be free before building (holder: {holder}, '
                    f'purpose: {lease.get("purpose") or "unknown"}).'
                )
                sys.stdout.flush()
                is_mismatch_reported = True
            time.sleep(RIDER_POLL_INTERVAL_SECONDS)
            continue

        if not reported:
            print(f'Another session is building this tree (holder: {lease.get("holder")}). '
                  f'Waiting for it to finish rather than starting a second build.')
            print('Riding along: its result will be reported as this build\'s result.')
            sys.stdout.flush()
            reported = True
            if notify_request_path is not None:
                request_notify(notify_request_path, lease, started_before)

        time.sleep(RIDER_POLL_INTERVAL_SECONDS)

    return None


def result_paths(project_root):
    """Return (result_dir, result_json_path, log_path) for this project."""
    directory = os.path.join(project_root, *RESULT_DIR.split('/'))
    return (
        directory,
        os.path.join(directory, RESULT_FILENAME),
        os.path.join(directory, LOG_FILENAME),
    )


def write_result_file(result_path, payload):
    """Write the result JSON. Never raises: a failure here must not fail the build."""
    try:
        os.makedirs(os.path.dirname(result_path), exist_ok=True)
        temp_path = result_path + '.tmp'
        with open(temp_path, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        os.replace(temp_path, result_path)
        return True
    except Exception as error:
        print(f'WARNING: Failed to write build result file: {error}', file=sys.stderr)
        return False


def overall_exit_code(payload):
    """
    The process exit code a caller should see for a completed build payload.

    'exit_code' in the payload is the compile step's own return code and stays
    that way for backward compatibility (see the payload comment in main()), so
    a blocking post-build hook that fails after a successful compile would
    otherwise leave the process exit code at 0 while 'succeeded' says False.
    This is also what a rider adopting another session's result exits with, so
    both routes agree on the same number for the same payload.
    """
    exit_code = payload.get('exit_code') or 0
    if exit_code != 0:
        return exit_code
    if payload.get('sources_changed_during_build'):
        return 1
    for hook in payload.get('post_build_hooks') or []:
        if hook.get('outcome') == 'failed':
            return hook.get('exit_code') or 1
    return 0


# --- post-build hooks ----------------------------------------------------------
#
# Extension point for per-project follow-up commands that only make sense to run
# against binaries that actually got built (e.g. an import-table audit). Declared
# in .agents/unreal-toolbox/ue-project-cache.json rather than a new file: that cache already
# preserves fields this script did not write itself (build_target, ue_git_repo),
# so 'post_build_hooks' is one more entry in a schema that was already meant to
# grow this way (see setup_cache.save_cache and skills/setup-project-cache).
#
# A hook whose executable or script cannot be found is not a silent skip - it is
# recorded as a failure like any other outcome, and still fails the build when the
# hook is blocking, per the project's guard-completeness rule (a guard that
# disappears whenever its dependency is missing is not a guard). A hook whose own
# entry is malformed is treated the same way, blocking unless the entry says
# "blocking": false in so many words: a guard that disappears whenever its
# configuration has a typo is not a guard either.

DEFAULT_HOOK_TIMEOUT_SECONDS = 300


def invalid_hook(name, blocking, reason):
    """
    A hook entry that could not be parsed, kept in the list instead of dropped.

    run_post_build_hook() turns it into a failed (or, when explicitly
    non-blocking, warning) result without running anything, so a broken entry
    shows up in the result file and the console instead of vanishing.
    """
    return {'name': name, 'command': None, 'blocking': blocking,
            'timeout_seconds': DEFAULT_HOOK_TIMEOUT_SECONDS, 'config_error': reason}


def parse_post_build_hook(index, entry):
    """Validate one entry. Returns a runnable hook dict or an invalid_hook() dict."""
    label = f'post_build_hooks[{index}]'
    if not isinstance(entry, dict):
        return invalid_hook(label, True, 'is not an object')

    # Only an explicit JSON false opts a broken entry out of failing the build.
    # A missing or non-bool value cannot be trusted to mean "optional".
    explicitly_non_blocking = entry.get('blocking') is False
    name = entry.get('name')
    if not isinstance(name, str) or not name:
        name = None

    def invalid(reason):
        return invalid_hook(name or label, not explicitly_non_blocking, reason)

    if 'blocking' in entry and not isinstance(entry['blocking'], bool):
        return invalid(f'"blocking" must be true or false, got {entry["blocking"]!r}')

    command = entry.get('command')
    if command is None:
        return invalid('has no "command"')
    if not isinstance(command, list):
        return invalid(f'"command" must be a list of strings (an argv), got {type(command).__name__}')
    if not command:
        return invalid('"command" is empty')
    if not all(isinstance(part, str) for part in command):
        return invalid(f'"command" must contain only strings, got {command!r}')

    timeout = entry.get('timeout_seconds', DEFAULT_HOOK_TIMEOUT_SECONDS)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or timeout <= 0:
        return invalid(f'"timeout_seconds" must be a positive number, got {timeout!r}')

    return {
        'name': name or os.path.basename(command[0]),
        'command': command,
        'blocking': entry.get('blocking', False),
        'timeout_seconds': timeout,
    }


def load_post_build_hooks(project_root):
    """
    Return the post-build hooks declared in the project cache, in order.

    Every entry comes back, valid or not. A malformed one is returned as an
    invalid_hook() rather than dropped with a warning: a check that silently
    disappears because its own configuration is broken is not a check, and the
    build it was meant to guard would still report success. The same applies to
    a 'post_build_hooks' value that is not a list and to an unreadable cache.
    Only an absent key (or an empty list) means "no hooks".
    """
    cache_path = cache_path_of(project_root)
    if not os.path.exists(cache_path):
        return []
    try:
        with open(cache_path, encoding='utf-8-sig') as f:
            data = json.load(f)
    except Exception as error:
        return [invalid_hook('post_build_hooks', True, f'{CACHE_FILENAME} could not be read: {error}')]
    if not isinstance(data, dict):
        return [invalid_hook('post_build_hooks', True, f'{CACHE_FILENAME} is not a JSON object')]

    if 'post_build_hooks' not in data:
        return []
    raw_hooks = data['post_build_hooks']
    if not isinstance(raw_hooks, list):
        return [invalid_hook('post_build_hooks', True,
                             f'"post_build_hooks" must be a list, got {type(raw_hooks).__name__}')]

    return [parse_post_build_hook(index, entry) for index, entry in enumerate(raw_hooks)]


def substitute_hook_placeholders(command, values):
    """
    Replace '{engine_root}' etc. in a hook's argv with this build's own values.

    A project's cache is one file shared by every engine version it is built
    against (this tree alone switches between 5.7 and 5.8), so a hook that needs
    the engine root cannot hard-code it there. 'values' is whatever the caller
    knows at the point hooks run (engine_root / project_root / python).

    Returns (substituted_argv, None) or (None, error). An argv naming a
    placeholder this build does not know about is an error, not left as the
    literal text '{whatever}' handed to the hook - that failure would show up
    far away, inside the hook's own error output, as a nonsensical path.

    Substitution is a regex replace, not str.format(): an argument that mixes a
    placeholder with other braces (a JSON literal, say) must not raise here, and
    a substituted value that itself contains braces must not be expanded again.
    """
    substituted = []
    for part in command:
        tokens = set(HOOK_PLACEHOLDER_PATTERN.findall(part))
        unknown = sorted(tokens - set(values))
        if unknown:
            return None, f'unknown placeholder(s) {unknown} in {part!r}; known: {sorted(values)}'
        if tokens:
            part = HOOK_PLACEHOLDER_PATTERN.sub(lambda match: str(values[match.group(1)]), part)
        substituted.append(part)
    return substituted, None


def run_post_build_hook(hook, project_root, placeholder_values):
    """
    Run one hook and return its result dict.

    Five ways to fail are told apart in the 'error' field: a malformed entry
    (load_post_build_hooks() could not parse it, so there is nothing to run), a
    bad placeholder (the hook never ran - substitute_hook_placeholders() rejected
    its argv), a missing executable/script (the hook never ran either), a timeout
    (it ran but did not finish), and a non-zero exit (it ran and objected). All
    five count as 'failed' when the hook is blocking, and 'warning' otherwise.
    The first two are configuration errors and are also flagged 'invalid_config',
    so a reader can tell "the hook is misconfigured" from "the hook objected".
    """
    base = {'name': hook['name'], 'blocking': hook['blocking']}
    invalid_config = False

    def finish(command_for_result, exit_code, error, duration=None):
        if duration is None:
            duration = round(time.monotonic() - start, 1)
        outcome = 'passed' if exit_code == 0 else ('failed' if hook['blocking'] else 'warning')
        if exit_code != 0:
            level = 'ERROR' if hook['blocking'] else 'WARNING'
            detail = error or f'exited {exit_code}'
            kind = 'post-build hook configuration' if invalid_config else 'post-build hook'
            print(f"{level}: {kind} '{hook['name']}' {detail}", file=sys.stderr)
        return {**base, 'command': command_for_result, 'exit_code': exit_code,
                'duration_seconds': duration, 'outcome': outcome, 'error': error,
                'invalid_config': invalid_config}

    if hook.get('config_error') is not None:
        invalid_config = True
        return finish(None, None, f"invalid configuration: {hook['config_error']}", duration=0.0)

    command, placeholder_error = substitute_hook_placeholders(hook['command'], placeholder_values)
    if placeholder_error is not None:
        invalid_config = True
        return finish(hook['command'], None, f'invalid configuration: {placeholder_error}', duration=0.0)

    print(f"Running post-build hook '{hook['name']}': {' '.join(command)}")
    sys.stdout.flush()
    start = time.monotonic()

    try:
        completed = subprocess.run(
            command, cwd=project_root, capture_output=True, text=True,
            timeout=hook['timeout_seconds'],
        )
    except FileNotFoundError as error:
        return finish(command, None, f'could not be started: {error}')
    except subprocess.TimeoutExpired:
        return finish(command, None, f"timed out after {hook['timeout_seconds']}s")
    except Exception as error:
        return finish(command, None, f'failed to run: {error}')

    if completed.stdout:
        sys.stdout.write(completed.stdout)
    if completed.stderr:
        sys.stderr.write(completed.stderr)
    error = None if completed.returncode == 0 else f'exited {completed.returncode}'
    return finish(command, completed.returncode, error)


def run_post_build_hooks(hooks, project_root, placeholder_values):
    """
    Run every configured hook - even after a blocking one fails, so the result
    file always reports every hook's outcome rather than stopping at the first
    failure. Returns (results, any_blocking_failed).
    """
    results = []
    blocking_failed = False
    for hook in hooks:
        result = run_post_build_hook(hook, project_root, placeholder_values)
        results.append(result)
        if result['outcome'] == 'failed':
            blocking_failed = True
    return results, blocking_failed


def print_hook_failure_banner(results, after_compile=True):
    """
    Print the console banner for blocking hook failures, if there are any.

    A misconfigured entry gets its own banner: "fix the cache" and "the check
    found a problem in the binaries" call for different next steps, and both
    share failure_stage 'post_build_hook' in the result JSON.
    """
    failed = [r for r in results if r.get('outcome') == 'failed']
    if any(r.get('invalid_config') for r in failed):
        print('=== POST-BUILD HOOK CONFIGURATION INVALID (a blocking post_build_hooks entry '
              f'in {CACHE_FILENAME} is malformed; see the errors above) ===')
    if any(not r.get('invalid_config') for r in failed):
        if after_compile:
            print('=== POST-BUILD HOOK FAILED (compile succeeded; a blocking hook did not) ===')
        else:
            print('=== POST-BUILD HOOK FAILED (a blocking hook did not pass) ===')


def hook_placeholder_values(project_root, engine_root):
    """The substitution values hooks may reference; see substitute_hook_placeholders()."""
    return {
        'project_root': project_root.replace('\\', '/'),
        'engine_root': engine_root,
        'python': sys.executable,
    }


def inspect_engine_lease(engine_root: str) -> dict | None:
    """The engine lease as coord.py records it, or None when it is free or unreadable.

    acquire only says who holds a contended lease in a line meant for people; inspect
    returns the same record as JSON, which is what a waiter writes down.
    """
    code, out, _ = run_coord('inspect', 'engine-build', '--shared', engine_root)
    if code != 0:
        return None
    try:
        lease = json.loads(out)
    except ValueError:
        return None
    if not isinstance(lease, dict) or not lease.get('held'):
        return None
    return lease


def read_holder_progress(holder_project_root: str) -> dict | None:
    """The engine holder's own build-progress.json, or None.

    Only a holder that recorded its project root can be looked at. One that did not
    (an older build.py, or a lease taken by hand) is reported without progress rather
    than guessed at.
    """
    if not holder_project_root:
        return None
    progress = read_result_file(os.path.join(holder_project_root, *RESULT_DIR.split('/'), PROGRESS_FILENAME))
    if not isinstance(progress, dict):
        return None
    return {
        'done': progress.get('done'),
        'total': progress.get('total'),
        'action': progress.get('action'),
        'updated_at': progress.get('updated_at'),
    }


def describe_engine_wait(since: str, updated_at: str, holder_lease: dict | None) -> dict:
    """The 'engine_wait' block of a running result: what this build is waiting for.

    Rewritten on every poll, so 'updated_at' doubles as a heartbeat. A reader that sees
    it stop moving while the record still says running knows the wait itself is stuck,
    which is the one thing 'the process is alive' cannot tell it. 'heartbeat_seconds'
    says how often to expect it, so a reader does not have to hard-code this script's
    poll interval.
    """
    lease = holder_lease or {}
    holder_project_root = lease.get('project_root') or ''
    return {
        'since': since,
        'updated_at': updated_at,
        'heartbeat_seconds': ENGINE_LEASE_POLL_SECONDS,
        'holder': lease.get('holder'),
        'holder_purpose': lease.get('purpose'),
        'holder_acquired_at': lease.get('acquired_at'),
        'holder_expires_at': lease.get('expires_at'),
        'holder_project_root': holder_project_root or None,
        'holder_progress': read_holder_progress(holder_project_root),
    }


class BuildCancelled(Exception):
    """Raised when a stop request arrives before Build.bat has been started."""


class StopWatcher:
    """Answers whether a stop request has been left for this build.

    Once a matching request is seen the answer stays yes, so the file can be removed
    (or overwritten by a request for a later build) without the cancellation being
    forgotten before the result is written.
    """

    def __init__(self, stop_path: str) -> None:
        # Where the status bar button writes its request.
        self._stop_path = stop_path

        # Latched once a request naming this process has been read.
        self._is_requested = False

    @property
    def stop_path(self) -> str:
        """Where the stop request for this build is read from."""
        return self._stop_path

    def is_requested(self) -> bool:
        """Has a stop request naming this process been left?"""
        if self._is_requested:
            return True
        request = read_json_file(self._stop_path)
        if isinstance(request, dict) and request.get('pid') == os.getpid():
            self._is_requested = True
        return self._is_requested


def remove_stop_request(stop_path: str) -> None:
    """Remove a stop request file. Never raises."""
    try:
        os.remove(stop_path)
    except FileNotFoundError:
        pass
    except OSError as error:
        print(f'WARNING: Failed to remove {stop_path}: {error}', file=sys.stderr)


def is_notify_requested(notify_request_path: str) -> bool:
    """Whether a build riding along on this one has asked for this build's end to be announced."""
    notify_request = read_json_file(notify_request_path)
    return (isinstance(notify_request, dict) and notify_request.get("pid") == os.getpid())


def remove_notify_request(notify_request_path: str) -> None:
    """Remove a notify request file. Never raises."""
    try:
        os.remove(notify_request_path)
    except FileNotFoundError:
        pass
    except OSError as error:
        print(f"WARNING: Failed to remove {notify_request_path}: {error}", file=sys.stderr)


def kill_process_tree(pid: int) -> None:
    """End a process and everything it started.

    Build.bat runs UnrealBuildTool, which runs the compilers; ending only the
    PowerShell at the top would leave UnrealBuildTool holding its mutex.
    """
    if os.name == 'nt':
        subprocess.run(
            ['taskkill', '/T', '/F', '/PID', str(pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return
    try:
        os.kill(pid, 9)
    except OSError:
        pass


def sleep_unless_stopped(seconds: float, should_stop: Callable[[], bool] | None) -> bool:
    """Sleep for up to seconds, waking early for a stop request. True when stopped."""
    if should_stop is None:
        time.sleep(seconds)
        return False
    deadline = time.monotonic() + seconds
    while True:
        if should_stop():
            return True
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        time.sleep(min(STOP_POLL_SECONDS, remaining))


@contextlib.contextmanager
def engine_build_lease(
    engine_root: str | None,
    project_root: str = '',
    on_wait: Callable[[dict | None], None] | None = None,
    should_stop: Callable[[], bool] | None = None,
) -> Iterator[bool]:
    """Hold the engine's shared lease while UnrealBuildTool runs.

    Separate from the `build` lease on this repository, because the two protect
    different things. The repo lease keeps a second build out of this working
    tree; this one keeps a second UnrealBuildTool off this engine installation,
    which is what UBT's own mutex is keyed on (its assembly path). Two projects
    in two repositories contend for that mutex while their repo leases see
    nothing of each other - the case that left a build stalled for 53 minutes.

    Taken after the repo lease, never before: the holder of this lease already
    holds its own repo lease and waits for nothing else, so acquiring in this
    order cannot close a cycle.

    on_wait, when given, is called with the holder's lease record (or None when it
    could not be read) on every poll that finds the lease taken. It is how the wait
    reaches the result file: printing it once to stdout leaves a reader of that file
    looking at a running build whose log does not move.

    should_stop, when given, is checked while waiting; a yes ends the wait with
    BuildCancelled before the lease is ever taken.
    """
    if not engine_root or not coordination_available():
        yield False
        return

    held = False
    announced = False
    held_before = lease_held_beforehand('engine-build', '--shared', engine_root)
    while True:
        code, _, err = run_coord(
            'acquire', 'engine-build',
            '--shared', engine_root,
            '--ttl', str(BUILD_LEASE_TTL_SECONDS),
            '--purpose', f'UnrealBuildTool ({os.path.basename(engine_root)})',
            '--pid', str(os.getpid()),
            # Lets a build waiting behind this one find this project's progress.
            '--project-root', project_root.replace('\\', '/'),
        )
        if code == 0:
            held = True
            break
        if code != 3:
            break
        if not announced:
            print('Another build is using this engine installation; waiting for it '
                  'here rather than queueing inside UnrealBuildTool, where the wait '
                  'would be invisible.')
            print(f'  {err.strip()}')
            sys.stdout.flush()
            announced = True
        if on_wait is not None:
            on_wait(inspect_engine_lease(engine_root))
        if sleep_unless_stopped(ENGINE_LEASE_POLL_SECONDS, should_stop):
            raise BuildCancelled()

    stop = None
    if held:
        import threading
        stop = threading.Event()

        def renew_loop():
            while not stop.wait(BUILD_LEASE_RENEW_INTERVAL_SECONDS):
                run_coord('renew', 'engine-build', '--shared', engine_root,
                          '--ttl', str(BUILD_LEASE_TTL_SECONDS))

        threading.Thread(target=renew_loop, daemon=True).start()

    try:
        yield held
    finally:
        if stop is not None:
            stop.set()
        if held:
            if held_before is not None:
                hand_back_lease(held_before, 'engine-build', '--shared', engine_root)
            else:
                run_coord('release', 'engine-build', '--shared', engine_root)


def remove_progress_file(progress_path):
    """Remove the previous run's progress file. Never raises."""
    try:
        os.remove(progress_path)
    except FileNotFoundError:
        pass
    except Exception as error:
        print(f'WARNING: Failed to remove {progress_path}: {error}', file=sys.stderr)


def watch_for_stop(process: subprocess.Popen, stop_watcher: StopWatcher) -> None:
    """End Build.bat's process tree when a stop request arrives, in a daemon thread.

    Ending the tree closes its stdout, so the reading loop in run_build_streaming
    finishes on its own and the build is wrapped up like any failed one.
    """
    def watch_loop() -> None:
        while process.poll() is None:
            if stop_watcher.is_requested():
                print('\nStop requested; ending Build.bat and everything it started.')
                sys.stdout.flush()
                kill_process_tree(process.pid)
                return
            time.sleep(STOP_POLL_SECONDS)

    threading.Thread(target=watch_loop, daemon=True).start()


def run_build_streaming(
    ps_command: str,
    log_path: str,
    progress_path: str | None = None,
    stop_watcher: StopWatcher | None = None,
) -> tuple[int, list[str], int, list[str]]:
    """
    Run Build.bat, echoing every line to stdout while writing the same line to
    log_path. Returns (exit_code, error_lines, warning_count, log_tail).

    Diagnostics are collected during the single pass rather than by re-reading the
    log afterwards, so a caller gets the same classification whether or not the log
    file could be written.

    When progress_path is given, the latest '[done/total] action' line is also
    written there as JSON, at most every PROGRESS_INTERVAL_SECONDS, plus once more
    when the output ends so the final count is never lost to the throttle.

    When stop_watcher is given, a stop request ends the Build.bat process tree; the
    caller tells a stopped build from a failed one by asking stop_watcher.
    """
    error_lines = []
    warning_count = 0
    log_tail = deque(maxlen=LOG_TAIL_LINES)

    # The newest progress line seen, and whether it is already on disk.
    latest_progress = None
    is_progress_written = True
    last_progress_write = 0.0

    try:
        log_file = open(log_path, 'w', encoding='utf-8', errors='replace')
    except Exception as error:
        print(f'WARNING: Failed to open build log {log_path}: {error}', file=sys.stderr)
        log_file = None

    process: subprocess.Popen | None = None
    try:
        process = subprocess.Popen(
            ['powershell', '-Command', ps_command],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding='utf-8',
            errors='replace',
        )
        if stop_watcher is not None:
            watch_for_stop(process, stop_watcher)
        for raw_line in process.stdout:
            line = raw_line.rstrip('\r\n')
            sys.stdout.write(raw_line)
            if log_file is not None:
                log_file.write(raw_line)
            log_tail.append(line)
            if ERROR_LINE_PATTERN.search(line):
                if len(error_lines) < MAX_RECORDED_ERRORS:
                    error_lines.append(line)
            elif WARNING_LINE_PATTERN.search(line):
                warning_count += 1

            progress_match = PROGRESS_LINE_PATTERN.match(line)
            if progress_path is not None and progress_match:
                latest_progress = {
                    'schema': 1,
                    'done': int(progress_match.group(1)),
                    'total': int(progress_match.group(2)),
                    'action': progress_match.group(3)[:200],
                }
                is_progress_written = False
                if time.monotonic() - last_progress_write >= PROGRESS_INTERVAL_SECONDS:
                    latest_progress['updated_at'] = timestamp_now()
                    write_result_file(progress_path, latest_progress)
                    is_progress_written = True
                    last_progress_write = time.monotonic()
        process.stdout.close()
        exit_code = process.wait()

        if progress_path is not None and latest_progress is not None and not is_progress_written:
            latest_progress['updated_at'] = timestamp_now()
            write_result_file(progress_path, latest_progress)
    finally:
        # A stream error can leave compilers writing objects after inspection.
        if process is not None and process.poll() is None:
            kill_process_tree(process.pid)
            process.wait(timeout=30)

        if log_file is not None:
            log_file.close()

    return exit_code, error_lines, warning_count, list(log_tail)


def main():
    parser = argparse.ArgumentParser(description='Build a UE project.')
    parser.add_argument(
        '--engine-version',
        metavar='VERSION',
        help='Override engine version (e.g. 5.4, 5.5). '
             'Resolved via Windows Registry or known install paths.'
    )
    parser.add_argument(
        '--configuration',
        type=parse_configuration,
        default=DEFAULT_CONFIGURATION,
        metavar='CONFIGURATION',
        help=f'Build configuration: {", ".join(CONFIGURATIONS)} (default: {DEFAULT_CONFIGURATION}). '
             f'Editor targets only support {", ".join(EDITOR_CONFIGURATIONS)}.'
    )
    # A name and a type both pick the target; accepting both would leave one ignored.
    target_selection = parser.add_mutually_exclusive_group()
    target_selection.add_argument(
        '--target-type',
        type=parse_target_type,
        metavar='TYPE',
        help=f'Target type: {", ".join(TARGET_TYPE_SUFFIXES)}. The target name is derived from the '
             f'project name (Game -> <Project>, Editor -> <Project>Editor, ...).'
    )
    target_selection.add_argument(
        '--target',
        type=parse_identifier,
        metavar='NAME',
        help="Explicit target name (a Source/**/<NAME>.Target.cs). Default: the cache's "
             "'build_target', else <Project>Editor."
    )
    parser.add_argument(
        '--platform',
        type=parse_identifier,
        default=DEFAULT_PLATFORM,
        help=f'Target platform (default: {DEFAULT_PLATFORM}).'
    )
    parser.add_argument(
        '--ubt-arg',
        action='append',
        default=[],
        metavar='ARG',
        help='Extra argument passed to UnrealBuildTool as-is. Repeatable. Write it as '
             '--ubt-arg=-NoPCH so that argparse does not read the value as an option.'
    )
    parser.add_argument(
        '--no-strict-includes',
        action='store_true',
        help='Disable -StrictIncludes (enabled by default).'
    )
    parser.add_argument(
        '--clean-generated',
        action='store_true',
        help='Delete UHT generated code (Intermediate/Build/.../Inc) before building.'
    )
    parser.add_argument(
        '--no-auto-clean',
        action='store_true',
        help='Do not delete UHT generated code even when the engine version changed.'
    )
    # Contradictory together: one skips the hooks, the other runs nothing else.
    hook_mode = parser.add_mutually_exclusive_group()
    hook_mode.add_argument(
        '--no-post-build-hooks',
        action='store_true',
        help="Skip the 'post_build_hooks' declared in the project cache, even on success."
    )
    hook_mode.add_argument(
        '--post-build-hooks-only',
        action='store_true',
        help="Run the 'post_build_hooks' declared in the project cache and exit, without "
             "building. For checking the hooks themselves (config, placeholders, exit codes) "
             "against a real engine/project without waiting on a compile."
    )
    parser.add_argument(
        "--notify",
        action="store_true",
        dest="should_notify",
        help="Ask the displays that notify to announce this build's end (recorded as 'notify'). "
             "Given by a build a person started; an agent gives it only when asked to.",
    )
    management = parser.add_mutually_exclusive_group()
    management.add_argument('--list-build-storage', action='store_true', help='List stored engine keys and bytes.')
    management.add_argument('--migrate-build-storage', action='store_true', help='Move parked outputs to the new path.')
    management.add_argument('--delete-build-storage', metavar='KEY', help='Delete one inactive engine slot.')
    args = parser.parse_args()

    project_root = os.path.abspath('.')
    project = Path(project_root).resolve()
    if args.list_build_storage or args.migrate_build_storage or args.delete_build_storage is not None:
        try:
            with open(cache_path_of(project_root), encoding='utf-8-sig') as cache_file:
                storage = json.load(cache_file).get('build_storage', {})
            if args.migrate_build_storage:
                build_storage.migrate(project, storage)
            else:
                build_storage.manage(project, storage, args.delete_build_storage)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        return

    ubt_path, uproject_path = ensure_cache(project_root)

    if args.engine_version:
        ubt_path = find_ubt(args.engine_version)
        engine_root = resolve_engine_root(ubt_path)
        if not engine_root:
            print(f'ERROR: Could not resolve engine root for version {args.engine_version}', file=sys.stderr)
            sys.exit(1)
    else:
        engine_root = resolve_engine_root(ubt_path)
        if not engine_root:
            print('WARNING: ubt_path not found in cache, falling back to engine discovery.', file=sys.stderr)
            engine_root = discover_engine_root_from_uproject(uproject_path)
            if not engine_root:
                print('ERROR: Could not locate Engine directory.', file=sys.stderr)
                sys.exit(1)

    # Placed after engine resolution on purpose, so '{engine_root}' is exactly the
    # engine a build with the same arguments would use. Nothing below runs: no
    # editor check, no lease, no last-build.json - the hooks read binaries that
    # already exist, and a result file claiming a build that never happened
    # would mislead the next reader.
    if args.post_build_hooks_only:
        hooks = load_post_build_hooks(project_root)
        if not hooks:
            print('No hooks configured (no post_build_hooks in the project cache); nothing to run.')
            sys.exit(0)
        print(f'engine_root: {engine_root}')
        results, _ = run_post_build_hooks(hooks, project_root, hook_placeholder_values(project_root, engine_root))
        print('')
        print('=== POST-BUILD HOOKS ONLY (no build was performed) ===')
        for r in results:
            detail = f" ({r['error']})" if r['error'] else ''
            print(f"{r['name']}={r['outcome']} exit_code={r['exit_code']}{detail}")
        print_hook_failure_banner(results, after_compile=False)
        exit_code = overall_exit_code({'exit_code': 0, 'post_build_hooks': results})
        if all(r['invalid_config'] for r in results):
            # Hooks were declared but none of them could run. Even when every
            # broken entry is explicitly non-blocking, "checked the hooks and ran
            # nothing" is not a pass for a mode whose whole job is that check.
            print('=== NO VALID POST-BUILD HOOKS (hooks are configured, but none could run) ===')
            exit_code = exit_code or 1
        sys.exit(exit_code)

    cached_target = ''
    storage = {}
    cache_path = cache_path_of(project_root)
    if os.path.exists(cache_path):
        with open(cache_path, encoding='utf-8-sig') as cache_file:
            settings = json.load(cache_file)
            cached_target = settings.get('build_target', '')
            storage = settings.get('build_storage', {})
    if not isinstance(storage, dict) or not isinstance(storage.get('enabled', False), bool):
        parser.error('Expected build_storage with a boolean enabled field')
    is_storage_enabled = storage.get('enabled', False)
    build_target = resolve_build_target(cached_target, uproject_path, args.target, args.target_type)
    is_editor = is_editor_target(build_target, args.target_type)

    platform = args.platform
    configuration = args.configuration

    # Before taking any lease: a build that cannot succeed should not become the
    # driver that other sessions wait on.
    selection_error = validate_build_selection(project_root, build_target, is_editor, configuration)
    if selection_error is not None:
        print(f'ERROR: {selection_error}', file=sys.stderr)
        sys.exit(2)
    print(f'Target: {build_target} {platform} {configuration}')

    _, result_path_for_coordination, _ = result_paths(project_root)

    # Where a rider asks the driver to announce its end; only a rider given --notify asks.
    notify_request_path = os.path.join(os.path.dirname(result_path_for_coordination), NOTIFY_REQUEST_FILENAME)
    rider_notify_request_path = (notify_request_path if args.should_notify else None)

    # The notify flag stays out of the identity: a build a person started has to be able
    # to adopt the result of the same build an agent started, and the other way round.
    extra_flags = []
    if is_storage_enabled:
        extra_flags.append(json.dumps(storage, sort_keys=True))
    if args.no_strict_includes:
        extra_flags.append('--no-strict-includes')
    if args.clean_generated:
        extra_flags.append('--clean-generated')
    extra_flags.extend(f'--ubt-arg={argument}' for argument in args.ubt_arg)
    params_hash = build_params_hash(
        build_target, platform, configuration, engine_root, extra_flags
    )

    # Only an editor target replaces the DLLs a running editor has loaded. A game,
    # client or server target links its own executable under Binaries/, so an open
    # editor does not stand in its way.
    if is_editor or is_storage_enabled:
        check_no_editor_is_running(uproject_path)

    # Try to become the one session that builds this tree. A caller that loses the
    # lease waits for the running build and adopts its result when that build
    # covers this session's edits and was started with the same parameters.
    lease_held = False
    lease_held_before = None
    if coordination_available():
        lease_held_before = lease_held_beforehand('build')
        # Take, wait, take again, wait, and a last take with no wait after it: a
        # tree that is still held then ends this build instead of being built over.
        lease_attempts = 3
        for attempt in range(lease_attempts):
            code, _, err = run_coord(
                'acquire', 'build',
                '--ttl', str(BUILD_LEASE_TTL_SECONDS),
                '--purpose', f'{build_target} {platform} {configuration}',
                '--params-hash', params_hash,
                # This process holds the lease, not the coord.py that records it.
                '--pid', str(os.getpid()),
            )
            if code == 0:
                lease_held = True
                break
            if code != 3:
                # Coordination could not be evaluated. coord.py has already said so
                # on stderr; build unco-ordinated rather than not at all.
                break

            if attempt == lease_attempts - 1:
                break

            last_edit = session_last_edit()
            if last_edit is None:
                print('Another session is building this tree, and this session\'s last '
                      'edit time is unknown; waiting for it, then building separately.')
                sys.stdout.flush()
                adopted = None
            else:
                adopted = wait_for_running_build(
                    result_path_for_coordination, params_hash, last_edit, rider_notify_request_path
                )

            if adopted is not None:
                print('')
                print('=== BUILD RESULT (adopted from the build already running) ===')
                print(f'driver started at {adopted.get("started_at")}, '
                      f'finished at {adopted.get("finished_at")}')
                print(f'exit_code={adopted.get("exit_code")} '
                      f'errors={adopted.get("error_count")} '
                      f'warnings={adopted.get("warning_count")}')
                if adopted.get('post_build_hooks'):
                    summary = ', '.join(
                        f"{r['name']}={r['outcome']}" for r in adopted['post_build_hooks']
                    )
                    print(f'post-build hooks: {summary}')
                if adopted.get('failure_stage') == 'post_build_hook':
                    print_hook_failure_banner(adopted.get('post_build_hooks') or [])
                print(f'result: {RESULT_DIR}/{RESULT_FILENAME}')
                print(f'log:    {RESULT_DIR}/{LOG_FILENAME}')
                sys.exit(overall_exit_code(adopted))

            if last_edit is not None:
                # The running build finished but did not cover this session's code.
                # Fall through and try to take the lease for a build of our own.
                continue
            # Last edit unknown: wait for the lease to free, then build.
            wait_for_running_build(result_path_for_coordination, params_hash, '9999')

        if code == 3 and not lease_held:
            # Still held after waiting for it. Building anyway would put two builds
            # (or a build and somebody's test run on another engine) on one tree,
            # which is the one thing the lease exists to prevent, so stop and say who
            # has it instead.
            print(
                'ERROR: Another session still holds this tree after the wait; not building over it. '
                'Run the build again once it is free, or ask the holder.',
                file=sys.stderr,
            )
            if err:
                print(err.strip(), file=sys.stderr)
            sys.exit(1)

    stop_renewal = None
    renewal_thread = None
    if lease_held:
        import threading
        stop_renewal = threading.Event()
        renewal_thread = start_lease_renewal(stop_renewal)

    def storage_context() -> contextlib.AbstractContextManager:
        if not is_storage_enabled and not (project / 'Saved/UnrealToolbox/storage.json').exists():
            return contextlib.nullcontext()
        key = (build_storage.engine_key(engine_root, get_engine_version(engine_root)) if is_storage_enabled else None)
        roots = (collect_generated_code_roots(str(project)) if is_storage_enabled else [])
        return build_storage.building(project, roots, storage, key)

    build_bat = engine_root + '/Build/BatchFiles/Build.bat'
    strict_flag = '' if args.no_strict_includes else ' -StrictIncludes'
    ubt_arguments = ''.join(' ' + quote_powershell_argument(argument) for argument in args.ubt_arg)

    ps_command = (
        f"& '{build_bat}' {build_target} {platform} {configuration} "
        f"'{uproject_path}' -waitmutex{strict_flag}{ubt_arguments}"
    )

    result_dir, result_path, log_path = result_paths(project_root)
    progress_path = os.path.join(result_dir, PROGRESS_FILENAME)
    try:
        os.makedirs(result_dir, exist_ok=True)
    except Exception as error:
        print(f'WARNING: Failed to create {result_dir}: {error}', file=sys.stderr)
    remove_progress_file(progress_path)

    # A request left over from an earlier build names that build's pid and would be
    # ignored anyway; removing it keeps the button from mistaking it for a pending one.
    stop_path = os.path.join(result_dir, STOP_REQUEST_FILENAME)
    remove_stop_request(stop_path)
    stop_watcher = StopWatcher(stop_path)

    # The same for a notify request, except one already naming this build: a rider can
    # read this build's pid from the lease and ask before the first record is written.
    if not is_notify_requested(notify_request_path):
        remove_notify_request(notify_request_path)

    started_at = timestamp_now()
    start_monotonic = time.monotonic()

    # Written before the build starts so that a reader can always tell a build that
    # is still running - or one whose process died - from a finished one. Without
    # this, a crash would leave the previous run's 'completed' result in place and
    # the next reader would report a stale success.
    base_payload = {
        'schema': 1,
        'state': 'running',
        'pid': os.getpid(),
        'project_root': project_root.replace('\\', '/'),
        'build_target': build_target,
        'platform': platform,
        'configuration': configuration,
        'ubt_args': args.ubt_arg,
        'engine_root': engine_root,
        'engine': describe_engine_version(get_engine_version(engine_root)),
        'command': ps_command,
        'started_at': started_at,
        'params_hash': params_hash,
        'coordinated': lease_held,
        'log_path': f'{RESULT_DIR}/{LOG_FILENAME}',
        # Its presence tells a stop button that this script honours a stop request.
        'stop_request_path': f'{RESULT_DIR}/{STOP_REQUEST_FILENAME}',
        # Whether a display that notifies should announce this build's end. Copied into
        # every later state of the record, the cancelled one included.
        "notify": (args.should_notify or is_notify_requested(notify_request_path)),
    }
    watch = TaskWatch('native', build_target, started_at)
    watch.publish(phase='running')
    write_result_file(result_path, base_payload)

    def take_notify_request() -> None:
        """Raise the record's 'notify' to true once a rider has asked for it; never lower it."""
        if not base_payload["notify"] and is_notify_requested(notify_request_path):
            base_payload["notify"] = True

    # Flush so the messages above stay ahead of Build.bat output when redirected.
    sys.stdout.flush()
    sys.stderr.flush()

    # While another build holds the engine, the record says so. Without this the
    # wait is indistinguishable from a build that hangs: the state is running, the
    # process is alive, and the log - still the previous build's - never grows.
    engine_wait_since = None
    engine_wait_start_monotonic = None
    last_holder_lease = None

    def report_engine_wait(holder_lease: dict | None) -> None:
        nonlocal engine_wait_since, engine_wait_start_monotonic, last_holder_lease
        if engine_wait_since is None:
            engine_wait_since = timestamp_now()
            engine_wait_start_monotonic = time.monotonic()

        # A poll that could not read the holder keeps the last one it did read, so a
        # single failed inspect does not blank out who is being waited for.
        if holder_lease is not None:
            last_holder_lease = holder_lease

        take_notify_request()
        waiting_payload = dict(base_payload)
        waiting_payload['engine_wait'] = describe_engine_wait(engine_wait_since, timestamp_now(), last_holder_lease)
        write_result_file(result_path, waiting_payload)

    try:
        try:
            with engine_build_lease(
                engine_root,
                project_root,
                on_wait=report_engine_wait,
                should_stop=stop_watcher.is_requested,
            ) as is_engine_lease_held, storage_context():
                if args.clean_generated:
                    print('--clean-generated specified; deleting UHT generated code.')
                    clean_generated_code(project_root)
                elif args.no_auto_clean:
                    print('--no-auto-clean specified; skipping generated code check.')
                elif should_clean_for_engine_change(project_root, build_target, engine_root, platform, configuration):
                    clean_generated_code(project_root)

                # The moment UnrealBuildTool actually starts, as opposed to 'started_at',
                # which is when this script began and so includes any wait for the engine.
                # Rewriting the record also drops 'engine_wait': a reader measuring log
                # silence measures it from here.
                started_ns = time.time_ns()
                base_payload['build_started_ns'] = started_ns
                base_payload['build_started_at'] = timestamp_now()
                base_payload['engine_wait_seconds'] = (
                    0.0
                    if engine_wait_start_monotonic is None
                    else round(time.monotonic() - engine_wait_start_monotonic, 1)
                )
                # A stop button needs to know whether ending this process from outside
                # would strand a lease other sessions are waiting on.
                base_payload['engine_lease_held'] = is_engine_lease_held
                take_notify_request()
                write_result_file(result_path, base_payload)
                try:
                    exit_code, error_lines, warning_count, log_tail = run_build_streaming(
                        ps_command,
                        log_path,
                        progress_path,
                        stop_watcher=stop_watcher,
                    )
                finally:
                    # Even an interrupted log stream can leave completed objects.
                    # Invalidate them while both leases still protect the tree.
                    roots = collect_generated_code_roots(project_root)
                    base_payload.update(build_outputs.inspect_outputs(roots, started_ns))
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            # Keep failures such as locked output files visible to status readers and waiting sessions.
            stage = ('compile' if 'build_started_at' in base_payload else 'prepare')
            detail = f'Build {stage} failed: {error}'
            print(detail, file=sys.stderr)
            base_payload['preparation_failed'] = stage == 'prepare'
            exit_code, error_lines, warning_count, log_tail = 1, [detail], 0, [detail]
        except BuildCancelled:
            # Stopped while waiting for the engine: nothing was compiled.
            exit_code, error_lines, warning_count, log_tail = 1, [], 0, []
    finally:
        # Released here rather than after the result is written: the lease exists to
        # keep a second build out of this tree until output inspection finishes.
        # A crash between here and the result file still frees it, because the
        # lease is bound to this process.
        # A lease the session took before this build is its own window over several
        # builds, so it is handed back rather than released (see lease_held_beforehand).
        if lease_held:
            if stop_renewal is not None:
                stop_renewal.set()
            if lease_held_before is not None:
                hand_back_lease(lease_held_before, 'build')
            else:
                run_coord('release', 'build')

    # A build that finished cleanly before the request could end it is reported as
    # the success it was; binaries that are complete should not be called cancelled.
    is_cancelled = stop_watcher.is_requested() and exit_code != 0
    remove_stop_request(stop_path)

    # Read after the build lease went back: a rider asks while it sees the lease held, so
    # only one that asked in the same moment the lease went back can be missed here. The
    # request is spent with this record and removed below.
    take_notify_request()
    payload = dict(base_payload)
    payload.update({
        'state': 'completed',
        'exit_code': exit_code,
        'succeeded': exit_code == 0,
        'finished_at': timestamp_now(),
        'duration_seconds': round(time.monotonic() - start_monotonic, 1),
        'error_count': len(error_lines),
        'errors': error_lines,
        'warning_count': warning_count,
        'log_tail': log_tail,
        # Keep the compiler exit code even if inspection or hooks reject the build.
        'failure_stage': None if exit_code == 0 else 'compile',
        'post_build_hooks': [],
        'cancelled': is_cancelled,
    })
    if is_cancelled:
        payload['failure_stage'] = 'cancelled'
    elif payload.get('preparation_failed'):
        payload['failure_stage'] = 'prepare'
    elif exit_code == 0 and payload.get('sources_changed_during_build'):
        payload['failure_stage'] = 'sources_changed'
        payload['errors'] = ['Sources changed during compilation. Rebuild before using these binaries.']
        payload['error_count'] = 1
        payload['succeeded'] = False

    # Hooks never run against a build that failed to compile, and never run when
    # this script exited before reaching this point (aborted lease/editor checks).
    if payload['succeeded'] and not args.no_post_build_hooks:
        hooks = load_post_build_hooks(project_root)
        if hooks:
            hook_results, blocking_failed = run_post_build_hooks(
                hooks, project_root, hook_placeholder_values(project_root, engine_root)
            )
            payload['post_build_hooks'] = hook_results
            if blocking_failed:
                payload['succeeded'] = False
                payload['failure_stage'] = 'post_build_hook'

    process_exit_code = overall_exit_code(payload)
    write_result_file(result_path, payload)
    watch.lines.extend(line[:500] for line in (log_tail or [])[-50:])
    watch.finish((130 if is_cancelled else process_exit_code), errors=error_lines[:30])
    if is_notify_requested(notify_request_path):
        remove_notify_request(notify_request_path)

    print('')
    print(('=== BUILD CANCELLED ===' if is_cancelled else '=== BUILD RESULT ==='))
    print(f'exit_code={exit_code} errors={payload["error_count"]} warnings={warning_count} '
          f'duration={payload["duration_seconds"]}s')
    if 'sources_changed_during_build' in payload:
        print(
            f'sources_changed_during_build={payload["sources_changed_during_build"]} '
            f'objects_invalidated={payload["objects_invalidated"]} '
            f'failure_stage={payload["failure_stage"]}'
        )
    if payload['post_build_hooks']:
        summary = ', '.join(f"{r['name']}={r['outcome']}" for r in payload['post_build_hooks'])
        print(f'post-build hooks: {summary}')
    if payload['failure_stage'] == 'post_build_hook':
        print_hook_failure_banner(payload['post_build_hooks'])
    print(f'result: {RESULT_DIR}/{RESULT_FILENAME}')
    print(f'log:    {RESULT_DIR}/{LOG_FILENAME}')

    sys.exit(process_exit_code)


if __name__ == '__main__':
    main()
