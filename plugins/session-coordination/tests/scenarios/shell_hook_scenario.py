"""Tests for the PreToolUse hook: what it denies, what it lets through, and when."""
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

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
HOOK = os.path.join(SCRIPTS, 'hook_before_shell.py')
COORD = os.path.join(SCRIPTS, 'coord.py')
sys.path.insert(0, SCRIPTS)
import coord as C  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def fire(repo: str, session: str, command: str, cwd: str | None = None) -> tuple[str, str]:
    """
    Run the hook as an agent would, and return (decision, reason/context).

    The session's working directory is repo unless cwd names another one.
    """
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    payload = json.dumps({'tool_name': 'Bash', 'tool_input': {'command': command}})
    result = subprocess.run([sys.executable, HOOK], input=payload, capture_output=True,
                            text=True, cwd=cwd or repo, env=env)
    if not result.stdout.strip():
        return 'allow', ''
    data = json.loads(result.stdout)
    specific = data.get('hookSpecificOutput', {})
    return specific.get('permissionDecision', 'allow'), (
        specific.get('permissionDecisionReason') or specific.get('additionalContext') or ''
    )


def coord(repo, session, *args):
    env = dict(os.environ)
    env['TEST_SESSION_ID'] = session
    env.pop('TEST_SESSION_PID', None)
    return subprocess.run([sys.executable, COORD, *args, '--repo', repo],
                          capture_output=True, text=True, env=env)


def git(directory: str, *args: str) -> None:
    """Run git in directory with the variables that would redirect it removed."""
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    subprocess.run(['git', *args], cwd=directory, check=True, env=env)


scratch = tempfile.mkdtemp(prefix='hooktest-scratch-')
repo = tempfile.mkdtemp(prefix='hooktest-')
git(repo, 'init', '-q')
state_dir = C.coordination_root() / C.repo_key(repo)[0]

