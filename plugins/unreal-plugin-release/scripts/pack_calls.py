"""How the scripts of this pack reach the scripts of other packs, and who they say they are.

This pack works on its own. One thing it does is better with another pack
beside it: a plugin build takes a lease on the engine installation from the
coordinator of the session-coordination pack, so that it does not make another
session's build wait unseen inside UnrealBuildTool. That pack is not required,
so every call starts with the question "is it there", and the answer "no" is
the ordinary single-session case rather than an error.

The module is the same as the one of that name in the unreal-toolbox pack.
Packs do not import from each other, so each carries its own copy.

Other packs are reached through the framework's launcher and never through a
path: where a pack is installed is the launcher's knowledge. The launcher tells
the scripts it starts where it is, in an environment variable. A script that
was started some other way has no launcher, and then no other pack either.
"""

from __future__ import annotations

import functools
import os
import subprocess
import sys
import time
from typing import Final

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# First argument that asks the launcher where a script is instead of running it.
_LOCATE_OPTION: Final = "--locate"

# Variables in which the launcher lists the environment variables that carry the session's
# identifier and the agent's pid, in the order the coordinator itself tries them.
_SESSION_VARIABLE_LISTS: Final = ("ADF_SESSION_ID_VARIABLES", "ADF_SESSION_PID_VARIABLES")

# Seconds the launcher may take to answer where a script is.
_LOCATE_TIMEOUT_SECONDS: Final = 30


def launcher_path() -> str | None:
    """Return the launcher this process was started by, or None when it was started some other way."""
    configured_launcher = os.environ.get(LAUNCHER_VARIABLE, "").strip()
    if configured_launcher and os.path.isfile(configured_launcher):
        return configured_launcher

    return None


@functools.lru_cache(maxsize=None)
def _is_located(launcher: str, pack_name: str, script_path: str) -> bool:
    """Ask the given launcher whether the script is installed. The answer cannot change while one script runs."""
    try:
        completed_process = subprocess.run(
            [sys.executable, launcher, _LOCATE_OPTION, pack_name, script_path],
            capture_output=True,
            text=True,
            timeout=_LOCATE_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False

    return completed_process.returncode == 0


def is_script_installed(pack_name: str, script_path: str) -> bool:
    """Return whether the script of another pack can be run from here."""
    launcher = launcher_path()
    return launcher is not None and _is_located(launcher, pack_name, script_path)


def script_command(pack_name: str, script_path: str) -> list[str] | None:
    """Return the command that runs the script of another pack, or None when it cannot be run from here."""
    launcher = launcher_path()
    if launcher is None or not _is_located(launcher, pack_name, script_path):
        return None

    return [sys.executable, launcher, pack_name, script_path]


def named_session_value() -> str | None:
    """Return what the agent's own environment says about the calling session, or None when it says nothing.

    The names of the variables differ between agents, so they are not written
    here: the launcher lists them. The identifier of the session comes before
    the pid of the agent, which is the order the coordinator uses for itself,
    so that a build and the hooks of the same session agree on who they are.
    """
    for list_variable in _SESSION_VARIABLE_LISTS:
        for variable_name in os.environ.get(list_variable, "").split(","):
            session_value = (os.environ.get(variable_name.strip(), "").strip() if variable_name.strip() else "")
            if session_value:
                return session_value

    return None


def session_identity() -> str:
    """Return one identity for this process, to be passed to every call of the coordinator it makes.

    The coordinator runs as a fresh process per call, so it cannot recognise a
    caller that has no session environment: the identity it falls back to is
    derived from the clock and differs between the call that takes a lease and
    the call that releases it. The lease is then orphaned until it expires, and
    the next run in the same tree is blocked by a holder that is really the
    same terminal a few minutes earlier. Runs started outside an agent - an
    editor task, a plain shell - are exactly the callers with no session
    environment, so they would hit this every time.

    The calling script outlives all of its coordinator calls, so it is the
    right place to fix the identity: derive it once, pass it to every call.
    """
    return named_session_value() or f"pid-{os.getpid()}-{int(time.time())}"
