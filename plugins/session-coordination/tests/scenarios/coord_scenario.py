"""Behavioural tests for coord.py. Uses a throwaway git repo and fake session ids."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable

# The scenario acquires real leases. It only runs where the caller has pointed the state at a
# directory of its own and named the variables that stand in for an agent's session.
if not os.environ.get('ADF_SESSION_COORDINATION_STATE'):
    sys.exit('run this scenario through tests/test_session_coordination.py')

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
COORD = os.path.join(SCRIPTS, 'coord.py')
sys.path.insert(0, SCRIPTS)
import coord as C  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def run(repo, session, *args, env_extra=None):
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        [sys.executable, COORD, *args, '--repo', repo],
        capture_output=True, text=True, env=env,
    )


repo = tempfile.mkdtemp(prefix='coordtest-')
subprocess.run(['git', 'init', '-q'], cwd=repo, check=True)
state_dir = C.coordination_root() / C.repo_key(repo)[0]

try:
    # --- basic acquire / contend / release -------------------------------
    r = run(repo, 'alpha', 'acquire', 'build', '--ttl', '300', '--purpose', 'editor target')
    check('alpha acquires build', r.returncode, 0)

    r = run(repo, 'beta', 'acquire', 'build', '--ttl', '300')
    check('beta blocked', r.returncode, 3)
    check('beta told the holder', 'alpha' in r.stderr, True)

    r = run(repo, 'alpha', 'acquire', 'build', '--ttl', '300')
    check('alpha re-entrant', r.returncode, 0)

    r = run(repo, 'beta', 'release', 'build')
    check('beta cannot release foreign lease', 'not released' in r.stdout, True)

    r = run(repo, 'alpha', 'release', 'build')
    check('alpha releases', r.returncode, 0)

    r = run(repo, 'beta', 'acquire', 'build', '--ttl', '300')
    check('beta acquires after release', r.returncode, 0)
    run(repo, 'beta', 'release', 'build')

    # --- the holder's project is on the lease ----------------------------
    # A blocked caller reads it to find what the holder is doing; a lease taken
    # without it says so with an empty value rather than a missing key.
    run(repo, 'alpha', 'acquire', 'build', '--ttl', '300', '--project-root', 'F:/Projects/Other')
    inspected = json.loads(run(repo, 'beta', 'inspect', 'build').stdout)
    check('inspect shows the holder\'s project', inspected.get('project_root'), 'F:/Projects/Other')
    run(repo, 'alpha', 'release', 'build')
    run(repo, 'alpha', 'acquire', 'build', '--ttl', '300')
    inspected = json.loads(run(repo, 'beta', 'inspect', 'build').stdout)
    check('a lease without a project records an empty one', inspected.get('project_root'), '')
    run(repo, 'alpha', 'release', 'build')

    # --- expiry / eviction ----------------------------------------------
    r = run(repo, 'gamma', 'acquire', 'index', '--ttl', '-5')
    check('gamma takes an already-expired lease', r.returncode, 0)
    r = run(repo, 'delta', 'acquire', 'index', '--ttl', '300')
    check('delta evicts the expired lease', r.returncode, 0)
    lease = json.loads((state_dir / 'leases' / 'index.json').read_text(encoding='utf-8'))
    check('delta is the holder', lease['holder'], 'delta')
    graveyard = list((state_dir / 'leases' / 'graveyard').glob('*.json'))
    check('evicted lease went to the graveyard', len(graveyard) >= 1, True)
    run(repo, 'delta', 'release', 'index')

    # --- concurrent acquire: exactly one winner --------------------------
    def attempt(n):
        return run(repo, f'racer{n}', 'acquire', 'race', '--ttl', '300').returncode

    with ThreadPoolExecutor(max_workers=8) as pool:
        codes = list(pool.map(attempt, range(8)))
    check('exactly one winner among 8 racers', codes.count(0), 1)
    check('the other seven were told to wait', codes.count(3), 7)

    # --- presence --------------------------------------------------------
    r = run(repo, 'alpha', 'sessions')
    sessions = json.loads(r.stdout)
    check('presence recorded for every acting session', len(sessions) >= 4, True)

    r = run(repo, 'alpha', 'touch-edit')
    check('touch-edit succeeds', r.returncode, 0)
    record = json.loads((state_dir / 'sessions' / 'alpha.json').read_text(encoding='utf-8'))
    check('touch-edit stamped last_edit', record.get('last_edit') is not None, True)

    # --- status / doctor / inspect ---------------------------------------
    r = run(repo, 'alpha', 'status')
    check('status runs', r.returncode, 0)
    check('status names the other sessions', 'live session' in r.stdout, True)

    r = run(repo, 'alpha', 'doctor')
    check('doctor runs', r.returncode, 0)
    check('doctor counts events', 'events recorded' in r.stdout, True)

    r = run(repo, 'alpha', 'inspect', 'build')
    check('inspect on a free resource', json.loads(r.stdout)['held'], False)

    # --- fail-open -------------------------------------------------------
    outside = tempfile.mkdtemp(prefix='notarepo-')
    try:
        r = subprocess.run([sys.executable, COORD, 'acquire', 'build', '--repo', outside],
                           capture_output=True, text=True, cwd=outside)
        check('non-repo fails open (exit 0)', r.returncode, 0)
        check('non-repo says so on stderr', 'coordination unavailable' in r.stderr, True)
    finally:
        shutil.rmtree(outside, ignore_errors=True)

    # --- session id fallback ---------------------------------------------
    env = dict(os.environ)
    env.pop('TEST_SESSION_ID', None)
    env['TEST_SESSION_PID'] = '4242'
    r = subprocess.run([sys.executable, COORD, 'acquire', 'fallback', '--repo', repo, '--ttl', '60'],
                       capture_output=True, text=True, env=env)
    check('falls back to TEST_SESSION_PID', r.returncode, 0)
    lease = json.loads((state_dir / 'leases' / 'fallback.json').read_text(encoding='utf-8'))
    check('holder is the pid fallback', lease['holder'], '4242')

    # --- identity must survive the gap between two invocations -------------
    # Regression: a caller with no session environment used to get a
    # clock-derived identity, recomputed per coord.py process. Acquire and
    # release then disagreed about who the holder was, the release was refused
    # as foreign, and the lease sat there until its TTL ran out.
    bare = dict(os.environ)
    bare.pop('TEST_SESSION_ID', None)
    bare.pop('TEST_SESSION_PID', None)

    def bare_run(*args):
        return subprocess.run([sys.executable, COORD, *args, '--repo', repo],
                              capture_output=True, text=True, env=bare)

    # The fallback is clock-derived at second resolution, so two calls in the
    # same second agree by luck and two calls a second apart do not. A real
    # build releases minutes after it acquired, so it always lands on the
    # unlucky side. Drive the clock directly rather than racing it.
    real_time = C.time.time
    saved_env = {k: os.environ.pop(k, None) for k in ('TEST_SESSION_ID', 'TEST_SESSION_PID')}
    try:
        C.time.time = lambda: 1000.0
        first = C.session_id()
        C.time.time = lambda: 1090.0
        second = C.session_id()
        check('no session env: identity drifts with the clock', first == second, False)
        check('--session-id: identity does not', C.session_id('fixed'), first and 'fixed')
        C.time.time = lambda: 1000.0
        check('--session-id: same answer at any time', C.session_id('fixed'), 'fixed')
    finally:
        C.time.time = real_time
        for key, value in saved_env.items():
            if value is not None:
                os.environ[key] = value

    r = bare_run('--session-id', 'stable-caller', 'acquire', 'pinned', '--ttl', '300')
    check('--session-id: acquires', r.returncode, 0)
    lease = json.loads((state_dir / 'leases' / 'pinned.json').read_text(encoding='utf-8'))
    check('--session-id: named caller is the holder', lease['holder'], 'stable-caller')

    r = bare_run('--session-id', 'stable-caller', 'release', 'pinned')
    check('--session-id: releases across invocations', 'not released' in r.stdout, False)
    check('--session-id: lease file is gone', (state_dir / 'leases' / 'pinned.json').exists(), False)

    r = bare_run('--session-id', 'stable-caller', 'acquire', 'pinned', '--ttl', '300')
    check('--session-id: resource is free again', r.returncode, 0)
    r = bare_run('--session-id', 'other-caller', 'release', 'pinned')
    check('--session-id: still refuses a foreign release', 'not released' in r.stdout, True)
    bare_run('--session-id', 'stable-caller', 'release', 'pinned')

    # An explicit id outranks the environment: build.py passes its own identity
    # even when it inherited a session variable, so the two must not disagree.
    r = run(repo, 'alpha', '--session-id', 'explicit-wins', 'acquire', 'precedence', '--ttl', '300')
    lease = json.loads((state_dir / 'leases' / 'precedence.json').read_text(encoding='utf-8'))
    check('--session-id outranks the environment', lease['holder'], 'explicit-wins')
    run(repo, 'alpha', '--session-id', 'explicit-wins', 'release', 'precedence')

    # --- an unverifiable TEST_SESSION_PID must not expire the lease it takes -----
    # Regression: TEST_SESSION_PID names a process in the host's namespace. Where this
    # interpreter cannot signal it, is_pid_alive() says "dead", and because a
    # dead pid alone settles lease_is_expired(), every lease taken through the
    # env fallback was expired the instant it was written - the git index lease
    # excluded nobody.
    # "Could not open" is not "not running". On Windows os.kill(pid, 0) failed
    # with winerror 87 for a live process and an absent one alike, so it could
    # prove nothing and every stale lease looked held. The process is now asked
    # of the system: only "no such process" (87 from OpenProcess) and an exit
    # code other than still-active are dead. A refused open, an unknown error
    # and a failure to ask stay alive - a false "dead" is the direction that
    # hands one resource to two sessions.
    finished = subprocess.Popen([sys.executable, '-c', 'pass'])
    finished.wait()
    check('this process is alive', C.is_pid_alive(os.getpid()), True)
    # Not a child of this process: os.kill(pid, 0) only ever told those apart.
    check('the process that started this one is alive', C.is_pid_alive(os.getppid()), True)
    check('a process that has exited is dead', C.is_pid_alive(finished.pid), False)
    check('a pid that is not a pid is left to the TTL', C.is_pid_alive(None), True)

    if os.name == 'nt':
        real_query = C.query_windows_process

        def answer_with(open_error: int, exit_code: int | None) -> Callable[[int], tuple[int, int | None]]:
            """Return a stand-in for the system query that always gives this answer."""
            return lambda _pid: (open_error, exit_code)

        def fail_to_ask(_pid: int) -> tuple[int, int | None]:
            """Stand in for a system query that fails before it gets an answer."""
            raise OSError('the system could not be asked')

        windows_answers = (
            ('no process has the pid (87)', answer_with(C.WINDOWS_ERROR_INVALID_PARAMETER, None), False),
            ('a process that may not be opened (5) is alive', answer_with(C.WINDOWS_ERROR_ACCESS_DENIED, None), True),
            ('an unknown open error is alive', answer_with(6, None), True),
            ('a still-active exit code is alive', answer_with(0, C.WINDOWS_STILL_ACTIVE), True),
            ('an exit code is dead', answer_with(0, 1), False),
            ('an exit code Windows would not tell is alive', answer_with(0, None), True),
            ('a failure to ask is alive', fail_to_ask, True),
        )
        try:
            for label, query, expected in windows_answers:
                C.query_windows_process = query
                check(f'windows: {label}', C.is_pid_alive(4242), expected)
        finally:
            C.query_windows_process = real_query
    else:
        real_kill = os.kill

        def refuse(_pid: int, _signal: int) -> None:
            """Stand in for os.kill on a process another user owns."""
            raise PermissionError('owned by somebody else')

        try:
            C.os.kill = refuse
            check('a pid that cannot be signalled is not called dead', C.is_pid_alive(4242), True)
        finally:
            C.os.kill = real_kill

    dead = dict(os.environ)
    dead.pop('TEST_SESSION_ID', None)
    dead['TEST_SESSION_PID'] = '999999'

    def dead_run(*args):
        return subprocess.run([sys.executable, COORD, *args, '--repo', repo],
                              capture_output=True, text=True, env=dead)

    r = dead_run('--session-id', 'envpid', 'acquire', 'gate', '--ttl', '300')
    check('unverifiable pid: acquires', r.returncode, 0)
    lease = json.loads(dead_run('--session-id', 'envpid', 'inspect', 'gate').stdout)
    # A pid no process has is not recorded, so the TTL alone decides. What the
    # lease must never do is expire the moment it is written.
    check('unverifiable pid: lease is actually held', lease['held'], True)
    check('unverifiable pid: a pid no process has is not recorded', lease.get('pid'), None)

    r = dead_run('--session-id', 'intruder', 'acquire', 'gate', '--ttl', '300')
    check('unverifiable pid: the lease still excludes others', r.returncode, 3)
    dead_run('--session-id', 'envpid', 'release', 'gate')

    # A pid this process *can* see is still recorded, so a crashed holder is
    # still released early rather than waiting out its TTL.
    live = dict(os.environ)
    live.pop('TEST_SESSION_ID', None)
    live['TEST_SESSION_PID'] = str(os.getpid())
    r = subprocess.run([sys.executable, COORD, '--session-id', 'livepid',
                        'acquire', 'gate', '--ttl', '300', '--repo', repo],
                       capture_output=True, text=True, env=live)
    lease = json.loads(subprocess.run(
        [sys.executable, COORD, '--session-id', 'livepid', 'inspect', 'gate', '--repo', repo],
        capture_output=True, text=True, env=live).stdout)
    check('verifiable pid: is still recorded', lease.get('pid'), os.getpid())
    subprocess.run([sys.executable, COORD, '--session-id', 'livepid', 'release', 'gate',
                    '--repo', repo], capture_output=True, text=True, env=live)

    # --- eviction is serialised, and a bad move does not clobber -----------
    # Q8: two sessions could both come away holding one lease. Re-checking the
    # lease and renaming it are separate steps, so a second evictor could rename
    # away the live lease that the first had just put there, and the restore -
    # an unconditional os.replace - could then overwrite a third session's claim
    # on the path that the rename had left free.
    coordinator = C.Coordinator(repo, session='evictor')
    coordinator.ensure_directories()
    lease_path = coordinator.lease_path('evictable')
    marker = Path(str(lease_path) + C.EVICTION_RIGHT_SUFFIX)

    run(repo, 'zombie', 'acquire', 'evictable', '--ttl', '-30')
    zombie = coordinator.read_lease('evictable')
    check('a zombie lease is there to evict', zombie.get('holder'), 'zombie')

    marker.write_text('held by somebody else', encoding='utf-8')
    check('eviction declines while another session holds the right',
          coordinator.evict_expired_lease(lease_path, C.Coordinator.lease_identity(zombie)), False)
    check('the lease was left alone', coordinator.read_lease('evictable').get('holder'), 'zombie')

    # A session killed mid-eviction must not make the resource unevictable.
    old = time.time() - (C.EVICTION_RIGHT_STALE_SECONDS + 5)
    os.utime(marker, (old, old))
    check('an abandoned right is taken over',
          coordinator.evict_expired_lease(lease_path, C.Coordinator.lease_identity(zombie)), True)
    check('the lease really moved', coordinator.read_lease('evictable'), None)
    check('the right is released afterwards', marker.exists(), False)

    # The restore path, driven directly: the window it compensates for is exactly
    # the window another session can claim, so it must never win that contest.
    graveyard = coordinator.graveyard_dir / 'restore-me.json'
    graveyard.write_text(json.dumps({'holder': 'moved-by-mistake'}), encoding='utf-8')
    free_path = coordinator.lease_path('restoretarget')
    coordinator.restore_wrongly_moved_lease(graveyard, free_path)
    check('restores onto a free path',
          json.loads(free_path.read_text(encoding='utf-8'))['holder'], 'moved-by-mistake')

    graveyard.write_text(json.dumps({'holder': 'moved-by-mistake'}), encoding='utf-8')
    occupied = coordinator.lease_path('occupied')
    occupied.write_text(json.dumps({'holder': 'claimed-the-free-window'}), encoding='utf-8')
    coordinator.restore_wrongly_moved_lease(graveyard, occupied)
    check('never restores over a claim made in that window',
          json.loads(occupied.read_text(encoding='utf-8'))['holder'], 'claimed-the-free-window')

    # The marker sits beside the lease it guards; nothing may read it as a lease.
    marker.write_text('x', encoding='utf-8')
    check('the right marker is not listed as a lease',
          [l.get('resource') for l in coordinator.all_leases() if l.get('resource') == 'evictable'],
          [])
    marker.unlink()

    # --- a lease on something no repository owns ---------------------------
    # UnrealBuildTool's mutex is named after its own assembly, so every build
    # against one engine install contends with every other, across projects and
    # repositories. A repo-keyed lease cannot see that pair at all.
    other = tempfile.mkdtemp(prefix='coordtest-other-')
    engine_a = tempfile.mkdtemp(prefix='engine-a-')
    engine_b = tempfile.mkdtemp(prefix='engine-b-')
    shared_dirs = []
    try:
        subprocess.run(['git', 'init', '-q'], cwd=other, check=True)
        shared_dirs = [C.coordination_root() / (C.SHARED_KEY_PREFIX + C.repo_key(e)[0])
                       for e in (engine_a, engine_b)]

        def shared_run(session, key, *args, cwd=None):
            env = dict(os.environ)
            env['TEST_SESSION_ID'] = session
            env.pop('TEST_SESSION_PID', None)
            return subprocess.run([sys.executable, COORD, *args, '--shared', key],
                                  capture_output=True, text=True, env=env, cwd=cwd or repo)

        r = shared_run('engine-first', engine_a, 'acquire', 'build', '--ttl', '300')
        check('shared: first caller takes it', r.returncode, 0)

        # The point of the whole exercise: a caller in a different repository,
        # naming the same engine, must lose.
        r = shared_run('engine-second', engine_a, 'acquire', 'build', '--ttl', '300', cwd=other)
        check('shared: another repo naming the same engine is refused', r.returncode, 3)

        # And must not be blocked by an engine it does not share.
        r = shared_run('engine-second', engine_b, 'acquire', 'build', '--ttl', '300', cwd=other)
        check('shared: a different engine is not blocked', r.returncode, 0)
        shared_run('engine-second', engine_b, 'release', 'build', cwd=other)

        r = shared_run('engine-first', engine_a, 'release', 'build')
        check('shared: the holder can release it', 'not released' in r.stdout, False)
        r = shared_run('engine-second', engine_a, 'acquire', 'build', '--ttl', '300', cwd=other)
        check('shared: free again after release', r.returncode, 0)
        shared_run('engine-second', engine_a, 'release', 'build', cwd=other)

        # The two namespaces must not be able to collide.
        check('shared: state is kept apart from repo state',
              str(shared_dirs[0]).startswith(str(C.coordination_root() / C.SHARED_KEY_PREFIX)), True)
        r = subprocess.run([sys.executable, COORD, 'acquire', 'build', '--shared', engine_a,
                            '--repo', repo], capture_output=True, text=True)
        check('shared: naming both a repo and a shared key is refused', r.returncode, 2)
    finally:
        shutil.rmtree(other, ignore_errors=True)
        for path in (engine_a, engine_b):
            shutil.rmtree(path, ignore_errors=True)
        for path in shared_dirs:
            shutil.rmtree(path, ignore_errors=True)

    # --- repo key normalisation ------------------------------------------
    # A backslash separates directories only on Windows; elsewhere it is part of a name.
    spellings = ([repo + '/./', repo.replace('/', '\\')] if os.name == 'nt' else [repo + '/./'])
    for spelling in spellings:
        check(f'key is stable across path spellings: {spelling}', C.repo_key(repo)[0], C.repo_key(spelling)[0])
finally:
    shutil.rmtree(repo, ignore_errors=True)
    shutil.rmtree(state_dir, ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
