"""
Integration test for the build train.

Each simulated session is a separate process, because that is what a session is:
sharing one process (and therefore one environment) would let one session's
identity overwrite another's, which is not a situation the code has to survive.
"""
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable

# The state directory is the caller's to choose. Without one this would play its
# sessions against the real coordination state of the machine.
if not (os.environ.get('ADF_SESSION_COORDINATION_STATE') and os.environ.get('ADF_LAUNCHER')
        and os.environ.get('UNREAL_TOOLBOX_TEST_COORD_SCRIPTS')):
    sys.exit('run this through tests/test_unreal_toolbox.py, which sets up the coordinator')

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, 'fake_build_runner.py')
TOOLBOX = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
COORD_PLUGIN = os.environ.get('UNREAL_TOOLBOX_TEST_COORD_SCRIPTS', '')
sys.path.insert(0, TOOLBOX)
sys.path.insert(0, COORD_PLUGIN)
import build as B  # noqa: E402
import coord as C  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


repo = tempfile.mkdtemp(prefix='trainrepo-')
subprocess.run(['git', 'init', '-q'], cwd=repo, check=True)
state_dir = C.coordination_root() / C.repo_key(repo)[0]

engine_root = os.path.join(repo, 'FakeEngine', 'Engine').replace('\\', '/')
os.makedirs(os.path.join(engine_root, 'Build'), exist_ok=True)
with open(os.path.join(engine_root, 'Build', 'Build.version'), 'w', encoding='utf-8') as f:
    json.dump({'MajorVersion': 5, 'MinorVersion': 8, 'BranchName': '++UE5+Release-5.8'}, f)
uproject = os.path.join(repo, 'Demo.uproject').replace('\\', '/')
open(uproject, 'w').write('{}')

RESULT_JSON = os.path.join(repo, 'Saved', 'UnrealToolbox', 'last-build.json')
MARKERS = os.path.join(repo, 'build-calls')


def build_count():
    return len(glob.glob(os.path.join(MARKERS, '*')))


def clear_builds():
    shutil.rmtree(MARKERS, ignore_errors=True)


def run_build(
    session: str,
    duration: float = 0.3,
    exit_code: int = 0,
    extra: tuple[str, ...] = (),
    results: dict | None = None,
    key: str | None = None,
    env_extra: dict[str, str] | None = None,
) -> subprocess.CompletedProcess:
    """Run build.py as one session with the compiler stubbed, optionally recording the outcome under key."""
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    env.update(env_extra or {})
    completed = subprocess.run(
        [sys.executable, RUNNER, repo, engine_root, uproject, str(duration), str(exit_code), *extra],
        capture_output=True, text=True, env=env,
    )
    if results is not None:
        results[key] = completed
    return completed


def coord(session, *args):
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    # A shared lease names its own key, and coord.py refuses --repo next to it.
    scope_args = (() if '--shared' in args else ('--repo', repo))
    return subprocess.run([sys.executable, os.path.join(COORD_PLUGIN, 'coord.py'), *args, *scope_args],
                          capture_output=True, text=True, env=env)


