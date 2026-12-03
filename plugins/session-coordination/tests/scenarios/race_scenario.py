"""
Repeated race tests. The dangerous path is a stampede onto an *expired* lease,
because that is the one where every contender goes through eviction.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

# The scenario acquires real leases. It only runs where the caller has pointed the state at a
# directory of its own and named the variables that stand in for an agent's session.
if not os.environ.get('ADF_SESSION_COORDINATION_STATE'):
    sys.exit('run this scenario through tests/test_session_coordination.py')

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
COORD = os.path.join(SCRIPTS, 'coord.py')
sys.path.insert(0, SCRIPTS)
import coord as C  # noqa: E402

ROUNDS = 6
RACERS = 8
failures = []


def acquire(repo, session, resource, ttl):
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    return subprocess.run(
        [sys.executable, COORD, 'acquire', resource, '--ttl', str(ttl), '--repo', repo],
        capture_output=True, text=True, env=env,
    ).returncode


repo = tempfile.mkdtemp(prefix='coordrace-')
subprocess.run(['git', 'init', '-q'], cwd=repo, check=True)
state_dir = C.coordination_root() / C.repo_key(repo)[0]

try:
    for scenario in ('free', 'expired'):
        for round_index in range(ROUNDS):
            resource = f'{scenario}{round_index}'
            if scenario == 'expired':
                # Seed a lease that is already past its expiry, so every contender
                # takes the eviction path rather than the plain create path.
                acquire(repo, 'zombie', resource, -30)

            with ThreadPoolExecutor(max_workers=RACERS) as pool:
                codes = list(pool.map(
                    lambda n: acquire(repo, f'racer{n}', resource, 300), range(RACERS)
                ))

            winners = codes.count(0)
            lease = json.loads((state_dir / 'leases' / f'{resource}.json').read_text(encoding='utf-8'))
            holder = lease['holder']
            ok = winners == 1 and holder.startswith('racer')
            print(f'{"PASS" if ok else "FAIL"}  {scenario} round {round_index}: '
                  f'winners={winners} holder={holder} codes={codes}')
            if not ok:
                failures.append(f'{scenario}{round_index}')
finally:
    shutil.rmtree(repo, ignore_errors=True)
    shutil.rmtree(state_dir, ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
