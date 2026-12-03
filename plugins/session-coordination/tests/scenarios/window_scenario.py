"""
Behavioural tests for coord.py's engine windows and peer lookup.

Uses a throwaway git repository, fake session ids and a throwaway directory of
agent session records, so no real session is ever invited or named.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import timedelta
from pathlib import Path
from typing import Final

# The scenario acquires real leases. It only runs where the caller has pointed the state at a
# directory of its own and named the variables that stand in for an agent's session.
if not os.environ.get('ADF_SESSION_COORDINATION_STATE'):
    sys.exit('run this scenario through tests/test_session_coordination.py')

SCRIPTS: Final = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
COORD: Final = os.path.join(SCRIPTS, 'coord.py')
sys.path.insert(0, SCRIPTS)
import coord  # noqa: E402

failures: list[str] = []


def check(label: str, actual: object, expected: object) -> None:
    """Print one comparison and remember it when it fails."""
    is_passed = actual == expected
    print(f'{"PASS" if is_passed else "FAIL"}  {label}: {actual!r}' + ('' if is_passed else f' (expected {expected!r})'))
    if not is_passed:
        failures.append(label)


def run(repository: str, sessions_directory: str, session: str, *arguments: str) -> subprocess.CompletedProcess:
    """Run coord.py as one session, against the fake session records."""
    environment = dict(os.environ)
    environment['TEST_SESSION_ID'] = session
    environment[coord.SESSION_RECORD_DIRECTORIES_VARIABLE] = sessions_directory
    environment.pop('TEST_SESSION_PID', None)
    return subprocess.run(
        [sys.executable, COORD, *arguments, '--repo', repository],
        capture_output=True,
        text=True,
        env=environment,
    )


def write_session_record(sessions_directory: str, process_id: int, session: str, name: str, working_directory: str) -> None:
    """Write one record the way an agent keeps one per live session."""
    record = {
        'pid': process_id,
        'sessionId': session,
        'name': name,
        'cwd': working_directory,
        'status': 'idle',
        'kind': 'interactive',
        'entrypoint': 'cli',
    }
    Path(sessions_directory, f'{process_id}.json').write_text(json.dumps(record), encoding='utf-8')


repository = tempfile.mkdtemp(prefix='windowtest-')
subprocess.run(['git', 'init', '-q'], cwd=repository, check=True)
os.makedirs(os.path.join(repository, 'Source'))
outside_repository = tempfile.mkdtemp(prefix='windowtest-outside-')
sessions_directory = tempfile.mkdtemp(prefix='windowtest-sessions-')
empty_sessions_directory = tempfile.mkdtemp(prefix='windowtest-nosessions-')
state_directory = coord.coordination_root() / coord.repo_key(repository)[0]

write_session_record(sessions_directory, 101, 'driver', 'drv', repository)
write_session_record(sessions_directory, 102, 'alice', 'alice', os.path.join(repository, 'Source'))
write_session_record(sessions_directory, 103, 'twin-one', 'twin', repository)
write_session_record(sessions_directory, 104, 'twin-two', 'twin', repository)
write_session_record(sessions_directory, 105, 'bob', 'bob', outside_repository)
Path(sessions_directory, 'broken.json').write_text('{not json', encoding='utf-8')


def as_driver(*arguments: str) -> subprocess.CompletedProcess:
    """Run coord.py as the window's driver."""
    return run(repository, sessions_directory, 'driver', *arguments)


def as_session(session: str, *arguments: str) -> subprocess.CompletedProcess:
    """Run coord.py as another session in the repository."""
    return run(repository, sessions_directory, session, *arguments)


