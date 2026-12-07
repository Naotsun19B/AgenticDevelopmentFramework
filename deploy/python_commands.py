"""Find the command that starts Python on this machine.

Hooks, editor tasks and the plugins of the development environments start the
launcher with a command that names Python. Windows installs that command as
``python``, while a fresh Ubuntu or macOS has only ``python3``. The deploy finds
which of them starts Python here, writes it into everything it generates, and
records it for the code that starts Python later on its own (a Paseo plugin, a
VS Code extension, the scripts the launcher runs).

A name is kept rather than the absolute path of the interpreter, so that the
commands keep working when Python is updated in place and read the same on
every machine that has the same name.

A command is accepted only when it really runs a Python new enough for the
packs. The name alone proves nothing: on Windows ``python3`` may be the stub
that only opens the Microsoft Store.
"""

from __future__ import annotations

import shutil
import subprocess
from collections.abc import Callable
from typing import Final

# Command that starts Python when nothing else is known, as every earlier deploy wrote it.
DEFAULT_PYTHON_COMMAND: Final = "python"

# Commands tried in order. The first keeps the commands of a machine that has it unchanged.
PYTHON_CANDIDATES: Final = (DEFAULT_PYTHON_COMMAND, "python3")

# Oldest Python the packs run on.
MINIMUM_PYTHON_VERSION: Final = (3, 12)

# How long one candidate may take to report its version.
_PROBE_TIMEOUT_SECONDS: Final = 10

# Program the candidate runs: it prints "ok" when it is new enough.
_PROBE_PROGRAM: Final = f"import sys; print('ok' if sys.version_info >= {MINIMUM_PYTHON_VERSION!r} else 'old')"


def find_python_command(
    find_program: Callable[[str], str | None] = shutil.which,
    is_new_enough: Callable[[str], bool] | None = None,
) -> str | None:
    """Return the first candidate command that starts a new enough Python, or None when none does."""
    probe = (is_new_enough if is_new_enough is not None else _runs_new_enough_python)
    for candidate in PYTHON_CANDIDATES:
        program_path = find_program(candidate)
        if program_path is not None and probe(program_path):
            return candidate

    return None


def _runs_new_enough_python(program_path: str) -> bool:
    """Return whether a program is a Python of at least the minimum version."""
    try:
        completed_process = subprocess.run(
            [program_path, "-c", _PROBE_PROGRAM],
            capture_output=True,
            text=True,
            timeout=_PROBE_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False

    return completed_process.returncode == 0 and completed_process.stdout.strip() == "ok"
