"""
Cross-session coordination in automation_test.py: it shares build.py's "build"
lease so that a headless test run and a build cannot hold the same DLLs at once
(see automation_test.py's module docstring and acquire_build_lease()).

Running the whole script end-to-end needs a real UnrealEditor-Cmd, which is not
available here, so this exercises acquire_build_lease() directly against a real
coord.py - the same approach editor_gate_scenario.py takes for build.py's own gate.
"""
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time

# The state directory is the caller's to choose. Without one this would play its
# sessions against the real coordination state of the machine.
if not (os.environ.get('ADF_SESSION_COORDINATION_STATE') and os.environ.get('ADF_LAUNCHER')
        and os.environ.get('UNREAL_TOOLBOX_TEST_COORD_SCRIPTS')):
    sys.exit('run this through tests/test_unreal_toolbox.py, which sets up the coordinator')

TOOLBOX = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
COORD_PLUGIN = os.environ.get('UNREAL_TOOLBOX_TEST_COORD_SCRIPTS', '')
sys.path.insert(0, TOOLBOX)
sys.path.insert(0, COORD_PLUGIN)
import automation_test as A  # noqa: E402
import coord as C  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def coord_as(session, *args):
    """Run coord.py as a separate session, the way a concurrent build would."""
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    return subprocess.run(
        [sys.executable, os.path.join(COORD_PLUGIN, 'coord.py'), *args, '--repo', repo],
        env=env, capture_output=True, text=True,
    )


repo = tempfile.mkdtemp(prefix='testlease-')
subprocess.run(['git', 'init', '-q'], cwd=repo, check=True)
state_dir = C.coordination_root() / C.repo_key(repo)[0]

# automation_test.py's run_coord() lets coord.py resolve the repository from the
# CWD, exactly as build.py's does - so every direct call below runs from inside
# the temp repo.
original_cwd = os.getcwd()
real_wait_timeout = A.LEASE_WAIT_TIMEOUT_SECONDS
real_wait_poll = A.LEASE_WAIT_POLL_SECONDS
real_session = A.SESSION_IDENTITY
real_launcher = os.environ[A.pack_calls.LAUNCHER_VARIABLE]

try:
    os.chdir(repo)
    A.SESSION_IDENTITY = 'test-runner'
    A.LEASE_WAIT_TIMEOUT_SECONDS = 2
    A.LEASE_WAIT_POLL_SECONDS = 0.1

    # --- nobody holds the lease: acquires immediately -----------------------
    held = A.acquire_build_lease('automation test: Smoke')
    check('acquires when free', held, True)
    A.run_coord('release', 'build')
    check('lease released', (state_dir / 'leases' / 'build.json').exists(), False)

    # --- a build holds the lease: waits, then acquires once it is freed -----
    coord_as('a-build', 'acquire', 'build', '--ttl', '60', '--purpose', 'editor target')

    def release_soon():
        time.sleep(0.5)
        coord_as('a-build', 'release', 'build')

    releaser = threading.Thread(target=release_soon)
    releaser.start()
    started = time.monotonic()
    held = A.acquire_build_lease('automation test: Smoke')
    elapsed = time.monotonic() - started
    releaser.join()
    check('waits for the build then acquires', held, True)
    check('actually waited rather than acquiring immediately', elapsed >= 0.3, True)
    A.run_coord('release', 'build')

    # --- a build never frees the lease: gives up with a visible error -------
    coord_as('a-build', 'acquire', 'build', '--ttl', '600', '--purpose', 'editor target')
    exited = None
    try:
        A.acquire_build_lease('automation test: Smoke')
    except SystemExit as stop:
        exited = stop.code
    check('gives up with a non-zero exit when the wait times out', exited, 1)
    coord_as('a-build', 'release', 'build')

    # --- a lease the session held beforehand is handed back, not released ----
    # An engine window's driver runs each requester's tests under the lease it took
    # for the whole window. Releasing it after the first run would let a waiting
    # build take the tree in the middle of the window.
    check('no lease beforehand is reported as none', A.build_lease_held_beforehand(), None)
    A.run_coord('acquire', 'build', '--ttl', '7200', '--purpose', 'engine window 5.7')
    expiry_before_run = A.build_lease_held_beforehand()
    check('a lease held beforehand is found', bool(expiry_before_run), True)
    check('the run acquires on it', A.acquire_build_lease('automation test: Smoke'), True)
    A.run_coord('renew', 'build', '--ttl', '60')  # what the run's own renewals leave behind
    A.hand_back_build_lease(expiry_before_run)
    window_lease = C.Coordinator(repo, session='test-runner').read_lease('build') or {}
    check('the window keeps the tree after the run', window_lease.get('holder'), 'test-runner')
    # Expiries are whole seconds, and putting one back goes through a TTL counted
    # from now, so the restored one may land a second early.
    restored_expiry = C.parse_iso(window_lease.get('expires_at'))
    original_expiry = C.parse_iso(expiry_before_run)
    check('with its original expiry',
          (restored_expiry is not None and original_expiry is not None and
           abs((restored_expiry - original_expiry).total_seconds()) <= 2), True)
    A.hand_back_build_lease('2000-01-01T00:00:00+00:00')
    check('a lease whose expiry passed during the run is released',
          (state_dir / 'leases' / 'build.json').exists(), False)

    # --- coordination unavailable: fails open, no lease held -----------------
    # A run that was not started through the launcher has no way to the coordinator.
    del os.environ[A.pack_calls.LAUNCHER_VARIABLE]
    held = A.acquire_build_lease('automation test: Smoke')
    check('fails open when the coordinator cannot be reached', held, False)
    os.environ[A.pack_calls.LAUNCHER_VARIABLE] = real_launcher
finally:
    os.chdir(original_cwd)
    A.LEASE_WAIT_TIMEOUT_SECONDS = real_wait_timeout
    A.LEASE_WAIT_POLL_SECONDS = real_wait_poll
    A.SESSION_IDENTITY = real_session
    os.environ[A.pack_calls.LAUNCHER_VARIABLE] = real_launcher
    shutil.rmtree(repo, ignore_errors=True)
    shutil.rmtree(state_dir, ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