try:
    # --- alone in the repository: nothing is enforced ---------------------
    check('alone: git add allowed', fire(repo, 'solo', 'git add foo.txt')[0], 'allow')
    check('alone: unrelated command allowed', fire(repo, 'solo', 'ls -la')[0], 'allow')
    index_lease = state_dir / 'leases' / 'index.json'
    check('alone: no index lease taken', index_lease.exists(), False)

    # --- a second session appears ----------------------------------------
    coord(repo, 'other', 'touch-edit')
    decision, _ = fire(repo, 'solo', 'git add foo.txt')
    check('with others: git add allowed for the first session', decision, 'allow')
    check('with others: index lease now held', index_lease.exists(), True)
    lease = json.loads(index_lease.read_text(encoding='utf-8'))
    check('lease holder is the staging session', lease['holder'], 'solo')

    # --- the other session tries to stage while that lease is held --------
    decision, reason = fire(repo, 'other', 'git add bar.txt')
    check('other session is denied', decision, 'deny')
    check('denial names the holder', 'solo' in reason, True)
    check('denial says what to do', 'status' in reason, True)

    # --- `git -C <path>` / `-c <key>=<value>` must not slip past the guard -
    # A path argument (or a `key=value` argument) between the flag and the
    # verb used to break the "only dash-flags before the verb" assumption,
    # letting a held lease be ignored entirely instead of triggering a deny.
    decision, reason = fire(repo, 'other', f'git -C "{repo}" add bar.txt')
    check('other session is denied even with -C <path>', decision, 'deny')
    check('-C denial names the holder', 'solo' in reason, True)
    decision, reason = fire(repo, 'other', 'git -c user.name=Foo add bar.txt')
    check('other session is denied even with -c <key>=<value>', decision, 'deny')
    check('-c denial names the holder', 'solo' in reason, True)
    check('a non-staging -C command is still unaffected',
          fire(repo, 'other', 'git -C /some/repo status')[0], 'allow')

    # --- staging some other tree's index does not need this repository's lease -
    # Another repository and a linked worktree each have their own index. A test
    # round that staged inside a throwaway worktree used to take (and keep
    # extending) this repository's lease, and other sessions could not commit.
    def lease_holder() -> str:
        return json.loads(index_lease.read_text(encoding='utf-8'))['holder']

    other_repo = os.path.join(scratch, 'other-repo')
    os.makedirs(os.path.join(other_repo, 'sub'))
    git(other_repo, 'init', '-q')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base')
    linked_worktree = os.path.join(scratch, 'linked-worktree')
    git(repo, 'worktree', 'add', '-q', '--detach', linked_worktree)
    os.makedirs(os.path.join(repo, 'sub'), exist_ok=True)

    for label, command in [
        ('git -C <other repository> add', f'git -C "{other_repo}" add x.txt'),
        ('cd <other repository> && git add', f'cd "{other_repo}" && git add x.txt'),
        ('cd into a subfolder of another repository', f'cd "{other_repo}" && cd sub && git add x.txt'),
        ('git -C <linked worktree> add', f'git -C "{linked_worktree}" add x.txt'),
        ('a repository created in the same line, outside',
         f'mkdir "{scratch}/fresh" && cd "{scratch}/fresh" && git init -q && git add x.txt'),
    ]:
        check(f'other tree: {label} is allowed', fire(repo, 'other', command)[0], 'allow')
        check(f'other tree: {label} leaves the lease with its holder', lease_holder(), 'solo')

    # The controls: each of these still writes (or may write) this repository's index.
    this_tree_commands = [
        ('cd <this repository>/sub && git add', f'cd "{os.path.join(repo, "sub")}" && git add x.txt'),
        ('git -C with a variable', 'git -C "$TARGET" add x.txt'),
        ('a heredoc', 'git add x.txt <<EOF\nEOF'),
        ('another tree, then this one', f'git -C "{other_repo}" add x.txt && git add y.txt'),
        ('cd - is not followed', f'cd "{other_repo}" && cd - && git add x.txt'),
    ]
    if os.name == 'nt':
        # Git Bash writes a drive path as /f/...; there is no such spelling elsewhere.
        msys_repo = '/' + repo[0].lower() + repo[2:].replace('\\', '/')
        this_tree_commands.append(('this repository in Git Bash path form', f'git -C "{msys_repo}" add x.txt'))
    for label, command in this_tree_commands:
        check(f'this tree: {label} is denied', fire(repo, 'other', command)[0], 'deny')

    # --- this repository reached from a session working in another one ----
    # The lease belongs to the repository whose index is written, not to the one
    # the session happens to be in. Judged by the session's directory, a session
    # sitting in another repository found nobody there and staged into this one
    # while another session held its lease.
    for label, command in [
        ('git -C <this repository> add', f'git -C "{repo}" add x.txt'),
        ('cd <this repository> && git add', f'cd "{repo}" && git add x.txt'),
        ('git -C <this repository> commit', f'git -C "{repo}" commit -m x'),
    ]:
        decision, reason = fire(repo, 'other', command, cwd=other_repo)
        check(f'from another repository: {label} is denied', decision, 'deny')
        check(f'from another repository: {label} denial names the holder', 'solo' in reason, True)
    check('from another repository: the holder may still stage here',
          fire(repo, 'solo', f'git -C "{repo}" add x.txt', cwd=other_repo)[0], 'allow')
    check('from another repository: the lease stays with its holder', lease_holder(), 'solo')
    check('from another repository: staging that repository itself is allowed',
          fire(repo, 'other', 'git add x.txt', cwd=other_repo)[0], 'allow')

    # --- the holder is not blocked by its own lease -----------------------
    check('holder can keep staging', fire(repo, 'solo', 'git add baz.txt')[0], 'allow')
    check('holder can commit raw', fire(repo, 'solo', 'git commit -m x')[0], 'allow')
    check('other session cannot commit raw', fire(repo, 'other', 'git commit -m x')[0], 'deny')

    # --- wrapper scripts are exempt --------------------------------------
    check('commit-staged.sh exempt',
          fire(repo, 'other', 'bash ~/x/commit-staged.sh .')[0], 'allow')
    check('build.py exempt',
          fire(repo, 'other', 'python ~/x/build.py --clean-generated')[0], 'allow')
    check('automation_test.py exempt',
          fire(repo, 'other', 'python ~/x/automation_test.py --filter Smoke')[0], 'allow')

    # --- release frees it -------------------------------------------------
    coord(repo, 'solo', 'release', 'index')
    check('after release the other session may stage',
          fire(repo, 'other', 'git add bar.txt')[0], 'allow')
    coord(repo, 'other', 'release', 'index')

    # --- raw build while a build lease is held ----------------------------
    coord(repo, 'builder', 'acquire', 'build', '--ttl', '600', '--purpose', 'editor target')
    decision, reason = fire(repo, 'solo', 'powershell -c "& Build.bat MyEditor Win64 Development"')
    check('raw build denied while a build runs', decision, 'deny')
    check('raw build denial explains the collision', 'collide' in reason, True)
    check('raw build denial says what the holder is doing', 'editor target' in reason, True)
    coord(repo, 'builder', 'release', 'build')
    check('raw build allowed when no build runs',
          fire(repo, 'solo', 'powershell -c "& Build.bat MyEditor Win64 Development"')[0], 'allow')

    # --- raw test run while the build lease is held (a build) -------------
    coord(repo, 'builder', 'acquire', 'build', '--ttl', '600', '--purpose', 'editor target')
    decision, reason = fire(repo, 'solo', '"UnrealEditor-Cmd.exe" MyProject.uproject -ExecCmds=x')
    check('raw test run denied while a build runs', decision, 'deny')
    check('raw test denial names the DLL collision', 'DLL' in reason, True)
    coord(repo, 'builder', 'release', 'build')
    check('raw test run allowed when no build runs',
          fire(repo, 'solo', '"UnrealEditor-Cmd.exe" MyProject.uproject -ExecCmds=x')[0], 'allow')

    # --- raw build while the build lease is held (a test run) -------------
    coord(repo, 'tester', 'acquire', 'build', '--ttl', '600', '--purpose', 'automation test')
    decision, reason = fire(repo, 'solo', 'powershell -c "& Build.bat MyEditor Win64 Development"')
    check('raw build denied while a test run holds the lease', decision, 'deny')
    coord(repo, 'tester', 'release', 'build')

    # --- non-git, non-build, non-test commands never touch the coordinator -
    check('plain command still allowed with others present',
          fire(repo, 'solo', 'echo hello')[0], 'allow')
finally:
    shutil.rmtree(repo, ignore_errors=True)
    shutil.rmtree(scratch, ignore_errors=True)
    shutil.rmtree(state_dir, ignore_errors=True)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
