"""Run a script of an installed pack, addressed by pack name.

Usage:

    python adf_launch.py <pack> <script path relative to the pack> [arguments ...]

Everything outside a harness's own plugin loader - hook definitions, editor
tasks, other tools - calls pack scripts through this file instead of through
the path of the script. The command they hold then never changes when a pack
is updated or moved, which matters where a harness asks the user to approve a
hook command again whenever its text changes.

The launcher is copied into the user data area and must keep working on its
own: it uses the standard library only and finds the packs relative to itself.
Standard input, standard output and the exit code belong to the script.
"""

from __future__ import annotations

import json
import os
import runpy
import subprocess
import sys
from pathlib import Path
from typing import Any, Final

# Exit code when the launcher itself cannot run the script. It is deliberately
# not a code any harness reads as "block": a broken installation must not stop
# the agent's work.
EXIT_LAUNCH_FAILURE: Final = 1

# Directory of the installed packs, relative to the user data area that holds this file's directory.
_PACKS_DIRECTORY: Final = ("dist", "packs")

# Facts about the installed harnesses, relative to the user data area that holds this file's directory.
_HARNESS_FACTS_PATH: Final = ("dist", "harnesses.json")

# Variable that tells a script the executable names of the agent processes of every installed
# harness, separated by commas. A script uses it to find the agent session it was started from.
SESSION_PROCESS_NAMES_VARIABLE: Final = "ADF_SESSION_PROCESS_NAMES"

# Variable that tells a script the names of the environment variables through which the installed
# harnesses pass the PID of the agent process to the processes of their shell tool, separated by commas.
SESSION_PID_VARIABLES_VARIABLE: Final = "ADF_SESSION_PID_VARIABLES"

# Program that runs each kind of script that is not Python.
_INTERPRETERS: Final = {".js": "node", ".mjs": "node", ".cjs": "node", ".ts": "node"}


def user_data_root() -> Path:
    """Return the user data area this launcher is installed in."""
    return Path(__file__).resolve().parent.parent


def packs_root() -> Path:
    """Return the directory that holds the installed packs."""
    return user_data_root().joinpath(*_PACKS_DIRECTORY)


def session_environment(facts_path: Path) -> dict[str, str]:
    """Return the variables that describe the agent sessions of the installed harnesses.

    Pack scripts carry no knowledge of any harness. What they need to know
    about the harnesses - here, how to recognise the agent process - reaches
    them through these variables. A missing or unreadable facts file yields
    no variables: the script then reports that it cannot find its session,
    which is better than the launcher refusing to run it.
    """
    try:
        facts_document: Any = json.loads(facts_path.read_text(encoding="utf-8"))
        harness_facts = list(facts_document["harnesses"].values())
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return {}

    process_names: list[str] = []
    pid_variables: list[str] = []
    for facts in harness_facts:
        session_facts = (facts.get("session", {}) if isinstance(facts, dict) else {})
        process_names.extend(session_facts.get("processNames", []))
        shell_pid_variable = session_facts.get("shellPidVariable", "")
        if shell_pid_variable:
            pid_variables.append(shell_pid_variable)

    return {
        SESSION_PROCESS_NAMES_VARIABLE: ",".join(process_names),
        SESSION_PID_VARIABLES_VARIABLE: ",".join(pid_variables),
    }


def resolve_script(root: Path, pack_name: str, script_path: str) -> Path | None:
    """Return the script inside the pack, or None when it is missing or escapes the packs directory."""
    resolved_root = root.resolve()
    candidate_path = (resolved_root / pack_name / script_path).resolve()
    if resolved_root not in candidate_path.parents or not candidate_path.is_file():
        return None

    return candidate_path


def main(arguments: list[str]) -> int:
    """Run the requested script and return its exit code."""
    if len(arguments) < 2:
        print("usage: adf_launch.py <pack> <script> [arguments ...]", file=sys.stderr)
        return EXIT_LAUNCH_FAILURE

    pack_name, script_path, *script_arguments = arguments
    resolved_script = resolve_script(packs_root(), pack_name, script_path)
    if resolved_script is None:
        print(f"adf_launch: no script {script_path!r} in installed pack {pack_name!r}", file=sys.stderr)
        return EXIT_LAUNCH_FAILURE

    # A value the caller has already set wins, so that a test or a user can pin the facts.
    for variable_name, value in session_environment(user_data_root().joinpath(*_HARNESS_FACTS_PATH)).items():
        os.environ.setdefault(variable_name, value)

    interpreter = _INTERPRETERS.get(resolved_script.suffix)
    if interpreter is not None:
        try:
            completed_process = subprocess.run([interpreter, str(resolved_script), *script_arguments], check=False)
        except OSError as error:
            print(f"adf_launch: cannot start {interpreter}: {error}", file=sys.stderr)
            return EXIT_LAUNCH_FAILURE

        return completed_process.returncode

    # A Python script runs in this interpreter: starting a second one would
    # double the start-up time of every hook.
    sys.argv = [str(resolved_script), *script_arguments]
    sys.path.insert(0, str(resolved_script.parent))
    try:
        runpy.run_path(str(resolved_script), run_name="__main__")
    except SystemExit as exit_request:
        exit_code = exit_request.code
        if exit_code is None:
            return 0

        if isinstance(exit_code, int):
            return exit_code

        # A script that exits with a message means failure, as the interpreter itself treats it.
        print(exit_code, file=sys.stderr)
        return EXIT_LAUNCH_FAILURE

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
