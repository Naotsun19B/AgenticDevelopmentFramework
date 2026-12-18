"""
Generic UE AutomationTest runner.

Reads .agents/unreal-toolbox/ue-project-cache.json from the current working directory (creates
it automatically via setup_cache.py if missing), then invokes
UnrealEditor-Cmd.exe (UE5) or UE4Editor-Cmd.exe (UE4) to run AutomationTests.

Test selection (mutually exclusive):
  --test PATTERN        Test name pattern; may be repeated or comma-separated.
                        UE treats each pattern as a prefix match.
  --filter FILTER       Run tests by filter
                        (Smoke|Stress|Engine|Editor|Product|Perf|Negative).
  --all                 Run every registered test (Automation RunAll).

Other options:
  --engine-version VERSION   Override engine version (e.g. 5.4, 5.5). Resolved
                             via Windows Registry first, then known install
                             paths.
  --null-rhi                 Pass -NullRHI (headless; faster for non-graphical
                             tests).
  --extra-arg ARG            Append ARG verbatim to the end of the UnrealEditor-Cmd
                             command line. May be repeated; order is kept. A value
                             starting with '-' must use the '=' form, e.g.
                             --extra-arg=-my-flag (the space-separated form is
                             rejected by argparse).
  --report-path PATH         Override report output directory. Defaults to
                             <project>/Saved/Automation/Report-<timestamp>.
  --timeout SECONDS          Wall-clock timeout (default: 1800).

Exit codes:
  0   All tests passed.
  1   At least one test failed, no tests ran, no report produced, or a running
      build never freed the shared build lease (see below).
  2   Invalid arguments.
  124 Timeout.

Cross-session coordination:
  UnrealEditor-Cmd holds this tree's plugin DLLs for the whole run, which is the
  same resource a concurrent build is about to overwrite - the collision that
  produced up to 31 minutes of lost `LNK1104` link failures in a single measured
  incident. This script therefore takes build.py's own "build" lease before
  starting the editor and releases it when the run ends, whichever way it ends.
  When a build already holds it, the run waits (up to 30 minutes) rather than
  starting anyway. Optional by design: when session-coordination is not
  installed, the run proceeds exactly as it always did.

Reach reporting:
  Beyond the pass/fail/skipped counts above, this script also reports how much of
  the run a test actually exercised. A test can finish with state "Success" and
  still have given up early on its own subject if its environment could not
  support the check - AutomationSkip.cpp's SkipTest() records that as one line on
  the test's Warning or Info channel: "TEST-SKIP[<Reason>]: <Detail>". This script
  scans every test's entries for that shape and prints a "Reach" section with a
  registered/executed/skipped summary plus a per-reason breakdown, so a fully green
  run cannot be misread as a run that verified everything it reports as passing.
  Reason spellings this script does not recognize are still counted, under an
  "(unknown)" bucket that lists the raw spelling rather than dropping it.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Final

sys.path.insert(0, os.path.dirname(__file__))
import pack_calls  # noqa: E402
from task_watch import TaskWatch  # noqa: E402
from setup_cache import CACHE_FILENAME, ensure_cache, find_ubt  # noqa: E402

# A test can run to completion (state: Success) and still not have exercised what
# its name promises, if it decided partway through that its environment could not
# support the check and gave up early. UAIP's AutomationSkip.cpp (and any other
# project that adopts the same convention) records that decision as one line on the
# test's Warning or Info channel, in this exact shape:
#
#   TEST-SKIP[<Reason>]: <Detail>
#
# The prefix and separator below have to byte-for-byte match what that call site
# emits, or every skip in the run silently stops being counted. Neither literal
# carries this project's name on purpose - this script is shared across projects
# and must not become specific to one of them.
SKIP_LINE_PREFIX = 'TEST-SKIP['
SKIP_LINE_SEPARATOR = ']: '

# Snapshot of UAIP::Core::TestSupport::ESkipReason's LexToString() spellings
# (AutomationSkip.cpp in the UnrealAIIntegrationPlatform plugin), current as of this
# script's last update. This list is not a live link to that C++ enum: nothing here
# re-reads the header, so a value added there before this list is updated will not
# be recognized yet.
#
# That drift is expected to happen and must not make a skip disappear from the
# total - a reason spelled a way this script does not recognize still gets counted,
# just under the unknown bucket in collect_skip_reach() below, with its literal
# spelling preserved so the drift itself is visible in the report rather than
# hidden inside a count.
KNOWN_SKIP_REASONS = frozenset({
    'EditorUnavailable',
    'ModuleNotLoaded',
    'PluginDisabled',
    'PieState',
    'SlateNotInitialized',
    'TransactionBufferUnavailable',
    'EngineVersion',
    'BuildConfiguration',
    'FixtureUnavailable',
    'ReflectedTypeUnavailable',
    'CapabilityDefault',
    'EnvironmentData',
    'SharedResourceOccupied',
    'ToolchainNumericBehavior',
    'DependencyPresent',
    'ProcessMode',
    'PlatformServiceImplementation',
    'RuntimeConfiguration',
    'EngineRegistrationUnavailable',
    'FileSystemLayout',
})

# Label for the bucket that catches every reason spelling outside KNOWN_SKIP_REASONS.
UNKNOWN_SKIP_BUCKET = '(unknown)'

# Cross-session coordination. Optional by design: when it is missing the test run
# proceeds exactly as it always did, which is also what happens for the single-
# session case this script spends most of its life in. Mirrors build.py's
# "cross-session coordination" section - see there for the fail-open rationale
# this section follows without repeating it.
# The coordinator belongs to another pack, so it is named, not located: the launcher
# knows where packs are installed (see pack_calls.py).
COORDINATOR_ADDRESS: Final = ('session-coordination', 'scripts/coord.py')

# The *build* lease, not a lease of our own. UnrealEditor-Cmd keeps every plugin
# DLL open for as long as the test run lasts - exactly the files a concurrent
# build would try to replace (LNK1104, up to 31 minutes lost in a single measured
# incident). Sharing build.py's lease covers both directions of the collision
# (build-then-test and test-then-build) with the one resource that already models
# "build artifacts are occupied", instead of a second lease that would only ever
# see half of it.
BUILD_LEASE_TTL_SECONDS = 20 * 60
BUILD_LEASE_RENEW_INTERVAL_SECONDS = 60

# How long a test run waits for a running build to finish before giving up, and
# how often it checks in the meantime. Mirrors build.py's RIDER_WAIT_TIMEOUT_SECONDS
# / RIDER_POLL_INTERVAL_SECONDS: long enough to outlast a routine build, short
# enough that a stuck build is reported rather than waited on forever.
LEASE_WAIT_TIMEOUT_SECONDS = 30 * 60
LEASE_WAIT_POLL_SECONDS = 5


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
        print(f'NOTE: coordination call failed ({error}); running the test without it.',
              file=sys.stderr)
        return None, '', ''


def start_lease_renewal(stop_event):
    """Keep the build lease alive while the test run runs, in a daemon thread."""
    import threading

    def renew_loop():
        while not stop_event.wait(BUILD_LEASE_RENEW_INTERVAL_SECONDS):
            run_coord('renew', 'build', '--ttl', str(BUILD_LEASE_TTL_SECONDS))

    thread = threading.Thread(target=renew_loop, daemon=True)
    thread.start()
    return thread


def acquire_build_lease(purpose: str, watch: TaskWatch | None = None) -> bool:
    """
    Hold the build lease for the duration of the test run, waiting out a running
    build first. Returns True when this process holds the lease and must release
    it when the run ends; False when coordination is unavailable, in which case
    the run proceeds exactly as it always did (fail-open, per build.py's rule).

    Unlike build.py's train model there is no result to adopt here: a contended
    acquire always means "wait, then try again" - never "read somebody else's
    report as mine". A test run produces its own report every time.
    """
    if not coordination_available():
        return False

    deadline = time.monotonic() + LEASE_WAIT_TIMEOUT_SECONDS
    reported = False
    while True:
        if watch and watch.path.with_suffix('.stop').exists():
            watch.finish(130)
            sys.exit(130)

        code, _, err = run_coord(
            'acquire', 'build',
            '--ttl', str(BUILD_LEASE_TTL_SECONDS),
            '--purpose', purpose,
            '--pid', str(os.getpid()),
        )
        if code == 0:
            return True
        if code != 3:
            # Coordination could not be evaluated. coord.py has already said so
            # on stderr; run unco-ordinated rather than not at all.
            return False

        if time.monotonic() >= deadline:
            if watch:
                watch.finish(124, errors=['Timed out waiting for build lease'])
            print(
                'ERROR: A build has held this repository for the entire '
                f'{LEASE_WAIT_TIMEOUT_SECONDS}s wait; refusing to start '
                'UnrealEditor-Cmd. It would hold the same DLLs the build needs '
                'to replace, and starting anyway would fail the build\'s link '
                'step. Retry once the build finishes.',
                file=sys.stderr,
            )
            sys.exit(1)

        if not reported:
            print(f'  {(err or "").strip()}')
            print('Waiting for it to finish before starting the test run, rather '
                  'than starting UnrealEditor-Cmd and colliding with the build '
                  'over the same DLL files.')
            sys.stdout.flush()
            reported = True

        time.sleep(LEASE_WAIT_POLL_SECONDS)


def build_lease_held_beforehand() -> str | None:
    """
    The expiry of a build lease this session already held before the run, or None.

    An engine window holds the tree from its build through every requester's test
    run, and its driver runs those tests under the lease it already holds. The
    acquire below is re-entrant for the same session, so it succeeds on that lease,
    and a plain release at the end would hand the tree to whoever is waiting - in
    the middle of the window, before the next requester's tests and with the
    window's engine still built. Knowing the lease was there before lets the run
    hand it back instead.
    """
    code, out, _ = run_coord('inspect', 'build')
    if code != 0:
        return None
    try:
        lease = json.loads(out)
    except ValueError:
        return None
    if lease.get('held') and lease.get('is_mine'):
        return lease.get('expires_at') or ''
    return None


def hand_back_build_lease(expires_at: str) -> None:
    """
    Leave a build lease the session held before the run as the session left it.

    The acquire and the renewals of this run moved its expiry to their own TTL, so
    the original expiry is put back. One whose original expiry passed while the run
    went on is released, which is what would have happened to it untouched.
    """
    try:
        expiry = datetime.fromisoformat(expires_at)
    except (TypeError, ValueError):
        expiry = None
    if expiry is not None and expiry.tzinfo is None:
        expiry = expiry.astimezone()
    remaining_seconds = (0 if expiry is None else int((expiry - datetime.now().astimezone()).total_seconds()))
    if remaining_seconds > 0:
        run_coord('renew', 'build', '--ttl', str(remaining_seconds))
    else:
        run_coord('release', 'build')


def resolve_engine_root(ubt_path: str | None) -> str | None:
    """The Engine directory a UnrealBuildTool path sits under, or None."""
    if ubt_path and '/Engine/' in ubt_path:
        return ubt_path.split('/Engine/')[0] + '/Engine'
    return None


def find_editor_cmd(engine_root):
    """Return absolute path to *Editor-Cmd.exe for the given engine root."""
    bin_dir = Path(engine_root) / 'Binaries' / 'Win64'
    for name in ('UnrealEditor-Cmd.exe', 'UE4Editor-Cmd.exe'):
        candidate = bin_dir / name
        if candidate.exists():
            return str(candidate).replace('\\', '/')
    return None


def collect_test_patterns(test_args):
    """Flatten repeated / comma-separated --test entries into a clean list."""
    patterns = []
    for entry in (test_args or []):
        for piece in entry.split(','):
            piece = piece.strip()
            if piece:
                patterns.append(piece)
    return patterns


def build_exec_cmds(args):
    if args.all:
        return 'Automation RunAll;Quit'
    if args.filter:
        return f'Automation RunFilter {args.filter};Quit'
    patterns = collect_test_patterns(args.test)
    if not patterns:
        return None
    # UE Automation accepts '+' separated patterns
    joined = '+'.join(patterns)
    return f'Automation RunTests {joined};Quit'


def parse_report(report_dir):
    """Read index.json from the report dir.

    Returns (total, passed, failed, skipped, failures, tests) or None if no report.
    failures is a list of {name, errors[]}. tests is the raw 'tests' array from the
    report, kept around so callers can look at entries this function does not
    already aggregate - see collect_skip_reach().
    """
    index = Path(report_dir) / 'index.json'
    if not index.exists():
        return None
    try:
        with open(index, encoding='utf-8-sig') as f:
            data = json.load(f)
    except Exception as ex:
        print(f'WARNING: Failed to parse {index}: {ex}', file=sys.stderr)
        return None

    tests = data.get('tests', [])
    total = len(tests)
    passed = 0
    failed = 0
    skipped = 0
    failures = []
    for test in tests:
        state = (test.get('state') or '').lower()
        name = (
            test.get('fullTestPath')
            or test.get('testDisplayName')
            or test.get('name')
            or '<unknown>'
        )
        if state == 'success':
            passed += 1
        elif state in ('fail', 'failed'):
            failed += 1
            errors = []
            for entry in test.get('entries', []):
                event = entry.get('event') or {}
                if (event.get('type') or '').lower() == 'error':
                    msg = event.get('message')
                    if msg:
                        errors.append(msg)
            failures.append({'name': name, 'errors': errors})
        else:
            # skipped / notrun / inprocess etc.
            skipped += 1
    return total, passed, failed, skipped, failures, tests


def parse_skip_line(message):
    """Split one log message into (reason, detail) if it is a TEST-SKIP line.

    Returns None for anything else, including ordinary warnings/info that happen
    to share the same entries list as a real skip line.
    """
    if not message or not message.startswith(SKIP_LINE_PREFIX):
        return None
    remainder = message[len(SKIP_LINE_PREFIX):]
    separator_index = remainder.find(SKIP_LINE_SEPARATOR)
    if separator_index == -1:
        return None
    reason = remainder[:separator_index]
    detail = remainder[separator_index + len(SKIP_LINE_SEPARATOR):]
    return reason, detail


def collect_skip_reach(tests):
    """Tally TEST-SKIP lines across every test's entries, by reason.

    Both the Warning and Info channels are scanned. SkipTest() (AutomationSkip.cpp)
    preserves whichever channel a call site used before it was migrated onto the
    helper, so a skip recorded via AddInfo would silently disappear from the count
    if this function only looked at Warning entries.

    Returns (reason_counts, unknown_reason_counts, total_skip_count).
    reason_counts only holds names in KNOWN_SKIP_REASONS. Everything else -
    including drift from a C++ enum value this script has not learned yet - is
    tallied by its literal spelling in unknown_reason_counts; total_skip_count is
    the sum of both, so an unrecognized reason still counts toward the total
    instead of quietly reading as zero.
    """
    reason_counts = {}
    unknown_reason_counts = {}
    for test in tests:
        for entry in test.get('entries', []):
            event = entry.get('event') or {}
            event_type = (event.get('type') or '').lower()
            if event_type not in ('warning', 'info'):
                continue
            parsed_skip = parse_skip_line(event.get('message'))
            if parsed_skip is None:
                continue
            reason, _detail = parsed_skip
            if reason in KNOWN_SKIP_REASONS:
                reason_counts[reason] = reason_counts.get(reason, 0) + 1
            else:
                unknown_reason_counts[reason] = unknown_reason_counts.get(reason, 0) + 1
    total_skips = sum(reason_counts.values()) + sum(unknown_reason_counts.values())
    return reason_counts, unknown_reason_counts, total_skips


def build_editor_command(editor_cmd, uproject_path, exec_cmds, report_dir,
                         null_rhi=False, extra_args=None):
    """Assemble the UnrealEditor-Cmd command line. extra_args go last, in order."""
    cmd = [
        editor_cmd,
        uproject_path,
        f'-ExecCmds={exec_cmds}',
        '-Unattended',
        '-NoPause',
        '-NoSplash',
        '-NoSound',
        '-Log',
        f'-ReportOutputPath={report_dir}',
        '-TestExit=Automation Test Queue Empty',
    ]
    if null_rhi:
        cmd.append('-NullRHI')
    if extra_args:
        cmd.extend(extra_args)
    return cmd


def main():
    parser = argparse.ArgumentParser(
        description='Run UE AutomationTests for the current project.'
    )
    parser.add_argument(
        '--engine-version', metavar='VERSION',
        help='Override engine version (e.g. 5.4, 5.5).'
    )
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument(
        '--test', action='append', metavar='PATTERN',
        help='Test pattern; may be repeated or comma-separated.'
    )
    selection.add_argument(
        '--all', action='store_true',
        help='Run all tests (Automation RunAll).'
    )
    selection.add_argument(
        '--filter', metavar='FILTER',
        help='Run by filter (Smoke|Stress|Engine|Editor|Product|Perf|Negative).'
    )
    parser.add_argument(
        '--null-rhi', action='store_true',
        help='Pass -NullRHI (headless).'
    )
    parser.add_argument(
        '--extra-arg', action='append', default=[], metavar='ARG',
        help='Extra argument appended verbatim to the editor command line; '
             'may be repeated. Use --extra-arg=-flag for values starting with "-".'
    )
    parser.add_argument(
        '--report-path', metavar='PATH',
        help='Report output directory (default: <project>/Saved/Automation/Report-<timestamp>).'
    )
    parser.add_argument(
        '--timeout', type=int, default=1800,
        help='Wall-clock timeout in seconds (default: 1800).'
    )
    args = parser.parse_args()

    if not (args.all or args.filter or args.test):
        print('ERROR: Specify one of --all, --filter, or --test.', file=sys.stderr)
        sys.exit(2)

    project_root = os.path.abspath('.')
    ubt_path, uproject_path = ensure_cache(project_root)

    if args.engine_version:
        ubt_path = find_ubt(args.engine_version)

    engine_root = resolve_engine_root(ubt_path)
    if not engine_root:
        print('ERROR: Could not resolve engine root.', file=sys.stderr)
        sys.exit(1)

    editor_cmd = find_editor_cmd(engine_root)
    if not editor_cmd:
        print(
            f'ERROR: Could not find UnrealEditor-Cmd.exe / UE4Editor-Cmd.exe '
            f'under {engine_root}/Binaries/Win64',
            file=sys.stderr,
        )
        sys.exit(1)

    exec_cmds = build_exec_cmds(args)
    if not exec_cmds:
        print('ERROR: No tests specified.', file=sys.stderr)
        sys.exit(2)

    timestamp = time.strftime('%Y%m%d-%H%M%S')
    if args.report_path:
        report_dir = os.path.abspath(args.report_path)
    else:
        report_dir = os.path.join(
            project_root, 'Saved', 'Automation', f'Report-{timestamp}'
        )
    os.makedirs(report_dir, exist_ok=True)
    report_dir = report_dir.replace('\\', '/')

    cmd = build_editor_command(
        editor_cmd, uproject_path, exec_cmds, report_dir,
        args.null_rhi, ['-stdout', '-FullStdOutLogOutput', '-UTF8Output', *args.extra_arg],
    )

    print(f'Editor   : {editor_cmd}')
    print(f'Project  : {uproject_path}')
    print(f'ExecCmds : {exec_cmds}')
    print(f'Report   : {report_dir}')
    print(f'ExtraArgs: {args.extra_arg if args.extra_arg else "(none)"}')
    print(f'Timeout  : {args.timeout}s')
    print('---')
    sys.stdout.flush()

    # UnrealEditor-Cmd holds this tree's DLLs for the whole run, so it takes the
    # same lease build.py does before starting them (see acquire_build_lease's
    # docstring). Held across the run and released no matter how it ends -
    # success, failure, or timeout - so a stuck or crashed run cannot leave the
    # lease behind for longer than its TTL would anyway.
    lease_expiry_before_run = (build_lease_held_beforehand() if coordination_available() else None)
    watch = TaskWatch('test', exec_cmds)
    lease_held = acquire_build_lease(exec_cmds, watch)
    stop_renewal = None
    if lease_held:
        import threading
        stop_renewal = threading.Event()
        start_lease_renewal(stop_renewal)

    try:
        exit_code = watch.run(cmd, args.timeout)
        if exit_code in (124, 130):
            watch.finish(exit_code)
            sys.exit(exit_code)
    finally:
        if lease_held:
            stop_renewal.set()
            if lease_expiry_before_run is not None:
                hand_back_build_lease(lease_expiry_before_run)
            else:
                run_coord('release', 'build')

    print(f'EditorExitCode={exit_code}')

    parsed = parse_report(report_dir)
    if parsed is None:
        watch.finish(exit_code or 1, errors=['No Automation Test report'])
        print(
            'WARNING: No report (index.json) produced; '
            'relying on editor exit code.',
            file=sys.stderr,
        )
        sys.exit(exit_code if exit_code != 0 else 1)

    total, passed, failed, skipped, failures, tests = parsed
    print('---')
    print(f'Total  : {total}')
    print(f'Passed : {passed}')
    print(f'Failed : {failed}')
    print(f'Skipped: {skipped}')
    if failures:
        print('Failures:')
        for failure in failures:
            print(f'  - {failure["name"]}')
            for err in failure['errors'][:3]:
                print(f'      {err}')

    # "Skipped" above is state-based: tests UE never ran to completion (notRun /
    # inProcess). A test can also run to completion, report Success, and still not
    # have exercised what it claims to - that is what SkipTest() records, and it is
    # invisible to the block above. Report that separately as reach, so a green run
    # cannot be read as "everything was checked" when part of it was not reached.
    reason_counts, unknown_reason_counts, skip_reach_total = collect_skip_reach(tests)
    print('---')
    print(
        f'Reach  : registered {total} / executed {passed + failed} / '
        f'skipped {skip_reach_total}'
    )
    if reason_counts:
        for reason in sorted(reason_counts):
            print(f'  {reason}: {reason_counts[reason]}')
    if unknown_reason_counts:
        unknown_total = sum(unknown_reason_counts.values())
        print(f'  {UNKNOWN_SKIP_BUCKET}: {unknown_total}')
        for raw_reason in sorted(unknown_reason_counts):
            print(f'    - {raw_reason}: {unknown_reason_counts[raw_reason]}')

    watch.finish(
        exit_code or int(failed > 0 or total == 0),
        total=total,
        done=passed + failed,
        passed=passed,
        failed=failed,
        skipped=skipped,
        skipReach=skip_reach_total,
        errors=['{}: {}'.format(item['name'], ' | '.join(item['errors'][:3]))[:1000] for item in failures[:50]],
    )
    if exit_code:
        sys.exit(exit_code)
    if failed > 0 or total == 0:
        sys.exit(1)
    sys.exit(0)


if __name__ == '__main__':
    main()