try:
    # --- a lone session: builds, leaves no lease behind -------------------
    clear_builds()
    result = run_build('solo')
    check('solo build exits 0', result.returncode, 0)
    payload = json.load(open(RESULT_JSON, encoding='utf-8'))
    check('result marked completed', payload['state'], 'completed')
    check('result records the coordination', payload['coordinated'], True)
    check('build lease released', (state_dir / 'leases' / 'build.json').exists(), False)
    check('exactly one build ran', build_count(), 1)
    # The control for the engine-wait case below: an uncontended build still records
    # when the compiler started, and that it waited for nothing.
    check('solo result has no engine wait', 'engine_wait' in payload, False)
    check('solo result records when the compiler started', bool(payload.get('build_started_at')), True)
    check('solo result waited for nothing', payload.get('engine_wait_seconds'), 0.0)

    # --- rider whose edits predate the running build adopts its result ----
    clear_builds()
    coord('rider', 'touch-edit')
    time.sleep(1.1)  # the rider's edit is now strictly older than the build below

    results = {}
    driver = threading.Thread(target=run_build, args=('driver',),
                              kwargs={'duration': 4.0, 'results': results, 'key': 'driver'})
    driver.start()
    time.sleep(1.2)  # let the driver take the lease and start building
    run_build('rider', duration=4.0, results=results, key='rider')
    driver.join()

    check('driver exited 0', results['driver'].returncode, 0)
    check('rider exited 0', results['rider'].returncode, 0)
    check('only the driver built', build_count(), 1)
    check('rider said it was riding along', 'Riding along' in results['rider'].stdout, True)
    check('rider reported an adopted result', 'adopted from the build already running'
          in results['rider'].stdout, True)
    check('lease released after the ride', (state_dir / 'leases' / 'build.json').exists(), False)
    # The control for the case below: nobody asked, so the end is not to be announced.
    check('a ride without --notify leaves notify false',
          json.load(open(RESULT_JSON, encoding='utf-8')).get('notify'), False)

    # --- a rider given --notify has the running build announce its end --------
    # The driver is an agent's build (no --notify) and the rider one a person started.
    # The rider adopts the driver's result instead of building, so the driver's record
    # is the one a display reads, and it has to say the end is to be announced.
    clear_builds()
    coord("notify-rider", "touch-edit")
    time.sleep(1.1)  # the rider's edit is now strictly older than the build below

    results = {}
    driver = threading.Thread(target=run_build, args=("notify-driver",),
                              kwargs={"duration": 4.0, "results": results, "key": "driver"})
    driver.start()
    time.sleep(1.2)  # let the driver take the lease and start building
    run_build("notify-rider", duration=4.0, extra=("--notify",), results=results, key="rider")
    driver.join()

    check("notify rider adopted the result", "adopted from the build already running" in results["rider"].stdout, True)
    check("notify rider said it asked", "announce its end" in results["rider"].stdout, True)
    check("only the driver built for the notify rider", build_count(), 1)
    notify_payload = json.load(open(RESULT_JSON, encoding="utf-8"))
    check("the driver's record was raised to notify", notify_payload.get("notify"), True)
    check("the notify request was spent",
          os.path.exists(os.path.join(repo, "Saved", "UnrealToolbox", B.NOTIFY_REQUEST_FILENAME)), False)

    # --- rider whose edits came after the build started builds again ------
    clear_builds()
    results = {}
    driver = threading.Thread(target=run_build, args=('driver2',),
                              kwargs={'duration': 3.0, 'results': results, 'key': 'driver'})
    driver.start()
    # Wait for the driver to be demonstrably building rather than guessing how
    # long its startup takes. The point of this case is an edit that lands after
    # the build started, and a fixed sleep only expresses that while startup
    # stays shorter than the sleep - add a pre-build check to build.py and the
    # ordering silently inverts, the rider adopts a build that predates its
    # edit, and the failure looks like a coordination bug.
    deadline = time.time() + 30
    while build_count() < 1 and time.time() < deadline:
        time.sleep(0.05)
    check('the driver reached its build before the rider edits', build_count(), 1)

    coord('rider2', 'touch-edit')  # edited *after* the running build started
    run_build('rider2', duration=0.3, results=results, key='rider')
    driver.join()
    # The edit lands in the same second the build started, which both stamps
    # record identically. That tie is the case that must fall to "not covered".
    check('late-editing rider built for itself', build_count(), 2)
    check('late rider exited 0', results['rider'].returncode, 0)

    # --- a differing build must not be adopted ----------------------------
    clear_builds()
    coord('rider3', 'touch-edit')
    time.sleep(1.1)
    results = {}
    driver = threading.Thread(target=run_build, args=('driver3',),
                              kwargs={'duration': 3.0, 'results': results, 'key': 'driver'})
    driver.start()
    time.sleep(1.0)
    run_build('rider3', duration=0.3, extra=('--clean-generated',), results=results, key='rider')
    driver.join()
    check('different parameters are not adopted', build_count(), 2)
    check('rider said why it did not join',
          'different parameters' in results['rider'].stdout, True)
    # Not joining must still mean not building over it: the rider's build starts
    # only once the driver's has finished.
    build_starts = sorted(float(os.path.basename(path).split('-', 1)[1])
                          for path in glob.glob(os.path.join(MARKERS, '*')))
    check('the differing build waited for the running one',
          len(build_starts) == 2 and build_starts[1] - build_starts[0] >= 2.9, True)

    # --- an engine window keeps the tree across its whole run ---------------
    # The window's driver holds the build lease under the window's own parameter
    # identity from collection until close, across its build and the test runs
    # after it. Any other build reads that as "different parameters" and waits;
    # one still waiting when it runs out of time stops, rather than building over
    # the window's binaries.
    clear_builds()
    window_purpose = 'engine window 5.7: one UE 5.7 build, then each requester\'s tests'
    coord('window-driver', 'acquire', 'build', '--ttl', '600', '--purpose', window_purpose,
          '--params-hash', C.WINDOW_PARAMS_HASH_PREFIX + '5.7')
    result = run_build('outsider', env_extra={'FAKE_RIDER_TIMEOUT': '1'})
    check('a build that outwaits its patience stops', result.returncode, 1)
    check('it built nothing', build_count(), 0)
    check('it says it did not build over the tree', 'not building over it' in result.stderr, True)
    check('it says what holds the tree', 'engine window 5.7' in result.stdout, True)

    results = {}
    outsider = threading.Thread(target=run_build, args=('outsider',),
                                kwargs={'results': results, 'key': 'outsider'})
    outsider.start()
    time.sleep(1.5)
    check('nothing builds while the window holds the tree', build_count(), 0)
    coord('window-driver', 'release', 'build')
    outsider.join()
    check('the waiting build runs once the window closes', results['outsider'].returncode, 0)
    check('exactly one build ran after the window', build_count(), 1)

    # --- failure propagates, and frees the lease --------------------------
    clear_builds()
    result = run_build('solo', exit_code=6)
    check('failed build propagates its exit code', result.returncode, 6)
    payload = json.load(open(RESULT_JSON, encoding='utf-8'))
    check('failed result says so', payload['succeeded'], False)
    check('lease released after failure', (state_dir / 'leases' / 'build.json').exists(), False)

    # --- a window the session opened itself survives the build ------------
    # A session that keeps the tree across several builds (one engine, then the
    # other) takes both leases first. The build must hand them back with their
    # original expiry instead of releasing them, or the window closes after the
    # first build. The solo case above is the control: no lease beforehand, so
    # the build releases what it took.
    clear_builds()
    window_ttl_seconds = 7200
    coord('window', 'acquire', 'build', '--ttl', str(window_ttl_seconds))
    coord('window', 'acquire', 'engine-build', '--shared', engine_root, '--ttl', str(window_ttl_seconds))
    result = run_build('window')
    check('build inside a window exits 0', result.returncode, 0)
    for label, resource_args in (
        ('repo', ('build',)),
        ('engine', ('engine-build', '--shared', engine_root)),
    ):
        inspected = coord('window', 'inspect', *resource_args)
        window_lease = json.loads(inspected.stdout)
        check(f'{label} window lease still held', window_lease.get('held'), True)
        check(f'{label} window lease still the session\'s', window_lease.get('is_mine'), True)
        expiry = B.parse_moment(window_lease.get('expires_at'))
        remaining_seconds = (
            -1 if expiry is None
            else (expiry - B.datetime.now().astimezone()).total_seconds()
        )
        # The build's own TTL is twenty minutes, so anything past an hour can only
        # be the window's expiry put back.
        check(f'{label} window lease keeps its original expiry', remaining_seconds > 3600, True)
        coord('window', 'release', *resource_args)

    # --- a build waiting for the engine says so in its record --------------
    # Another project's build holds the engine. The waiter's record has to say it
    # is waiting, for whom and until when, and keep saying it, or a reader sees a
    # running build whose log never grows and calls it stalled.
    clear_builds()
    shutil.rmtree(os.path.join(repo, 'records-at-build'), ignore_errors=True)
    holder_project = tempfile.mkdtemp(prefix='holderproj-').replace('\\', '/')
    holder_progress_dir = os.path.join(holder_project, 'Saved', 'UnrealToolbox')
    os.makedirs(holder_progress_dir)
    with open(os.path.join(holder_progress_dir, 'build-progress.json'), 'w', encoding='utf-8') as progress_file:
        json.dump({'schema': 1, 'done': 12, 'total': 519, 'action': 'Compile [x64] Foo.cpp',
                   'updated_at': '2026-10-13T01:20:00+09:00'}, progress_file)
    holder_acquire = coord('engine-holder', 'acquire', 'engine-build', '--shared', engine_root,
                           '--ttl', '600', '--purpose', 'UnrealBuildTool (OtherProject)',
                           '--project-root', holder_project)
    check('the other project took the engine', holder_acquire.returncode, 0)

    def read_record() -> dict | None:
        try:
            with open(RESULT_JSON, encoding='utf-8') as handle:
                return json.load(handle)
        except (OSError, ValueError):
            return None

    def wait_for_record(predicate: Callable[[dict], bool], timeout_seconds: float = 15) -> dict | None:
        deadline = time.time() + timeout_seconds
        while time.time() < deadline:
            record = read_record()
            if record is not None and predicate(record):
                return record
            time.sleep(0.05)
        return None

    results = {}
    waiter = threading.Thread(target=run_build, args=('engine-waiter',),
                              kwargs={'results': results, 'key': 'waiter'})
    waiter.start()
    first = wait_for_record(lambda record: record.get('state') == 'running' and 'engine_wait' in record)
    # The waiter was already waiting when its record appeared, so its own measure of
    # the wait cannot come out shorter than what is measured from here to the release.
    wait_seen_at = time.monotonic()
    check('the waiting record says it is waiting', first is not None, True)
    first_wait = (first or {}).get('engine_wait') or {}
    check('the wait names the holder', first_wait.get('holder'), 'engine-holder')
    check('the wait carries the holder\'s purpose', first_wait.get('holder_purpose'), 'UnrealBuildTool (OtherProject)')
    check('the wait carries the holder\'s lease expiry', bool(first_wait.get('holder_expires_at')), True)
    check('the wait carries the holder\'s project', first_wait.get('holder_project_root'), holder_project)
    check('the wait carries the holder\'s progress',
          ((first_wait.get('holder_progress') or {}).get('done'),
           (first_wait.get('holder_progress') or {}).get('total')), (12, 519))
    check('the wait says how often it is rewritten', first_wait.get('heartbeat_seconds'), 0.3)
    check('nothing is marked as having started compiling yet', 'build_started_at' in (first or {}), False)

    # Timestamps are whole seconds, so a moving heartbeat takes at least one to show.
    second = wait_for_record(lambda record: (record.get('engine_wait') or {}).get('updated_at')
                             not in (None, first_wait.get('updated_at')))
    check('the heartbeat moves while waiting', second is not None, True)
    check('the wait keeps its start', ((second or {}).get('engine_wait') or {}).get('since'),
          first_wait.get('since'))
    check('no build ran while the engine was taken', build_count(), 0)

    seen_waiting_seconds = time.monotonic() - wait_seen_at
    coord('engine-holder', 'release', 'engine-build', '--shared', engine_root)
    waiter.join()
    check('the waiter built once the engine was free', results['waiter'].returncode, 0)
    check('exactly one build ran after the wait', build_count(), 1)

    snapshots = glob.glob(os.path.join(repo, 'records-at-build', '*.json'))
    at_build = (json.load(open(snapshots[0], encoding='utf-8')) if snapshots else {})
    check('the record shown during the build drops the wait', 'engine_wait' in at_build, False)
    check('the record shown during the build says when compiling started',
          bool(at_build.get('build_started_at')), True)
    check('that record still says running', at_build.get('state'), 'running')

    final = read_record() or {}
    check('the completed record drops the wait', 'engine_wait' in final, False)
    check('the completed record keeps when compiling started',
          final.get('build_started_at'), at_build.get('build_started_at'))
    check('compiling started after the script did',
          B.parse_moment(final.get('build_started_at')) >= B.parse_moment(final.get('started_at')), True)
    # Compared with the wait this test saw, not with a fixed length: how long the
    # heartbeat takes to show depends on where in a second the wait began. The
    # record is rounded to a tenth of a second, hence the allowance.
    recorded_wait_seconds = final.get('engine_wait_seconds') or 0
    check('the completed record says how long it waited',
          recorded_wait_seconds > 0 and recorded_wait_seconds >= seen_waiting_seconds - 0.1, True)
    shutil.rmtree(holder_project, ignore_errors=True)

    # --- the wait block on its own -----------------------------------------
    # A holder that recorded no project (an older build.py, or a lease taken by
    # hand) is reported without progress instead of with a guessed one.
    bare = B.describe_engine_wait('2026-10-13T01:15:00+09:00', '2026-10-13T01:16:00+09:00',
                                  {'holder': 'h', 'purpose': 'p', 'expires_at': 'e'})
    check('a holder without a project has no project', bare['holder_project_root'], None)
    check('a holder without a project has no progress', bare['holder_progress'], None)
    unknown = B.describe_engine_wait('2026-10-13T01:15:00+09:00', '2026-10-13T01:16:00+09:00', None)
    check('an unreadable holder still yields a wait with its times',
          (unknown['since'], unknown['holder']), ('2026-10-13T01:15:00+09:00', None))
    check('a project with no progress file has no progress',
          B.read_holder_progress(tempfile.gettempdir().replace('\\', '/') + '/no-such-project'), None)

    # --- params hash ------------------------------------------------------
    hash_a = B.build_params_hash('DemoEditor', 'Win64', 'Development', engine_root, [])
    hash_b = B.build_params_hash('DemoEditor', 'Win64', 'Development', engine_root, ['--clean-generated'])
    hash_c = B.build_params_hash('DemoEditor', 'Win64', 'Development', '/other/Engine', [])
    check('params hash is stable', hash_a,
          B.build_params_hash('DemoEditor', 'Win64', 'Development', engine_root, []))
    check('flags change the hash', hash_a != hash_b, True)
    check('engine changes the hash', hash_a != hash_c, True)

    # --- timestamps from different offsets compare as instants ------------
    # I-3 is about the parsing: two spellings of one instant must compare as
    # that instant and not as strings. Assert that where it happens, rather than
    # through started_after, whose answer on a tie is a separate decision that
    # would otherwise silently redefine what this case is testing.
    check('utc and local spellings are one instant',
          B.parse_moment('2026-08-20T01:00:00+09:00')
          == B.parse_moment('2026-08-19T16:00:00+00:00'), True)
    # Both stamps are truncated to the second, so a tie means "indistinguishable",
    # not "simultaneous". It falls to not-covered: one wasted build beats
    # reporting a success for a build that never saw the edit.
    check('a tie falls to not-covered',
          B.started_after('2026-08-20T01:00:00+09:00', '2026-08-19T16:00:00+00:00'), False)
    check('a build one second later is covered, across offsets',
          B.started_after('2026-08-20T01:00:01+09:00', '2026-08-19T16:00:00+00:00'), True)
    check('an earlier build is rejected',
          B.started_after('2026-08-20T00:59:00+09:00', '2026-08-19T16:00:00+00:00'), False)
    check('an unparseable moment is treated as not covered',
          B.started_after('2026-08-20T01:00:00+09:00', 'nonsense'), False)
finally:
    shutil.rmtree(repo, ignore_errors=True)
    shutil.rmtree(state_dir, ignore_errors=True)
    # build.py also takes a lease on the engine installation, which is keyed
    # outside this repository's state and so is not covered by the line above.
    shutil.rmtree(C.coordination_root() / (C.SHARED_KEY_PREFIX + C.repo_key(engine_root)[0]),
                  ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
