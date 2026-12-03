"""
Hook that runs before a shell command: take the git index lease when staging starts, and stop a
session from walking into a resource another session is holding.

Two jobs, and deliberately no more:

  1. Acquisition point for the index lease. The accident this prevents is not two
     `git commit` calls at the same instant - it is one session staging files while
     another is between `git add` and its commit, so that the second session's work
     is swept into the first one's commit. That window is minutes long (a subagent
     reads the diff and writes a message inside it), so the lease has to be taken
     when staging starts, not when the commit runs.

  2. Catching the ways around the wrapper scripts - a raw `git commit`, a direct
     Build.bat / RunUAT invocation, a direct UnrealEditor-Cmd invocation - which
     do their own coordination internally.

What it must never do is wait. A hook that blocks holds up the whole tool call; a
hook that denies hands the model a sentence it can act on. Everything here is a
string match first and only touches the filesystem when the match hits, so the
common case (a command that is neither git nor a build) costs one regex.
"""

import json
import os
import re
import shlex
import subprocess
import sys
from typing import Final

import coord_calls
from coord_calls import COORD_SCRIPT

# The identity coord.py knows the calling session by. Set once the hook input has been read:
# every coord.py call of one hook run has to speak for the same session.
SESSION_IDENTITY: str | None = None

# Fifteen minutes: long enough to cover staging plus a subagent reading a large
# diff and writing a message, short enough that a session that died mid-commit
# does not hold the index for the rest of the day.
INDEX_LEASE_TTL_SECONDS = 15 * 60

# Global git options that appear before the subcommand and are themselves
# followed by a separate argument token rather than an attached one - `-C
# <path>` and `-c <name>=<value>` are the two seen in this project's own
# guidance and scripts. A single-token flag such as `--no-pager` is already
# covered by the `-[^\s]+` branch; without this branch, `git -C <path> add
# ...` was not recognised as staging at all, because the plain path argument
# after `-C` broke the "only dash-flags before the verb" assumption.
GIT_GLOBAL_OPTION_PATTERN = r'(?:-[Cc]\s+\S+\s+|-[^\s]+\s+)*'

# Commands that put something into the index, or move it. Matched on the command
# line rather than on the resulting repository state, because the hook runs before
# the command does.
INDEX_WRITING_PATTERN = re.compile(
    r'\bgit\s+' + GIT_GLOBAL_OPTION_PATTERN +
    r'(add|rm|mv|stash|restore\s+--staged|reset|merge|rebase|cherry-pick|revert)\b'
)

# A commit that does not go through commit-staged.sh. Allowed, but only when this
# session already holds the index lease.
RAW_COMMIT_PATTERN = re.compile(r'\bgit\s+' + GIT_GLOBAL_OPTION_PATTERN + r'commit\b')

# The build, reached without build.py. build.py coordinates on its own; these do not.
RAW_BUILD_PATTERN = re.compile(r'(Build\.bat|RunUAT(\.bat)?|UnrealBuildTool(\.exe)?)', re.IGNORECASE)

# A headless test run, reached without automation_test.py. UnrealEditor-Cmd holds
# the same DLLs a concurrent build would try to replace - automation_test.py
# takes the build lease itself before launching this exact binary; a caller that
# invokes it directly skips that and can collide with a build exactly like a raw
# Build.bat invocation does.
RAW_TEST_PATTERN = re.compile(r'(UnrealEditor-Cmd(\.exe)?|UE4Editor-Cmd(\.exe)?)', re.IGNORECASE)

# Subcommands that write the index (or commit it), as seen by the tokenizer below.
# Kept in step with INDEX_WRITING_PATTERN and RAW_COMMIT_PATTERN.
INDEX_WRITING_SUBCOMMANDS: Final = frozenset({
    'add', 'rm', 'mv', 'stash', 'restore', 'reset', 'merge', 'rebase',
    'cherry-pick', 'revert', 'commit',
})

