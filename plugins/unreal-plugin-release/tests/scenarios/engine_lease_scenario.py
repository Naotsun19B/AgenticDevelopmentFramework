"""
The engine build lease in build_plugin.py. Run through tests/test_release_environment.py.

This script used to take no lease at all, which is how a build.py build ended up
stalled for 53 minutes behind a plugin build - RunUAT holds UnrealBuildTool's
mutex whether or not anybody is coordinating. The lease is keyed on the engine
root because that is what the mutex is keyed on.

The real build is never run here: what is being checked is that the lease is
taken, renewed, released on every exit path, and keyed so that two projects on
one engine collide while two engines do not.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

# The state directory is the caller's to choose. Without one this would play its
# sessions against the real coordination state of the machine.
if not (os.environ.get('ADF_SESSION_COORDINATION_STATE') and os.environ.get('ADF_LAUNCHER')
        and os.environ.get('UNREAL_PLUGIN_RELEASE_TEST_COORD_SCRIPTS')):
    sys.exit('run this through tests/test_release_environment.py, which sets up the coordinator')

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, '..', '..', 'scripts')
COORD_DIR = os.environ['UNREAL_PLUGIN_RELEASE_TEST_COORD_SCRIPTS']
sys.path.insert(0, SCRIPTS)
sys.path.insert(0, COORD_DIR)
import build_plugin as B  # noqa: E402
import coord as C  # noqa: E402

failures = []

# The name under which a project build takes the lease on an engine. It is written out
# here, not read from the script under test: the two packs do not import each other, so
# a name that drifts apart in one of them would otherwise go unnoticed, and a plugin
# build and a project build would stop seeing each other.
PROJECT_BUILD_ENGINE_LEASE = 'engine-build'


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}'
          + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def state_dir(engine):
    return C.coordination_root() / (C.SHARED_KEY_PREFIX + C.repo_key(engine)[0])


def lease_of(engine):
    path = state_dir(engine) / 'leases' / (PROJECT_BUILD_ENGINE_LEASE + '.json')
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception:
        return {}


def holder_of(engine):
    return lease_of(engine).get('holder')


def coord_elsewhere(engine, session, *arguments):
    """Run the coordinator from a separate process, as the named session would."""
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    return subprocess.run(
        [sys.executable, os.path.join(COORD_DIR, 'coord.py'),
         '--session-id', session, *arguments, '--shared', engine],
        capture_output=True, text=True, env=env).returncode


def acquire_elsewhere(engine, session):
    """Take the same lease from a separate process, as another session would."""
    return coord_elsewhere(engine, session, 'acquire', PROJECT_BUILD_ENGINE_LEASE, '--ttl', '300')


engine_a = tempfile.mkdtemp(prefix='engine-a-')
engine_b = tempfile.mkdtemp(prefix='engine-b-')
try:
    check('the script can reach the coordinator', B.coordination_available(), True)
    check('its identity is the one the session environment names', B.SESSION_IDENTITY, 'release-session')

    check('the lease has the name a project build takes it under',
          B.ENGINE_LEASE_RESOURCE, PROJECT_BUILD_ENGINE_LEASE)

    # --- the happy path: taken while building, gone afterwards ------------
    with B.engine_build_lease(engine_a) as held:
        check('the lease is taken', held, True)
        check('and this process is the holder', holder_of(engine_a), B.SESSION_IDENTITY)
        check('another session on the same engine is refused',
              acquire_elsewhere(engine_a, 'other-session'), 3)
        check('another session on a different engine is not',
              acquire_elsewhere(engine_b, 'other-session'), 0)
    check('the lease is released when the build ends', holder_of(engine_a), None)

    # --- a failed build must not keep the engine ---------------------------
    try:
        with B.engine_build_lease(engine_a):
            raise RuntimeError('the build blew up')
    except RuntimeError:
        pass
    check('a build that raises still releases', holder_of(engine_a), None)

    # --- the pid recorded has to be this process, not coord.py's -----------
    with B.engine_build_lease(engine_a):
        lease = lease_of(engine_a)
        # coord.py exits in milliseconds; recording its pid would mark the lease
        # dead immediately on any platform where liveness can be established.
        check('the lease names this process', lease.get('pid'), os.getpid())
        check('and carries a purpose naming the engine',
              os.path.basename(engine_a) in (lease.get('purpose') or ''), True)

    # --- a lease the session held before the build outlives the build ------
    # A session that keeps the engine to itself across several builds takes the lease
    # itself. The build must neither end that hold nor shorten or stretch it.
    check('the session takes the engine itself before building',
          coord_elsewhere(engine_a, B.SESSION_IDENTITY, 'acquire', PROJECT_BUILD_ENGINE_LEASE,
                          '--ttl', '7200'), 0)
    expiry_before = C.parse_iso(lease_of(engine_a).get('expires_at'))
    with B.engine_build_lease(engine_a) as held:
        check('the build goes ahead on the lease of its own session', held, True)
    check('the session still holds the engine after the build', holder_of(engine_a), B.SESSION_IDENTITY)
    expiry_after = C.parse_iso(lease_of(engine_a).get('expires_at'))
    drift_seconds = abs((expiry_after - expiry_before).total_seconds())
    # The build's own acquire moved the expiry to 30 minutes; anything near that means
    # the original two hours were not put back.
    check('with the expiry it had before the build', drift_seconds <= 5, True)
    check('and the session can let go of it',
          coord_elsewhere(engine_a, B.SESSION_IDENTITY, 'release', PROJECT_BUILD_ENGINE_LEASE), 0)
    check('after which the engine is free', holder_of(engine_a), None)

    # --- no coordinator: build anyway, do not refuse -----------------------
    # A build that was not started through the launcher has no way to the coordinator.
    real_launcher = os.environ.pop(B.pack_calls.LAUNCHER_VARIABLE)
    try:
        with B.engine_build_lease(engine_a) as held:
            check('a missing coordinator does not stop the build', held, False)
    finally:
        os.environ[B.pack_calls.LAUNCHER_VARIABLE] = real_launcher

    # --- no engine root resolved: same rule, build rather than refuse ------
    with B.engine_build_lease('') as held:
        check('an unresolved engine root does not stop the build', held, False)
finally:
    shutil.rmtree(engine_a, ignore_errors=True)
    shutil.rmtree(engine_b, ignore_errors=True)
    for engine in (engine_a, engine_b):
        shutil.rmtree(state_dir(engine), ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
