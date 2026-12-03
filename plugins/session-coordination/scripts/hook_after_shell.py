"""Hook that runs after a shell command: give the git index lease back once a raw commit has emptied the index.

The hook before a shell command takes the index lease when staging starts and
before a raw `git commit`. Only the commit wrapper of the git-workflow pack gave
it back, so a raw commit left the lease in place for its whole lifetime and
refused every other session's staging until it expired.

After a command that ran `git commit` outside the wrapper, this hook gives the
lease back in each repository the commit ran in, but only when both hold:

  1. this session holds that repository's index lease, and
  2. nothing is left staged in that repository's index.

The second condition stands in for "the commit succeeded". Harnesses do not agree
on how the outcome of a command reaches this hook, while the index says what the
lease protects: a failed or partial commit leaves something staged, and the
session keeps the lease while it fixes things and retries. Giving the lease back
with an empty index is safe whatever the command did, because the next staging
command takes it again before it runs.

The hook never stands in the way of the tool's result: it prints nothing to
standard output, ends with exit code 0 whatever happens, and reports a failure on
standard error in one line. A command that is not a raw commit costs one regular
expression.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from typing import Final

import coord_calls
import hook_before_shell

# The only git subcommand whose repositories this hook looks at.
_COMMIT_SUBCOMMANDS: Final = frozenset({"commit"})

# Seconds the hook waits for git to compare the index with HEAD.
_GIT_TIMEOUT_SECONDS: Final = 10


def read_hook_input() -> object:
    """Return the hook input, or None when it cannot be read as JSON.

    Read as bytes and decoded as UTF-8: on Windows the standard input otherwise
    uses the system code page.
    """
    try:
        return json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except (OSError, ValueError):
        return None


def shell_command(hook_input: object) -> str:
    """Return the command line the shell tool ran, or an empty text when the input names none."""
    if not isinstance(hook_input, dict):
        return ""

    tool_input = hook_input.get("tool_input")
    command = (tool_input.get("command") if isinstance(tool_input, dict) else None)
    return (command if isinstance(command, str) else "")


def holds_index_lease(identity: str | None, directory: str) -> bool:
    """Return whether the calling session holds the index lease of the repository that contains directory."""
    exit_code, standard_output, _ = coord_calls.run_coord(identity, "inspect", "index", "--repo", directory)
    if exit_code != 0:
        return False

    try:
        lease = json.loads(standard_output or "{}")
    except ValueError:
        return False

    return (isinstance(lease, dict) and lease.get("is_mine") is True)


def is_index_empty(directory: str) -> bool:
    """Return whether nothing is staged in the index of the repository that contains directory.

    Anything git cannot answer (no git, a timeout, a broken repository) counts as
    "something is staged", which keeps the lease until it expires as before.
    """
    try:
        completed_process = subprocess.run(
            ["git", "-C", directory, "diff", "--cached", "--quiet"],
            capture_output=True,
            timeout=_GIT_TIMEOUT_SECONDS,
            env=hook_before_shell.scrubbed_git_environment(),
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False

    return (completed_process.returncode == 0)


def release_after_commit(hook_input: object) -> None:
    """Give back the index lease of every repository a raw commit in the hook input emptied."""
    command = shell_command(hook_input)
    if not command:
        return

    # The wrappers give the lease back themselves, and the hook before the command left them alone.
    if hook_before_shell.WRAPPER_PATTERN.search(command):
        return

    if not hook_before_shell.RAW_COMMIT_PATTERN.search(command):
        return

    identity = coord_calls.session_identity(hook_input)
    input_directory = (hook_input.get("cwd") if isinstance(hook_input, dict) else None)
    session_directory = (input_directory if isinstance(input_directory, str) and input_directory else os.getcwd())
    for target_directory in hook_before_shell.index_writing_targets(command, session_directory, _COMMIT_SUBCOMMANDS):
        if (
            holds_index_lease(identity, target_directory) and
            is_index_empty(target_directory)
        ):
            coord_calls.run_coord(identity, "release", "index", "--repo", target_directory)


def main() -> None:
    """Read the hook input and give back the leases a raw commit no longer needs; never fail the tool call."""
    try:
        release_after_commit(read_hook_input())
    except Exception as error:  # noqa: BLE001
        # Broad on purpose: whatever goes wrong here, the command has already run. A lease that was
        # not given back expires on its own, as it did before this hook existed.
        print(f"session-coordination: could not give back the index lease ({error})", file=sys.stderr)

    sys.exit(0)


if __name__ == "__main__":
    main()
