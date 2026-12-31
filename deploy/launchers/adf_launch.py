"""Run a script of an installed pack, addressed by pack name.

Usage:

    python adf_launch.py <pack> <script path relative to the pack> [arguments ...]
    python adf_launch.py --locate <pack> <script path relative to the pack>

The second form runs nothing. It prints the path of the script and exits with
0, or prints nothing and exits with 1 when the script is not installed. A
script uses it to learn whether an optional pack is there before it relies on
that pack.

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
import shutil
import subprocess
import sys
import urllib.parse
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

# Variable that tells a script the names of the environment variables through which the installed
# harnesses pass the identifier of the session to the processes they start, separated by commas.
SESSION_ID_VARIABLES_VARIABLE: Final = "ADF_SESSION_ID_VARIABLES"

# Variable that tells a script the directories in which the installed harnesses keep one JSON record
# per live session, separated like the entries of the executable search path.
SESSION_RECORD_DIRECTORIES_VARIABLE: Final = "ADF_SESSION_RECORD_DIRECTORIES"

# Variable that tells a script the directories in which the installed harnesses keep what their agents
# remember across sessions, separated like the entries of the executable search path. A path part that
# is a single asterisk stands for every directory at that place.
MEMORY_DIRECTORIES_VARIABLE: Final = "ADF_MEMORY_DIRECTORIES"

# Variable that tells a script where this launcher is, so that it can run a script of another pack.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# Variable that tells a script the command that starts Python on this machine ("python" or "python3"),
# so that a shell script can run the launcher, and a script can write a command others will run.
PYTHON_VARIABLE: Final = "ADF_PYTHON"

# Facts about this machine the deploy recorded, relative to the user data area that holds this file's directory.
_RUNTIME_FACTS_PATH: Final = ("dist", "runtime.json")

# Key of the runtime facts that names the command that starts Python.
_RUNTIME_PYTHON_KEY: Final = "python"

# Command that starts Python when the deploy recorded none, as every earlier deploy wrote it.
_DEFAULT_PYTHON_COMMAND: Final = "python"

# Variable that names the POSIX shell to run shell scripts with, for a machine where the default
# lookup finds the wrong one.
SHELL_VARIABLE: Final = "ADF_BASH"

# Program that runs each kind of script that is neither Python nor a shell script.
_INTERPRETERS: Final = {".js": "node", ".mjs": "node", ".cjs": "node", ".ts": "node"}

# Module Node loads before a TypeScript script. The packs' shared modules import each other the way a
# bundler accepts, by a relative path without a file extension, and Node alone resolves no such path.
# The hook tries the TypeScript file of that name, then the JavaScript one, as the packs' tests do.
_TYPESCRIPT_RESOLVER: Final = (
    "import { existsSync } from 'node:fs';"
    "import * as nodeModule from 'node:module';"
    "import { fileURLToPath, pathToFileURL } from 'node:url';"
    "if (nodeModule.registerHooks) {"
    " nodeModule.registerHooks({ resolve(specifier, context, nextResolve) {"
    "  if (specifier.startsWith('.') && context.parentURL && !/\\.[cm]?[jt]s$/.test(specifier)) {"
    "   for (const extension of ['.ts', '.js']) {"
    "    const candidatePath = fileURLToPath(new URL(specifier + extension, context.parentURL));"
    "    if (existsSync(candidatePath)) { return { url: pathToFileURL(candidatePath).href, shortCircuit: true }; }"
    "   }"
    "  }"
    "  return nextResolve(specifier, context);"
    " } });"
    "}"
)

# Options Node gets before a script, by the script's suffix.
_INTERPRETER_OPTIONS: Final = {".ts": ("--import", "data:text/javascript," + urllib.parse.quote(_TYPESCRIPT_RESOLVER))}

# Suffix of the scripts that a POSIX shell runs.
_SHELL_SUFFIX: Final = ".sh"

# First argument that asks where a script is instead of running it.
LOCATE_OPTION: Final = "--locate"

# What the launcher prints when it is called with too few arguments.
_USAGE: Final = (
    "usage: adf_launch.py <pack> <script> [arguments ...]\n"
    "       adf_launch.py --locate <pack> <script>"
)


def user_data_root() -> Path:
    """Return the user data area this launcher is installed in."""
    return Path(__file__).resolve().parent.parent


def packs_root() -> Path:
    """Return the directory that holds the installed packs."""
    return user_data_root().joinpath(*_PACKS_DIRECTORY)


def harness_environment(facts_path: Path) -> dict[str, str]:
    """Return the variables that describe the installed harnesses.

    Pack scripts carry no knowledge of any harness. What they need to know
    about the harnesses - how to recognise the agent process, where the agent
    keeps what it remembers - reaches them through these variables. A missing
    or unreadable facts file yields no variables: the script then reports
    what it cannot find, which is better than the launcher refusing to run it.
    """
    try:
        facts_document: Any = json.loads(facts_path.read_text(encoding="utf-8"))
        harness_facts = list(facts_document["harnesses"].values())
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return {}

    process_names: list[str] = []
    pid_variables: list[str] = []
    session_id_variables: list[str] = []
    record_directories: list[str] = []
    memory_directories: list[str] = []
    for facts in harness_facts:
        session_facts = (facts.get("session", {}) if isinstance(facts, dict) else {})
        memory_facts = (facts.get("memory", {}) if isinstance(facts, dict) else {})
        if isinstance(memory_facts, dict) and isinstance(memory_facts.get("directories"), list):
            memory_directories.extend(
                memory_directory
                for memory_directory in memory_facts["directories"]
                if isinstance(memory_directory, str)
            )
        process_names.extend(session_facts.get("processNames", []))
        for fact_key, collected_values in (
            ("shellPidVariable", pid_variables),
            ("shellSessionIdVariable", session_id_variables),
            ("recordsDirectory", record_directories),
        ):
            fact_value = session_facts.get(fact_key, "")
            if fact_value:
                collected_values.append(fact_value)

    return {
        SESSION_PROCESS_NAMES_VARIABLE: ",".join(process_names),
        SESSION_PID_VARIABLES_VARIABLE: ",".join(pid_variables),
        SESSION_ID_VARIABLES_VARIABLE: ",".join(session_id_variables),
        SESSION_RECORD_DIRECTORIES_VARIABLE: os.pathsep.join(record_directories),
        MEMORY_DIRECTORIES_VARIABLE: os.pathsep.join(memory_directories),
    }


def python_command(facts_path: Path) -> str:
    """Return the command that starts Python on this machine, as the deploy recorded it.

    A missing or unreadable record yields "python", the command every deploy wrote before it
    recorded one. The record is read the way the Paseo, VS Code and Claude Code readers read it:
    a byte order mark is dropped, the command is trimmed, and one of spaces only counts as none.
    """
    try:
        # "utf-8-sig" drops a byte order mark, which json.loads would reject.
        facts_document: Any = json.loads(facts_path.read_text(encoding="utf-8-sig"))
        recorded_command = facts_document[_RUNTIME_PYTHON_KEY]
    except (OSError, ValueError, KeyError, TypeError):
        return _DEFAULT_PYTHON_COMMAND

    if not isinstance(recorded_command, str) or not recorded_command.strip():
        return _DEFAULT_PYTHON_COMMAND

    return recorded_command.strip()


def resolve_script(root: Path, pack_name: str, script_path: str) -> Path | None:
    """Return the script inside the pack, or None when it is missing or escapes the packs directory."""
    resolved_root = root.resolve()
    candidate_path = (resolved_root / pack_name / script_path).resolve()
    if resolved_root not in candidate_path.parents or not candidate_path.is_file():
        return None

    return candidate_path


def shell_command() -> str:
    """Return the POSIX shell that runs shell scripts.

    On Windows the name ``bash`` may resolve to the launcher of the Windows Subsystem for Linux,
    which runs the script inside another system. The shell that comes with Git is used instead,
    found next to the ``git`` command.
    """
    configured_shell = os.environ.get(SHELL_VARIABLE, "")
    if configured_shell:
        return configured_shell

    if sys.platform == "win32":
        git_command = shutil.which("git")
        if git_command is not None:
            # git.exe lies in "<Git>/cmd" or "<Git>/mingw64/bin"; the shell is "<Git>/bin/bash.exe".
            for git_root in Path(git_command).resolve().parents:
                candidate_shell = git_root / "bin" / "bash.exe"
                if candidate_shell.is_file():
                    return str(candidate_shell)

    return "bash"


def find_script(pack_name: str, script_path: str) -> Path | None:
    """Return the script of an installed pack, or None when that pack or script is not installed."""
    return resolve_script(packs_root(), pack_name, script_path)


def locate(arguments: list[str]) -> int:
    """Print where the requested script is and return whether it was found.

    Absence is an answer here, not a failure of the launcher, so nothing is
    written to standard error for it: the caller asked precisely because the
    pack may not be installed.
    """
    if len(arguments) != 2:
        print(_USAGE, file=sys.stderr)
        return EXIT_LAUNCH_FAILURE

    resolved_script = find_script(arguments[0], arguments[1])
    if resolved_script is None:
        return EXIT_LAUNCH_FAILURE

    print(resolved_script)
    return 0


def main(arguments: list[str]) -> int:
    """Run the requested script and return its exit code."""
    if arguments[:1] == [LOCATE_OPTION]:
        return locate(arguments[1:])

    if len(arguments) < 2:
        print(_USAGE, file=sys.stderr)
        return EXIT_LAUNCH_FAILURE

    pack_name, script_path, *script_arguments = arguments
    resolved_script = find_script(pack_name, script_path)
    if resolved_script is None:
        print(f"adf_launch: no script {script_path!r} in installed pack {pack_name!r}", file=sys.stderr)
        return EXIT_LAUNCH_FAILURE

    os.environ[LAUNCHER_VARIABLE] = str(Path(__file__).resolve())

    # A value the caller has already set wins, so that a test or a user can pin the facts.
    for variable_name, value in harness_environment(user_data_root().joinpath(*_HARNESS_FACTS_PATH)).items():
        os.environ.setdefault(variable_name, value)

    os.environ.setdefault(PYTHON_VARIABLE, python_command(user_data_root().joinpath(*_RUNTIME_FACTS_PATH)))

    # Attach only the roots of managed tasks, before they start any children.
    task_names = {
        ("unreal-toolbox", "build.py"): "Build",
        ("unreal-toolbox", "automation_test.py"): "AutomationTest",
        ("unreal-plugin-release", "build_plugin.py"): "BuildPlugin",
    }
    task_name = task_names.get((pack_name, resolved_script.name))
    controller = user_data_root() / "bin" / "resource_control.py"
    if os.name == "nt" and task_name and not os.environ.get("ADF_CPU_JOB") and controller.is_file():
        try:
            runpy.run_path(str(controller))["start"](user_data_root(), task_name)
        except (OSError, ValueError, RuntimeError) as error:
            print(f"Resource Control: {error}", file=sys.stderr)

    interpreter = (
        shell_command()
        if resolved_script.suffix == _SHELL_SUFFIX
        else _INTERPRETERS.get(resolved_script.suffix)
    )
    if interpreter is not None:
        try:
            interpreter_options = _INTERPRETER_OPTIONS.get(resolved_script.suffix, ())
            completed_process = subprocess.run(
                [interpreter, *interpreter_options, str(resolved_script), *script_arguments],
                check=False,
            )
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