# Shell operators that end one simple command and start the next.
COMMAND_SEPARATORS: Final = frozenset({'&&', '||', ';', '|', '&', ';;'})

# Environment assignments that point git at some other repository or index. A
# command carrying one is not analysed further: it is treated as coordinated.
GIT_LOCATION_VARIABLES: Final = ('GIT_DIR=', 'GIT_INDEX_FILE=', 'GIT_WORK_TREE=', 'GIT_COMMON_DIR=')

# Anything that runs the wrappers is exempt: they coordinate internally, and
# taking the lease here as well would leave it held by the hook's own short-lived
# process rather than by the script that is about to do the work.
WRAPPER_PATTERN = re.compile(r'(commit-staged\.sh|build\.py|coord\.py|automation_test\.py)')


def deny(reason):
    """Refuse the tool call and tell the model what to do about it."""
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': reason,
        }
    }))
    sys.exit(0)


def allow_silently():
    sys.exit(0)


def note(context):
    """Let the call through, but put a line in front of the model."""
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'additionalContext': context,
        }
    }))
    sys.exit(0)


def run_coord(*args):
    """Call coord.py. Returns (returncode, stdout, stderr); (None, '', '') if unusable."""
    return coord_calls.run_coord(SESSION_IDENTITY, *args)


def scrubbed_git_environment() -> dict[str, str]:
    """
    The environment for the hook's own git calls, without the variables that point git
    somewhere other than the directory it is run in. The hook can run under a parent that
    sets them (a git hook, for example), and then `-C` alone does not pick the repository.
    """
    return {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}


