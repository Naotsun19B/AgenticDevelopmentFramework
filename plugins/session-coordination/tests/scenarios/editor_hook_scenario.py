"""
The editor lease hook.

The editor was the one shared resource with no lease - builder's gate could refuse
to touch it, but nothing could say "I have it" or "I am done", so sessions
negotiated by hand, message after message about handing it back and forth.
This hook takes the lease on the way into a UAIP call and lets it lapse by disuse.

Both directions matter here. Denying a call that should have gone through stops a
session driving an editor nobody else wants; letting one through that should have
been denied puts two sessions on one editor, which is the accident the whole thing
exists to prevent.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

# The scenario acquires real leases. It only runs where the caller has pointed the state at a
# directory of its own and named the variables that stand in for an agent's session.
if not os.environ.get('ADF_SESSION_COORDINATION_STATE'):
    sys.exit('run this scenario through tests/test_session_coordination.py')

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, '..', '..', 'scripts')
HOOK = os.path.join(SCRIPTS, 'hook_before_editor.py')
COORD = os.path.join(SCRIPTS, 'coord.py')
sys.path.insert(0, SCRIPTS)
import coord as C  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}'
          + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def call_hook(tool, cwd, session='me'):
    """Returns 'allow' or the deny reason."""
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    done = subprocess.run([sys.executable, HOOK],
                          input=json.dumps({'tool_name': tool, 'cwd': cwd, 'tool_input': {}}),
                          capture_output=True, text=True, encoding='utf-8',
                          errors='replace', env=env)
    if not done.stdout.strip():
        return 'allow'
    try:
        out = json.loads(done.stdout)['hookSpecificOutput']
    except Exception:
        return 'allow'
    if out.get('permissionDecision') != 'deny':
        return 'allow'
    return out.get('permissionDecisionReason', '')


def coord(session, *args):
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    return subprocess.run([sys.executable, COORD, '--session-id', session, *args],
                          capture_output=True, text=True, env=env)


project = tempfile.mkdtemp(prefix='uaipproj-')
bare = tempfile.mkdtemp(prefix='notaproject-')
uproject = os.path.join(project, 'Demo.uproject').replace('\\', '/')
open(uproject, 'w').write('{}')
os.makedirs(os.path.join(project, '.agents', 'unreal-toolbox'), exist_ok=True)
with open(os.path.join(project, '.agents', 'unreal-toolbox', 'ue-project-cache.json'), 'w', encoding='utf-8') as handle:
    json.dump({'uproject_path': uproject}, handle)


def write_cache(root: str, parts: tuple[str, ...], uproject_path: str) -> None:
    """Write a project cache below root at the given path parts."""
    os.makedirs(os.path.join(root, *parts[:-1]), exist_ok=True)
    with open(os.path.join(root, *parts), 'w', encoding='utf-8') as cache_file:
        json.dump({'uproject_path': uproject_path}, cache_file)


# --- which project cache names the project: the new one first, else the legacy one ---
import hook_before_editor as editor_hook  # noqa: E402

locations = tempfile.mkdtemp(prefix='cacheplaces-')
try:
    check('no cache: no project', editor_hook.uproject_for(locations), None)
    write_cache(locations, editor_hook.LEGACY_PROJECT_CACHE_PARTS, 'Legacy.uproject')
    check('only the legacy cache: read', editor_hook.uproject_for(locations), 'Legacy.uproject')
    write_cache(locations, editor_hook.PROJECT_CACHE_PARTS, 'New.uproject')
    check('both caches: the new one wins', editor_hook.uproject_for(locations), 'New.uproject')
    os.remove(os.path.join(locations, *editor_hook.LEGACY_PROJECT_CACHE_PARTS))
    check('only the new cache: read', editor_hook.uproject_for(locations), 'New.uproject')
finally:
    shutil.rmtree(locations, ignore_errors=True)

state = C.coordination_root() / (C.SHARED_KEY_PREFIX + C.repo_key(uproject)[0])
EXECUTE = 'uaip-server/uaip_execute'
SCENARIO = 'uaip-server/uaip_run_scenario'

try:
    # --- calls this hook has no business touching --------------------------
    check('a non-UAIP tool passes', call_hook('shell', project), 'allow')
    check('a tool of another server passes', call_hook('other-server/thing', project), 'allow')

    # --- the lease is taken by using the editor, not by remembering to ------
    check('uaip_execute passes and takes the lease', call_hook(EXECUTE, project), 'allow')
    lease = json.loads((state / 'leases' / 'editor.json').read_text(encoding='utf-8'))
    check('the caller holds it', lease['holder'], 'me')
    check('and it says what it is for', 'editor' in lease.get('purpose', ''), True)

    # --- a second session must not drive the same editor -------------------
    reason = call_hook(EXECUTE, project, session='someone-else')
    check('another session is denied', reason != 'allow', True)
    check('and is told who has it', 'me' in reason, True)
    check('a scenario is denied too', call_hook(SCENARIO, project, session='someone-else') != 'allow', True)

    # Being blocked must not also blind you: finding out who holds the editor,
    # and what commands exist, never touches it.
    for tool in ('uaip_get_editor_status', 'uaip_list_commands',
                 'uaip_describe_command', 'uaip_query_capabilities'):
        check(f'{tool} stays available while blocked',
              call_hook(f'uaip-server/{tool}', project, session='someone-else'), 'allow')

    # --- re-entrant: the holder keeps working, and use pushes the expiry ----
    before = json.loads((state / 'leases' / 'editor.json').read_text(encoding='utf-8'))['expires_at']
    check('the holder is not blocked by itself', call_hook(EXECUTE, project), 'allow')
    after = json.loads((state / 'leases' / 'editor.json').read_text(encoding='utf-8'))['expires_at']
    check('using the editor pushes the expiry out', after >= before, True)

    # --- handing it back ---------------------------------------------------
    coord('me', 'release', 'editor', '--shared', uproject)
    check('after release someone else may drive it',
          call_hook(EXECUTE, project, session='someone-else'), 'allow')
    coord('someone-else', 'release', 'editor', '--shared', uproject)

    # --- not a UE project: coordinating on a key nobody names helps nobody --
    check('a directory with no project cache passes', call_hook(EXECUTE, bare), 'allow')
finally:
    shutil.rmtree(project, ignore_errors=True)
    shutil.rmtree(bare, ignore_errors=True)
    shutil.rmtree(state, ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
