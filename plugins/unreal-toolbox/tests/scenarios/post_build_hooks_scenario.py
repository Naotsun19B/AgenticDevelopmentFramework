"""
The post-build hook extension point in build.py: config parsing
(load_post_build_hooks), running one hook (run_post_build_hook), running the
declared set (run_post_build_hooks), argv placeholder substitution
(substitute_hook_placeholders), the exit code a caller sees for a completed
payload (overall_exit_code), and the --post-build-hooks-only mode end to end.

Runs real subprocesses (a throwaway python -c) rather than faking
subprocess.run, so the three failure shapes a hook can take - non-zero exit,
missing executable, timeout - are exercised the way the OS actually reports
them, not the way a mock assumes it would. The hooks-only mode runs build.py
itself against a fake project whose engine has no Build.bat, so no UE build
can start from here. The normal build path runs main() in-process with the
compiler call stubbed and coordination reported unavailable, so it takes no
lease either.

Malformed hook entries are covered both ways: each shape that must fail the
build, and the one explicit opt-out ("blocking": false) that must not.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

TOOLBOX = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
sys.path.insert(0, TOOLBOX)
import build as B  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def check_true(label, actual):
    check(label, bool(actual), True)


PY = sys.executable
PASS_CMD = [PY, '-c', 'import sys; sys.exit(0)']
FAIL_CMD = [PY, '-c', 'import sys; sys.exit(3)']
SLEEP_CMD = [PY, '-c', 'import time; time.sleep(5)']
MISSING_CMD = ['this-command-does-not-exist-abcdef123']

project_root = tempfile.mkdtemp(prefix='hookproj-')

try:
    # --- load_post_build_hooks: no cache file at all -----------------------
    check('no cache file: empty list', B.load_post_build_hooks(project_root), [])

    def write_cache(data):
        cache_path = os.path.join(project_root, B.CACHE_FILENAME)
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        with open(cache_path, 'w', encoding='utf-8') as f:
            json.dump(data, f)

    # --- load_post_build_hooks: cache present, key absent -------------------
    write_cache({'ubt_path': 'x', 'uproject_path': 'y'})
    check('cache without the key: empty list', B.load_post_build_hooks(project_root), [])

    # --- load_post_build_hooks: valid entry, defaults filled in -------------
    write_cache({'post_build_hooks': [
        {'command': ['python', 'check.py']},
    ]})
    hooks = B.load_post_build_hooks(project_root)
    check('one hook parsed', len(hooks), 1)
    check('name defaults to argv[0] basename', hooks[0]['name'], 'python')
    check('blocking defaults to False', hooks[0]['blocking'], False)
    check('timeout defaults', hooks[0]['timeout_seconds'], B.DEFAULT_HOOK_TIMEOUT_SECONDS)

    # --- load_post_build_hooks: explicit fields are kept --------------------
    write_cache({'post_build_hooks': [
        {'name': 'audit', 'command': ['python', 'check.py', '--strict'], 'blocking': True,
         'timeout_seconds': 42},
    ]})
    hooks = B.load_post_build_hooks(project_root)
    check('explicit name kept', hooks[0]['name'], 'audit')
    check('explicit blocking kept', hooks[0]['blocking'], True)
    check('explicit timeout kept', hooks[0]['timeout_seconds'], 42)
    check('command kept as argv list', hooks[0]['command'], ['python', 'check.py', '--strict'])

    # --- load_post_build_hooks: malformed entries are kept, never dropped ---
    # Each one comes back as an invalid entry (config_error set), blocking unless
    # the entry itself says "blocking": false as a real bool.
    malformed = [
        ('missing command', {'blocking': True}),
        ('missing command, blocking absent', {}),
        ('empty command', {'command': []}),
        ('non-list command', {'command': 'python check.py'}),
        ('non-string argv item', {'command': ['ok', 3]}),
        ('zero timeout', {'command': ['ok'], 'timeout_seconds': 0}),
        ('negative timeout', {'command': ['ok'], 'timeout_seconds': -5}),
        ('string timeout', {'command': ['ok'], 'timeout_seconds': '10'}),
        ('bool timeout', {'command': ['ok'], 'timeout_seconds': True}),
        ('null timeout', {'command': ['ok'], 'timeout_seconds': None}),
        ('string blocking', {'command': ['ok'], 'blocking': 'false'}),
        ('int blocking', {'command': ['ok'], 'blocking': 0}),
    ]
    write_cache({'post_build_hooks': [{'command': ['ok', 'entry']}] + [e for _, e in malformed]
                 + ['not-even-an-object']})
    hooks = B.load_post_build_hooks(project_root)
    check('every entry comes back, valid or not', len(hooks), 1 + len(malformed) + 1)
    check('the valid entry is runnable', hooks[0].get('config_error'), None)
    check('the valid entry keeps its command', hooks[0]['command'], ['ok', 'entry'])
    for (label, _), hook in zip(malformed, hooks[1:]):
        check_true(f'malformed ({label}): has a config_error', hook.get('config_error'))
        check(f'malformed ({label}): treated as blocking', hook['blocking'], True)
    check_true('non-object entry: has a config_error', hooks[-1].get('config_error'))
    check('non-object entry: treated as blocking', hooks[-1]['blocking'], True)
    check('non-object entry: named by its index', hooks[-1]['name'], f'post_build_hooks[{len(malformed) + 1}]')

    # --- load_post_build_hooks: explicit "blocking": false downgrades it -----
    write_cache({'post_build_hooks': [
        {'name': 'optional', 'blocking': False},
        {'blocking': False, 'command': ['ok'], 'timeout_seconds': 'soon'},
    ]})
    hooks = B.load_post_build_hooks(project_root)
    check('explicit non-blocking + missing command: not blocking', hooks[0]['blocking'], False)
    check_true('explicit non-blocking + missing command: still reported', hooks[0].get('config_error'))
    check('explicit non-blocking + missing command: keeps its name', hooks[0]['name'], 'optional')
    check('explicit non-blocking + bad timeout: not blocking', hooks[1]['blocking'], False)

    # --- load_post_build_hooks: well-formed variants are accepted -----------
    write_cache({'post_build_hooks': [
        {'command': ['ok'], 'timeout_seconds': 2.5},
        {'command': ['ok'], 'blocking': False},
    ]})
    hooks = B.load_post_build_hooks(project_root)
    check('float timeout accepted', (hooks[0].get('config_error'), hooks[0]['timeout_seconds']), (None, 2.5))
    check('explicit blocking false on a valid entry', (hooks[1].get('config_error'), hooks[1]['blocking']),
          (None, False))

    # --- load_post_build_hooks: wrong type for the key itself ---------------
    for label, value in (('object', {'not': 'a list'}), ('string', 'check.py'), ('null', None)):
        write_cache({'post_build_hooks': value})
        hooks = B.load_post_build_hooks(project_root)
        check(f'non-list value ({label}): one invalid entry', len(hooks), 1)
        check_true(f'non-list value ({label}): has a config_error', hooks[0].get('config_error'))
        check(f'non-list value ({label}): blocking', hooks[0]['blocking'], True)

    # --- load_post_build_hooks: an empty list means "no hooks" --------------
    write_cache({'post_build_hooks': []})
    check('empty list: no hooks', B.load_post_build_hooks(project_root), [])

    # --- load_post_build_hooks: an unreadable cache is a failure, not "no hooks" ---
    with open(os.path.join(project_root, B.CACHE_FILENAME), 'w', encoding='utf-8') as f:
        f.write('{ this is not json')
    hooks = B.load_post_build_hooks(project_root)
    check('unreadable cache: one invalid entry', len(hooks), 1)
    check_true('unreadable cache: has a config_error', hooks[0].get('config_error'))
    check('unreadable cache: blocking', hooks[0]['blocking'], True)

    # --- run_post_build_hook: the passing case -------------------------------
    def make_hook(command, blocking, timeout_seconds=5, name='h'):
        return {'name': name, 'command': command, 'blocking': blocking, 'timeout_seconds': timeout_seconds}

    NO_PLACEHOLDERS = {}

    result = B.run_post_build_hook(make_hook(PASS_CMD, blocking=True), project_root, NO_PLACEHOLDERS)
    check('passing hook: outcome', result['outcome'], 'passed')
    check('passing hook: exit_code', result['exit_code'], 0)
    check('passing hook: no error', result['error'], None)
    check_true('passing hook: duration recorded', result['duration_seconds'] >= 0)
    check('passing hook: command echoed back', result['command'], PASS_CMD)
    check('passing hook: blocking flag echoed back', result['blocking'], True)

    # --- run_post_build_hook: a non-blocking failure is a warning -----------
    result = B.run_post_build_hook(make_hook(FAIL_CMD, blocking=False), project_root, NO_PLACEHOLDERS)
    check('non-blocking failure: outcome', result['outcome'], 'warning')
    check('non-blocking failure: exit_code', result['exit_code'], 3)

    # --- run_post_build_hook: a blocking failure is failed -------------------
    result = B.run_post_build_hook(make_hook(FAIL_CMD, blocking=True), project_root, NO_PLACEHOLDERS)
    check('blocking failure: outcome', result['outcome'], 'failed')
    check('blocking failure: exit_code', result['exit_code'], 3)

    # --- run_post_build_hook: missing executable is never a silent skip -----
    result = B.run_post_build_hook(make_hook(MISSING_CMD, blocking=True), project_root, NO_PLACEHOLDERS)
    check('missing + blocking: outcome', result['outcome'], 'failed')
    check('missing + blocking: exit_code is None (never ran)', result['exit_code'], None)
    check_true('missing + blocking: error explains it', 'could not be started' in (result['error'] or ''))

    result = B.run_post_build_hook(make_hook(MISSING_CMD, blocking=False), project_root, NO_PLACEHOLDERS)
    check('missing + non-blocking: outcome is a warning, not silence', result['outcome'], 'warning')

    # --- run_post_build_hook: a timeout counts as a failure too -------------
    result = B.run_post_build_hook(
        make_hook(SLEEP_CMD, blocking=True, timeout_seconds=0.3), project_root, NO_PLACEHOLDERS
    )
    check('timeout + blocking: outcome', result['outcome'], 'failed')
    check('timeout + blocking: exit_code is None', result['exit_code'], None)
    check_true('timeout + blocking: error explains it', 'timed out' in (result['error'] or ''))

    # --- run_post_build_hooks: every hook runs even after a blocking failure ---
    results, blocking_failed = B.run_post_build_hooks([
        make_hook(FAIL_CMD, blocking=True, name='first'),
        make_hook(PASS_CMD, blocking=True, name='second'),
    ], project_root, NO_PLACEHOLDERS)
    check('all hooks ran despite the earlier failure', len(results), 2)
    check('the second hook still ran and passed', results[1]['outcome'], 'passed')
    check('a blocking failure is reported', blocking_failed, True)

    results, blocking_failed = B.run_post_build_hooks([
        make_hook(FAIL_CMD, blocking=False, name='only'),
    ], project_root, NO_PLACEHOLDERS)
    check('a non-blocking failure does not flip blocking_failed', blocking_failed, False)

    # --- run_post_build_hook: a malformed entry fails without running --------
    result = B.run_post_build_hook(B.invalid_hook('broken', True, 'has no "command"'), project_root, NO_PLACEHOLDERS)
    check('malformed + blocking: outcome', result['outcome'], 'failed')
    check('malformed + blocking: exit_code is None (never ran)', result['exit_code'], None)
    check('malformed + blocking: flagged invalid_config', result['invalid_config'], True)
    check_true('malformed + blocking: error says it is configuration',
               (result['error'] or '').startswith('invalid configuration:'))

    result = B.run_post_build_hook(B.invalid_hook('broken', False, 'has no "command"'), project_root, NO_PLACEHOLDERS)
    check('malformed + explicit non-blocking: warning', result['outcome'], 'warning')
    check('malformed + explicit non-blocking: flagged invalid_config', result['invalid_config'], True)

    # A real hook that objects is not a configuration error.
    result = B.run_post_build_hook(make_hook(FAIL_CMD, blocking=True), project_root, NO_PLACEHOLDERS)
    check('hook that exits non-zero: not invalid_config', result['invalid_config'], False)
    result = B.run_post_build_hook(make_hook(PASS_CMD, blocking=True), project_root, NO_PLACEHOLDERS)
    check('passing hook: not invalid_config', result['invalid_config'], False)

    # --- run_post_build_hooks: a malformed entry flips blocking_failed ------
    results, blocking_failed = B.run_post_build_hooks([
        make_hook(PASS_CMD, blocking=False, name='fine'),
        B.invalid_hook('post_build_hooks[1]', True, '"command" is empty'),
    ], project_root, NO_PLACEHOLDERS)
    check('malformed entry among valid ones: blocking_failed', blocking_failed, True)
    check('malformed entry among valid ones: the valid one still ran', results[0]['outcome'], 'passed')
    check('malformed entry: its own exit code falls back to 1',
          B.overall_exit_code({'exit_code': 0, 'post_build_hooks': results}), 1)

    # --- substitute_hook_placeholders: known placeholders are replaced ------
    values = {'engine_root': 'F:/UE_5.8/Engine', 'project_root': project_root.replace('\\', '/'),
              'python': PY}
    substituted, error = B.substitute_hook_placeholders(
        ['{python}', 'check.py', '--engine-root', '{engine_root}', '--project-root', '{project_root}'],
        values,
    )
    check('placeholders substituted: no error', error, None)
    check('placeholders substituted: values', substituted,
          [PY, 'check.py', '--engine-root', 'F:/UE_5.8/Engine', '--project-root', values['project_root']])

    # --- substitute_hook_placeholders: an argv with no braces passes through ---
    substituted, error = B.substitute_hook_placeholders(['check.py', '--strict'], values)
    check('no placeholders: unchanged', substituted, ['check.py', '--strict'])
    check('no placeholders: no error', error, None)

    # --- substitute_hook_placeholders: an unknown token is an error, not literal text ---
    substituted, error = B.substitute_hook_placeholders(['check.py', '--foo={nonsense_token}'], values)
    check('unknown placeholder: substitution refused', substituted, None)
    check_true('unknown placeholder: error names it', 'nonsense_token' in (error or ''))

    # --- substitute_hook_placeholders: a near-miss spelling is unknown too ---
    # --- (not passed through as text just because it is not a word) --------
    for typo in ('{engine-root}', '{Engine.Root}', '{ENGINE_ROOT}', '--root={project-root}/x'):
        substituted, error = B.substitute_hook_placeholders(['check.py', typo], values)
        check(f'near-miss placeholder {typo!r}: substitution refused', substituted, None)

    # --- substitute_hook_placeholders: braces that are not placeholders -----
    substituted, error = B.substitute_hook_placeholders(['{}', '{"a": 1}'], values)
    check('bare {} and a JSON literal: unchanged', substituted, ['{}', '{"a": 1}'])
    check('bare {} and a JSON literal: no error', error, None)

    # A placeholder inside a JSON literal is substituted without tripping over
    # the surrounding braces (str.format() would raise on this).
    substituted, error = B.substitute_hook_placeholders(['{"root": "{engine_root}"}'], values)
    check('placeholder inside JSON: substituted', substituted, ['{"root": "F:/UE_5.8/Engine"}'])
    check('placeholder inside JSON: no error', error, None)

    # A substituted value is not expanded a second time.
    substituted, error = B.substitute_hook_placeholders(
        ['{python}'], {'python': 'C:/odd/{project_root}/python.exe', 'project_root': 'X'}
    )
    check('substituted value is not re-expanded', substituted, ['C:/odd/{project_root}/python.exe'])

    # --- run_post_build_hook: an unknown placeholder fails the hook, not the ---
    # --- interpreter, and never silently runs the literal '{...}' text --------
    result = B.run_post_build_hook(
        make_hook([PY, '-c', 'import sys; sys.exit(0)', '{not_a_real_placeholder}'], blocking=True),
        project_root, values,
    )
    check('bad placeholder + blocking: outcome', result['outcome'], 'failed')
    check('bad placeholder + blocking: never ran', result['exit_code'], None)
    check_true('bad placeholder + blocking: error names it',
               'not_a_real_placeholder' in (result['error'] or ''))
    check('bad placeholder + blocking: flagged invalid_config', result['invalid_config'], True)

    result = B.run_post_build_hook(
        make_hook([PY, '-c', 'import sys; sys.exit(0)', '{not_a_real_placeholder}'], blocking=False),
        project_root, values,
    )
    check('bad placeholder + non-blocking: warning, not silence', result['outcome'], 'warning')

    # --- run_post_build_hook: a real {engine_root}/{project_root}/{python} -----
    # --- placeholder actually reaches the subprocess -----------------------
    marker = os.path.join(project_root, 'placeholder-check.py')
    with open(marker, 'w', encoding='utf-8') as f:
        f.write(
            "import sys\n"
            "engine_root, project_root_arg = sys.argv[1], sys.argv[2]\n"
            "sys.exit(0 if (engine_root == 'F:/UE_5.8/Engine' "
            "and project_root_arg == sys.argv[3]) else 1)\n"
        )
    result = B.run_post_build_hook(
        make_hook([PY, marker, '{engine_root}', '{project_root}', values['project_root']], blocking=True),
        project_root, values,
    )
    check('placeholders reach the subprocess as real values', result['outcome'], 'passed')

    # --- hook_placeholder_values: python is this interpreter, paths use '/' ---
    computed = B.hook_placeholder_values(project_root, 'F:/UE_5.8/Engine')
    check('hook_placeholder_values: python', computed['python'], PY)
    check('hook_placeholder_values: engine_root passed through', computed['engine_root'], 'F:/UE_5.8/Engine')
    check_true('hook_placeholder_values: project_root uses forward slashes',
               '\\' not in computed['project_root'])

    # --- overall_exit_code: compile failure wins outright -------------------
    check('compile failure: its own exit code', B.overall_exit_code({'exit_code': 6, 'post_build_hooks': []}), 6)

    # --- overall_exit_code: success with no hooks is 0 -----------------------
    check('no hooks: 0', B.overall_exit_code({'exit_code': 0, 'post_build_hooks': []}), 0)

    # --- overall_exit_code: success with only warnings is still 0 -----------
    check('only warnings: 0', B.overall_exit_code({
        'exit_code': 0,
        'post_build_hooks': [{'outcome': 'warning', 'exit_code': 3}],
    }), 0)

    # --- overall_exit_code: a failed hook's own exit code surfaces ----------
    check('failed hook: its exit code', B.overall_exit_code({
        'exit_code': 0,
        'post_build_hooks': [{'outcome': 'failed', 'exit_code': 5}],
    }), 5)

    # --- overall_exit_code: a failed hook with no exit code (missing/timeout) --
    check('failed hook with no exit code: falls back to 1', B.overall_exit_code({
        'exit_code': 0,
        'post_build_hooks': [{'outcome': 'failed', 'exit_code': None}],
    }), 1)

    # --- --post-build-hooks-only: end to end through build.py's main() -------
    # A throwaway project whose cache points at a fake engine. The fake engine has
    # no Build.bat, so if this mode ever reached the build step it would fail
    # loudly rather than compile something.
    hooks_project = os.path.join(project_root, 'HooksOnlyProject')
    fake_engine = hooks_project.replace('\\', '/') + '/FakeUE/Engine'
    fake_ubt = fake_engine + '/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe'
    os.makedirs(os.path.dirname(fake_ubt))
    open(fake_ubt, 'w').close()
    fake_uproject = os.path.join(hooks_project, 'HooksOnly.uproject')
    with open(fake_uproject, 'w', encoding='utf-8') as f:
        f.write('{}')
    record_path = os.path.join(hooks_project, 'hook-args.json')
    with open(os.path.join(hooks_project, 'record.py'), 'w', encoding='utf-8') as f:
        f.write(
            "import json, sys\n"
            "with open('hook-args.json', 'w', encoding='utf-8') as f:\n"
            "    json.dump(sys.argv, f)\n"
            "sys.exit(int(sys.argv[-1]))\n"
        )

    def write_hooks_only_cache(hooks):
        cache_path = os.path.join(hooks_project, B.CACHE_FILENAME)
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        with open(cache_path, 'w', encoding='utf-8') as f:
            json.dump({'ubt_path': fake_ubt, 'uproject_path': fake_uproject, 'post_build_hooks': hooks}, f)

    def run_hooks_only(*extra):
        if os.path.exists(record_path):
            os.remove(record_path)
        return subprocess.run(
            [PY, os.path.join(TOOLBOX, 'build.py'), *extra],
            cwd=hooks_project, capture_output=True, text=True, timeout=60,
        )

    def recorder(exit_code, *leading):
        return {'name': 'record', 'blocking': True,
                'command': ['{python}', 'record.py', *leading, str(exit_code)]}

    # Passing hook: placeholders carry this run's own engine and project.
    write_hooks_only_cache([recorder(0, '{engine_root}', '{project_root}')])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only pass: exit code', completed.returncode, 0)
    with open(record_path, encoding='utf-8') as f:
        recorded = json.load(f)
    check('hooks-only pass: {engine_root} is the engine a build would use', recorded[1], fake_engine)
    check_true('hooks-only pass: {project_root} is the project',
               os.path.samefile(recorded[2], hooks_project))
    check_true('hooks-only pass: {project_root} uses forward slashes', '\\' not in recorded[2])
    check_true('hooks-only pass: no build was performed', 'no build was performed' in completed.stdout)
    check('hooks-only pass: last-build.json not written',
          os.path.exists(os.path.join(hooks_project, B.RESULT_DIR, B.RESULT_FILENAME)), False)

    # Blocking failure: the process exit code is the hook's own.
    write_hooks_only_cache([recorder(4)])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only blocking failure: exit code is the hook\'s', completed.returncode, 4)

    # Non-blocking failure: a warning, the run still exits 0.
    write_hooks_only_cache([{**recorder(4), 'blocking': False}])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only non-blocking failure: exit code 0', completed.returncode, 0)

    # Unknown placeholder: blocking error, and the hook never ran.
    write_hooks_only_cache([recorder(0, '{engine_rot}')])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only unknown placeholder: exit code 1', completed.returncode, 1)
    check('hooks-only unknown placeholder: hook never ran', os.path.exists(record_path), False)
    check_true('hooks-only unknown placeholder: error names it', 'engine_rot' in completed.stderr)

    # No hooks configured: nothing to run is success, not an error.
    write_hooks_only_cache([])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only with an empty list: exit code 0', completed.returncode, 0)
    check_true('hooks-only with an empty list: says so', 'no hooks configured' in completed.stdout.lower())

    with open(os.path.join(hooks_project, B.CACHE_FILENAME), 'w', encoding='utf-8') as f:
        json.dump({'ubt_path': fake_ubt, 'uproject_path': fake_uproject}, f)
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only with the key absent: exit code 0', completed.returncode, 0)
    check_true('hooks-only with the key absent: says so', 'no hooks configured' in completed.stdout.lower())

    # Hooks configured but none valid: non-zero, even when every broken entry
    # is explicitly non-blocking and so would only be a warning in a build.
    write_hooks_only_cache([{'name': 'broken', 'blocking': False}])
    completed = run_hooks_only('--post-build-hooks-only')
    check_true('hooks-only, all invalid (non-blocking): exit code is non-zero', completed.returncode != 0)
    check_true('hooks-only, all invalid (non-blocking): says none could run',
               'NO VALID POST-BUILD HOOKS' in completed.stdout)

    write_hooks_only_cache([{'command': 'not-a-list'}])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only, all invalid (blocking): exit code 1', completed.returncode, 1)
    check_true('hooks-only, all invalid (blocking): configuration banner',
               'CONFIGURATION INVALID' in completed.stdout)
    check_true('hooks-only, all invalid (blocking): the reason is on stderr', 'must be a list' in completed.stderr)

    write_hooks_only_cache({'not': 'a list'})
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only, non-list post_build_hooks: exit code 1', completed.returncode, 1)

    # One valid hook alongside an explicitly non-blocking broken one: the valid
    # one decides, the broken one is a warning.
    write_hooks_only_cache([recorder(0), {'name': 'broken', 'blocking': False}])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only, valid + non-blocking invalid: exit code 0', completed.returncode, 0)
    check('hooks-only, valid + non-blocking invalid: the valid hook ran', os.path.exists(record_path), True)
    check_true('hooks-only, valid + non-blocking invalid: the broken one is reported',
               'broken=warning' in completed.stdout)

    # One valid hook alongside a blocking broken one: the build fails.
    write_hooks_only_cache([recorder(0), {'name': 'broken', 'command': []}])
    completed = run_hooks_only('--post-build-hooks-only')
    check('hooks-only, valid + blocking invalid: exit code 1', completed.returncode, 1)
    check('hooks-only, valid + blocking invalid: the valid hook still ran', os.path.exists(record_path), True)

    # Contradictory flags are refused by the parser before anything runs.
    write_hooks_only_cache([recorder(0)])
    completed = run_hooks_only('--post-build-hooks-only', '--no-post-build-hooks')
    check('hooks-only + --no-post-build-hooks: argparse error', completed.returncode, 2)
    check('hooks-only + --no-post-build-hooks: hook never ran', os.path.exists(record_path), False)

    # --- a normal build: malformed entries fail it via failure_stage ---------
    # build.py's real main() in this process, with only the compiler call, the
    # cache discovery and the two outside-world checks stubbed: coordination is
    # reported unavailable so no lease is ever taken, and the editor gate is
    # skipped so a real editor on this machine cannot change the outcome.
    result_file = os.path.join(hooks_project, B.RESULT_DIR, B.RESULT_FILENAME)
    stubbed = {
        'ensure_cache': lambda root: (fake_ubt, fake_uproject),
        'run_build_streaming': (
            lambda ps_command, log_path, progress_path=None, stop_watcher=None: (0, [], 0, ['fake build'])
        ),
        'coordination_available': lambda: False,
        'check_no_editor_is_running': lambda uproject_path: None,
    }
    originals = {name: getattr(B, name) for name in stubbed}

    def run_fake_build(*extra):
        saved_cwd, saved_argv = os.getcwd(), sys.argv
        for name, replacement in stubbed.items():
            setattr(B, name, replacement)
        try:
            os.chdir(hooks_project)
            sys.argv = ['build.py', '--no-auto-clean', *extra]
            try:
                B.main()
                code = 0
            except SystemExit as error:
                code = error.code
        finally:
            os.chdir(saved_cwd)
            sys.argv = saved_argv
            for name, original in originals.items():
                setattr(B, name, original)
        with open(result_file, encoding='utf-8') as f:
            return code, json.load(f)

    write_hooks_only_cache([{'name': 'broken', 'command': 'not-a-list'}])
    code, payload = run_fake_build()
    check('build + blocking malformed entry: exit code 1', code, 1)
    check('build + blocking malformed entry: compile exit_code untouched', payload['exit_code'], 0)
    check('build + blocking malformed entry: succeeded is False', payload['succeeded'], False)
    check('build + blocking malformed entry: failure_stage', payload['failure_stage'], 'post_build_hook')
    check('build + blocking malformed entry: recorded as invalid_config',
          payload['post_build_hooks'][0]['invalid_config'], True)

    write_hooks_only_cache({'not': 'a list'})
    code, payload = run_fake_build()
    check('build + non-list post_build_hooks: exit code 1', code, 1)
    check('build + non-list post_build_hooks: failure_stage', payload['failure_stage'], 'post_build_hook')

    write_hooks_only_cache([{'name': 'broken', 'blocking': False}])
    code, payload = run_fake_build()
    check('build + explicitly non-blocking malformed entry: exit code 0', code, 0)
    check('build + explicitly non-blocking malformed entry: succeeded', payload['succeeded'], True)
    check('build + explicitly non-blocking malformed entry: no failure_stage', payload['failure_stage'], None)
    check('build + explicitly non-blocking malformed entry: still recorded as a warning',
          payload['post_build_hooks'][0]['outcome'], 'warning')

    write_hooks_only_cache([recorder(0)])
    code, payload = run_fake_build()
    check('build + valid hook: exit code 0', code, 0)
    check('build + valid hook: no failure_stage', payload['failure_stage'], None)
    check('build + valid hook: not invalid_config', payload['post_build_hooks'][0]['invalid_config'], False)

    # Simulate an edit between compiler start and object completion, including partial builds.
    header = Path(hooks_project) / 'Source' / 'Shared.h'
    header.parent.mkdir(exist_ok=True)
    output = Path(hooks_project) / 'Intermediate' / 'Build' / 'Unit.cpp.obj'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.with_suffix('.dep.json').write_text(
        json.dumps({'Data': {'Source': 'Unit.cpp', 'Includes': [str(header)]}}),
        encoding='utf-8',
    )

    def edit_during_build(
        _command: str,
        _log: str,
        _progress: str,
        stop_watcher: B.StopWatcher,
    ) -> tuple[int, list[str], int, list[str]]:
        """Create a dependent object using the build's own time reference."""
        started = json.loads(Path(result_file).read_text(encoding='utf-8'))['build_started_ns']
        header.touch()
        output.touch()
        os.utime(header, ns=(started, started + 100000))
        os.utime(output, ns=(started, started + 200000))
        if stage == 'stream_error':
            raise OSError('Failed to finish writing the build log')

        if stage == 'cancelled':
            Path(stop_watcher.stop_path).write_text(json.dumps({'pid': os.getpid()}), encoding='utf-8')
        return (0 if stage == 'sources_changed' else 1), [], 0, []

    stubbed['run_build_streaming'] = edit_during_build
    for stage in ('sources_changed', 'compile', 'cancelled', 'stream_error'):
        code, payload = run_fake_build()
        check(f'{stage}: unsuccessful', code != 0 and not payload['succeeded'], True)
        expected_stage = ('compile' if stage == 'stream_error' else stage)
        check(f'{stage}: preserved failure stage', payload['failure_stage'], expected_stage)
        check(f'{stage}: changed source recorded', payload.get('sources_changed_during_build'), 1)
        check(f'{stage}: object removed', not output.exists() and payload['objects_invalidated'] == 1, True)
        check(f'{stage}: hooks skipped', payload['post_build_hooks'], [])
finally:
    shutil.rmtree(project_root, ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