def index_path_of(directory: str) -> str | None:
    """The absolute, normalised path of the index git uses in directory, or None if none."""
    try:
        completed = subprocess.run(
            ['git', '-C', directory, 'rev-parse', '--path-format=absolute', '--git-path', 'index'],
            capture_output=True,
            text=True,
            timeout=10,
            env=scrubbed_git_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        # No git, or it hung: the caller treats "unknown" as "this repository's index".
        return None
    if completed.returncode != 0 or not completed.stdout.strip():
        return None
    return os.path.normcase(os.path.normpath(completed.stdout.strip()))


def native_path(path: str) -> str:
    """
    A path as Windows Python sees it. Git Bash writes drive paths as `/f/...`; read
    literally on Windows that is a folder on the current drive, which would make a
    command aimed at this repository look like one aimed somewhere else.
    """
    expanded = os.path.expanduser(path)
    msys_drive = re.match(r'^/([A-Za-z])(/|$)', expanded)
    if os.name == 'nt' and msys_drive:
        return f'{msys_drive.group(1)}:/{expanded[len(msys_drive.group(0)):]}'
    return expanded


def nearest_existing_directory(path: str) -> str | None:
    """path itself if it is a directory, else its closest ancestor that is one."""
    candidate = os.path.abspath(path)
    while not os.path.isdir(candidate):
        parent = os.path.dirname(candidate)
        if parent == candidate:
            return None
        candidate = parent
    return candidate


def split_simple_commands(command: str) -> list[list[str]] | None:
    """
    Split a command line into simple commands, each a list of words, or None when the
    line cannot be read reliably (unbalanced quotes, a heredoc, and the like).
    """
    if '<<' in command:
        return None
    lexer = shlex.shlex(command.replace('\n', ' ; '), posix=True, punctuation_chars=';&|')
    lexer.whitespace_split = True
    try:
        tokens = list(lexer)
    except ValueError:
        return None
    commands: list[list[str]] = [[]]
    for token in tokens:
        if token in COMMAND_SEPARATORS:
            commands.append([])
        else:
            commands[-1].append(token)
    return [words for words in commands if words]


def git_invocation_directory(
    words: list[str],
    current_directory: str | None,
    subcommands: frozenset[str] = INDEX_WRITING_SUBCOMMANDS,
) -> tuple[bool, str | None]:
    """
    For one simple command, whether it runs one of the given git subcommands (by
    default every one that writes the index) and the directory git will run in. The
    directory is None when it cannot be known without running the shell (a variable
    in it, or an unknown directory before it).
    """
    position = 0
    while position < len(words) and re.match(r'^[A-Za-z_][A-Za-z0-9_]*=', words[position]):
        if words[position].startswith(GIT_LOCATION_VARIABLES):
            return True, None
        position += 1
    if position >= len(words) or os.path.basename(words[position]).lower() not in ('git', 'git.exe'):
        return False, current_directory

    position += 1
    directory = current_directory
    while position < len(words) and words[position].startswith('-'):
        option = words[position]
        if option in ('-C', '-c') and position + 1 < len(words):
            if option == '-C':
                target = words[position + 1]
                is_unknown = (directory is None or '$' in target)
                directory = (None if is_unknown else os.path.join(directory, native_path(target)))
            position += 2
        else:
            position += 1
    if position >= len(words):
        return False, directory

    subcommand = words[position]
    if subcommand not in subcommands:
        return False, directory

    if subcommand == 'restore':
        return '--staged' in words[position + 1:], directory
    return True, directory


def index_writing_targets(
    command: str,
    session_directory: str,
    subcommands: frozenset[str] = INDEX_WRITING_SUBCOMMANDS,
) -> list[str]:
    """
    The directories to coordinate the index lease in for command, one per distinct
    index it writes.

    Only the git subcommands in subcommands count as writes; the hook after a shell
    command passes `commit` alone, to find the repositories a raw commit ran in.

    Each index-writing git invocation is followed through `git -C <path>` and
    `cd <path> && ...` chains to the directory git will run in, and that directory's
    repository is the one whose lease matters - not the session's. Another repository
    or a linked worktree has its own index (and its own coordination state), and this
    repository reached from somewhere else is still this repository: a session working
    in a second repository that ran `git -C <this repository> add` used to be judged
    against the second repository, found nobody there, and staged into this one while
    another session held its lease.

    Anything the line does not let us work out - a variable in a path, a heredoc,
    `cd -` - adds the session's own directory, which is what every command was
    coordinated on before targets were followed at all. A target that is not inside
    any repository (one created later in the same line) has no index anyone else
    shares and is dropped.
    """
    simple_commands = split_simple_commands(command)
    if simple_commands is None:
        return [session_directory]

    targets: dict[str, str] = {}
    is_any_target_unknown = False
    has_seen_index_write = False
    current_directory: str | None = session_directory
    for words in simple_commands:
        if words[0] == 'cd':
            is_resolvable = (
                len(words) == 2 and
                current_directory is not None and
                '$' not in words[1] and
                words[1] != '-'
            )
            current_directory = (os.path.join(current_directory, native_path(words[1])) if is_resolvable else None)
            continue

        is_index_writing, directory = git_invocation_directory(words, current_directory, subcommands)
        if not is_index_writing:
            continue
        has_seen_index_write = True
        if directory is None:
            is_any_target_unknown = True
            continue
        # A directory created earlier in the same line does not exist yet; git would use
        # whatever repository its nearest existing ancestor belongs to.
        existing_directory = nearest_existing_directory(directory)
        if existing_directory is None:
            is_any_target_unknown = True
            continue
        index_path = index_path_of(existing_directory)
        if index_path is not None:
            targets.setdefault(index_path, existing_directory)

    # The pattern matched but no invocation was read (a git command inside a quoted
    # argument, say): keep coordinating on the session's repository, as before.
    if is_any_target_unknown or not has_seen_index_write:
        session_index = index_path_of(session_directory)
        targets.setdefault(session_index or session_directory, session_directory)
    return list(targets.values())


def other_sessions_present(directory: str) -> bool:
    """
    True when somebody else is working in the repository that contains directory.

    Coordination stays out of the way of a lone session (which is the normal case),
    so every enforcement path below is gated on this.
    """
    code, out, _ = run_coord('sessions', '--repo', directory)
    if code is None:
        return False
    try:
        records = json.loads(out or '[]')
    except Exception:
        return False
    return any(record.get('session') != SESSION_IDENTITY for record in records)


def main():
    global SESSION_IDENTITY
    try:
        payload = json.load(sys.stdin)
    except Exception:
        allow_silently()

    SESSION_IDENTITY = coord_calls.session_identity(payload)
    command = (payload.get('tool_input') or {}).get('command') or ''
    if not command:
        allow_silently()

    if WRAPPER_PATTERN.search(command):
        allow_silently()

    stages_index = bool(INDEX_WRITING_PATTERN.search(command))
    raw_commit = bool(RAW_COMMIT_PATTERN.search(command))
    raw_build = bool(RAW_BUILD_PATTERN.search(command))
    raw_test = bool(RAW_TEST_PATTERN.search(command))

    if not (stages_index or raw_commit or raw_build or raw_test):
        allow_silently()

    if not os.path.isfile(COORD_SCRIPT):
        # The coordinator is gone (broken install). Work continues -
        # but silence here is what turns a dead guard into one nobody notices.
        note('session-coordination: coordinator script not found; '
             'multi-session coordination is NOT active for this command.')

    if raw_build or raw_test:
        _, out, _ = run_coord('inspect', 'build')
        try:
            lease = json.loads(out or '{}')
        except Exception:
            lease = {}
        if lease.get('held') and not lease.get('is_mine'):
            # The name is what another session can message the holder by, for a session that
            # would rather ask than wait.
            holder = lease.get('holder')
            if lease.get('holder_name'):
                holder = f'{holder} (session name: {lease.get("holder_name")})'
            purpose = lease.get('purpose')
            if purpose:
                holder = f'{holder} for "{purpose}"'
            if raw_build:
                deny(f'A build is already running in this repository, started by '
                     f'{holder} (until {lease.get("expires_at")}). '
                     f'Two builds in one working tree collide over the same object and '
                     f'DLL files and usually both fail. Wait for it, or run build.py, '
                     f'which joins the running build instead of starting a second one.')
            deny(f'A build is already running in this repository, started by '
                 f'{holder} (until {lease.get("expires_at")}). '
                 f'UnrealEditor-Cmd would hold the same DLLs that build is about to '
                 f'replace, and the build\'s link step would fail. Wait for it, or run '
                 f'automation_test.py, which waits for the running build instead of '
                 f'starting a test run that collides with it.')
        allow_silently()

    # Only staging and raw commits reach here. The lease is taken in the repository
    # each one writes, which is not always the one the session was started in:
    # `git -C <another repository or worktree> add` must not hold this repository's
    # index, and `git -C <this repository> add` from somewhere else must.
    session_directory = payload.get('cwd') or os.getcwd()
    for target_directory in index_writing_targets(command, session_directory):
        if not other_sessions_present(target_directory):
            # Alone in that repository. Record presence so the next session can see
            # this one, and otherwise behave exactly as if none of this existed.
            run_coord('touch-edit', '--repo', target_directory)
            continue

        exit_code, _, error_output = run_coord(
            'acquire', 'index',
            '--ttl', str(INDEX_LEASE_TTL_SECONDS),
            '--purpose', 'staging and committing',
            '--repo', target_directory,
        )
        if exit_code == 3:
            deny(f'The git index of {target_directory} is held by another session right now '
                 f'({(error_output or "").strip()}). Staging while that session is between '
                 f'`git add` and its commit would put your files into its commit. '
                 f'Wait for it to finish, then retry. '
                 f'The status skill of session-coordination shows who holds it.')
        # code 0 (acquired, or coordination unavailable and failing open) proceeds.

    allow_silently()


if __name__ == '__main__':
    main()
