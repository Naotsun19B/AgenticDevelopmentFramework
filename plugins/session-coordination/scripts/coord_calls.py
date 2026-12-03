"""How the hook scripts of this pack reach coord.py, and who they say they are.

A hook is a new process for every tool call, and so is every coord.py it
starts. What ties those processes to one session is the identity they pass
along, so it is decided in one place, here, for every hook of the pack.

The identity comes from the same sources coord.py itself reads, in the same
order, with one addition at the end: the session identifier the agent wrote
into the hook's input. An agent that sets no environment variable for its
session still tells its hooks which session is calling, and without that
fallback each hook call of such an agent would look like a different session.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import Final

# The coordinator every hook calls: the copy beside this file. The launcher runs all scripts of the
# pack from one installed copy, so this is the same file the build and commit wrappers reach.
COORD_SCRIPT: Final = Path(__file__).resolve().with_name("coord.py")

# Variables in which the launcher lists the environment variables that carry the session's
# identifier and the agent's pid, in the order coord.py tries them.
_SESSION_VARIABLE_LISTS: Final = ("ADF_SESSION_ID_VARIABLES", "ADF_SESSION_PID_VARIABLES")

# Key of the hook input that holds the identifier of the calling session.
_INPUT_SESSION_KEY: Final = "session_id"

# Seconds a hook waits for coord.py. A hook must never hold up a tool call for long.
_COORD_TIMEOUT_SECONDS: Final = 20


def session_identity(hook_input: object) -> str | None:
    """Return the identity coord.py should know the calling session by, or None when nothing names one."""
    for list_variable in _SESSION_VARIABLE_LISTS:
        for variable_name in os.environ.get(list_variable, "").split(","):
            session_value = (os.environ.get(variable_name.strip(), "").strip() if variable_name.strip() else "")
            if session_value:
                return session_value

    input_session = (hook_input.get(_INPUT_SESSION_KEY) if isinstance(hook_input, dict) else None)
    if isinstance(input_session, str) and input_session.strip():
        return input_session.strip()

    return None


def run_coord(identity: str | None, *arguments: str) -> tuple[int | None, str, str]:
    """Call coord.py as the given session.

    Returns the exit code, standard output and standard error. The exit code
    is None when coord.py could not be run at all, which every caller treats
    as "coordination unavailable" and lets the tool call through.
    """
    identity_arguments = (["--session-id", identity] if identity else [])
    try:
        completed_process = subprocess.run(
            [sys.executable, str(COORD_SCRIPT), *arguments, *identity_arguments],
            capture_output=True,
            text=True,
            timeout=_COORD_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None, "", ""

    return completed_process.returncode, completed_process.stdout, completed_process.stderr