try:
    # --- peers -----------------------------------------------------------
    # Every live session working in this repository (a subdirectory counts), not the
    # caller, not a session elsewhere; a shared name is flagged as needing a ref.
    peers = json.loads(as_driver('peers').stdout)
    check('peers lists the sessions in this repository', sorted(peer['session'] for peer in peers),
          ['alice', 'twin-one', 'twin-two'])
    check('a shared name is flagged', {peer['session']: peer['is_name_ambiguous'] for peer in peers},
          {'alice': False, 'twin-one': True, 'twin-two': True})

    # --- holder names on a blocked acquire, inspect and status ------------
    as_driver('acquire', 'build', '--ttl', '300')
    blocked = as_session('alice', 'acquire', 'build', '--ttl', '300')
    check('a blocked acquire names the holder', '(drv)' in blocked.stderr, True)
    inspected = json.loads(as_session('alice', 'inspect', 'build').stdout)
    check('inspect gives the holder\'s name', inspected.get('holder_name'), 'drv')
    check('status gives the holder\'s name', '(drv)' in as_session('alice', 'status').stdout, True)
    as_driver('release', 'build')

    # --- usage -----------------------------------------------------------
    check('want needs one form', as_session('alice', 'want', '--engine', '5.7').returncode, 2)
    check(
        'want takes only one form',
        as_session('alice', 'want', '--engine', '5.7', '--test', 'A', '--decline').returncode,
        2,
    )
    check('window commands need an engine', as_driver('window-open').returncode, 2)

    # --- open, answer, leave early ----------------------------------------
    opened = as_driver('window-open', '--engine', '5.7', '--departs-in', '10')
    check('the driver opens a window', opened.returncode, 0)
    opened_payload = json.loads(opened.stdout)
    bell_lines = opened_payload['bell'].splitlines()
    check('the bell starts with the line the hook recognises',
          bell_lines[0].startswith(f'{coord.WINDOW_MESSAGE_PREFIX} 5.7 open until '), True)
    check('the bell ends with the window record', bell_lines[-1], f'Window record: {opened_payload["window"]}')
    check('every peer is invited', len(opened_payload['send_to']), 3)

    second = as_session('alice', 'window-open', '--engine', '5.7')
    check('a second window for the same engine is refused', second.returncode, 3)
    check('the refusal names the driver', 'drv' in second.stderr, True)

    status = json.loads(as_session('alice', 'window-status', '--engine', '5.7').stdout)
    check('nobody has answered yet', len(status['readiness']['waiting_for']), 3)

    registered = json.loads(as_session('alice', 'want', '--engine', '5.7', '--test', 'Project.Foo').stdout)
    check('a request made while gathering is for this window', registered['window_state'], 'gathering')
    as_session('twin-one', 'want', '--engine', '5.7', '--decline')
    waited = as_driver('window-wait', '--engine', '5.7', '--timeout', '1')
    check('the window waits for the last answer', waited.returncode, 4)
    as_session('twin-two', 'want', '--engine', '5.7', '--decline')
    waited = as_driver('window-wait', '--engine', '5.7', '--timeout', '30')
    check('the window leaves once everyone has answered', waited.returncode, 0)
    check('the reason says so', json.loads(waited.stdout)['reason'], 'every invited session has answered')

    # --- collect ----------------------------------------------------------
    check('only the driver collects', as_session('alice', 'window-collect', '--engine', '5.7').returncode, 4)
    collected = as_driver('window-collect', '--engine', '5.7')
    check('the driver collects', collected.returncode, 0)
    collected_payload = json.loads(collected.stdout)
    check('the requester is collected', [requester['session'] for requester in collected_payload['requesters']],
          ['alice'])
    check('its tests come with it', collected_payload['requesters'][0]['tests'], ['Project.Foo'])
    check('the decliners are recorded', sorted(collected_payload['declined']), ['twin-one', 'twin-two'])
    build_lease = json.loads(as_session('alice', 'inspect', 'build').stdout)
    check('the run holds the build lease', build_lease.get('holder'), 'driver')
    check('under the window\'s parameter identity', build_lease.get('params_hash'),
          coord.WINDOW_PARAMS_HASH_PREFIX + '5.7')
    check('nobody else can build meanwhile', as_session('alice', 'acquire', 'build', '--ttl', '60').returncode, 3)
    late = json.loads(as_session('twin-one', 'want', '--engine', '5.7', '--test', 'Project.Late').stdout)
    check('a request made while running waits for the next window', late['window_state'], 'running')
    check('collecting again changes nothing', as_driver('window-collect', '--engine', '5.7').returncode, 0)

    # --- close ------------------------------------------------------------
    closed = as_driver('window-close', '--engine', '5.7', '--result', 'alice=0=C:/Reports/alice')
    check('the driver closes', closed.returncode, 0)
    notifications = json.loads(closed.stdout)['notify']
    check('the requester is to be told', [notification['name'] for notification in notifications], ['alice'])
    check('with the finished message', notifications[0]['message'].splitlines()[0],
          f'{coord.WINDOW_MESSAGE_PREFIX} 5.7 finished: completed')
    result = json.loads(as_session('alice', 'window-result', '--engine', '5.7').stdout)
    check('the requester reads its result', (result['outcome'], result['exit_code'], result['report_path']),
          ('completed', 0, 'C:/Reports/alice'))
    check('its request is done with', as_session('alice', 'window-status', '--engine', '5.7').returncode, 0)
    remaining_demands = json.loads(as_session('alice', 'window-status', '--engine', '5.7').stdout)['demands']
    check('only the late request is left', [demand['session'] for demand in remaining_demands], ['twin-one'])
    check('the build lease is free again', json.loads(as_session('alice', 'inspect', 'build').stdout)['held'], False)
    check('a session the window never served has no result',
          as_session('twin-two', 'window-result', '--engine', '5.7').returncode, 4)

    # --- a request whose tests did not run stays for the next window ----------
    as_driver('window-open', '--engine', '5.7', '--departs-in', '10')
    collected_payload = json.loads(as_driver('window-collect', '--engine', '5.7').stdout)
    check('a standing request is collected by the next window',
          [requester['session'] for requester in collected_payload['requesters']], ['twin-one'])
    closed = json.loads(as_driver('window-close', '--engine', '5.7').stdout)
    check('a requester left out is told so', closed['notify'][0]['outcome'], 'not-run')
    remaining_demands = json.loads(as_driver('window-status', '--engine', '5.7').stdout)['demands']
    check('and keeps its request', [demand['session'] for demand in remaining_demands], ['twin-one'])

    # --- abort ------------------------------------------------------------
    as_driver('window-open', '--engine', '5.7', '--departs-in', '10')
    as_driver('window-collect', '--engine', '5.7')
    closed = json.loads(as_driver('window-close', '--engine', '5.7', '--abort', 'an editor is open').stdout)
    check('an aborted window says so', closed['outcome'], 'aborted')
    check('its requesters are told why', 'an editor is open' in closed['notify'][0]['message'], True)
    check('the lease goes back after an abort', json.loads(as_driver('inspect', 'build').stdout)['held'], False)
    as_session('twin-one', 'want', '--engine', '5.7', '--clear')

    # --- an abandoned window does not block the next one ---------------------
    abandoned_departure = coord.utc_now() - timedelta(seconds=coord.WINDOW_ABANDONED_AFTER_SECONDS + 60)
    abandoned_window = {
        'engine': '5.6',
        'driver': 'gone',
        'opened_at': coord.to_iso(abandoned_departure),
        'departs_at': coord.to_iso(abandoned_departure),
        'state': 'gathering',
        'invited': [],
    }
    (state_directory / coord.WINDOWS_DIRNAME / '5.6.json').write_text(json.dumps(abandoned_window), encoding='utf-8')
    check('an abandoned window is replaced', as_session('alice', 'window-open', '--engine', '5.6').returncode, 0)
    as_session('alice', 'window-close', '--engine', '5.6')

    # --- a session alone never waits ----------------------------------------
    run(repository, empty_sessions_directory, 'solo', 'window-open', '--engine', '5.5', '--departs-in', '10')
    waited = run(repository, empty_sessions_directory, 'solo', 'window-wait', '--engine', '5.5', '--timeout', '5')
    check('a window with nobody invited leaves at once', waited.returncode, 0)
    run(repository, empty_sessions_directory, 'solo', 'window-close', '--engine', '5.5')
    check('waiting on a window that is not open says so',
          run(repository, empty_sessions_directory, 'solo', 'window-wait', '--engine', '5.5').returncode, 4)
finally:
    for directory in (repository, outside_repository, sessions_directory, empty_sessions_directory):
        shutil.rmtree(directory, ignore_errors=True)
    shutil.rmtree(state_directory, ignore_errors=True)

print()
print(f'{len(failures)} failure(s)' + (f': {failures}' if failures else ''))
sys.exit((1 if failures else 0))
