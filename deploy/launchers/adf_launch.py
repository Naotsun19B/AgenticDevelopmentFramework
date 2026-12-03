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

# Variable that names the POSIX shell to run shell scripts with, for a machine where the default
# lookup finds the wrong one.
SHELL_VARIABLE: Final = "ADF_BASH"

# File in which the user lists packs that are not installed here but still live at another place,
# relative to the user data area. It bridges the time until those packs are installed.
_LEGACY_PACKS_PATH: Final = ("config", "legacy-packs.json")

# Program that runs each kind of script that is neither Python nor a shell script.
_INTERPRETERS: Final = {".js": "node", ".mjs": "node", ".cjs": "node", ".ts": "node"}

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


def resolve_script(root: Path, pack_name: str, script_path: str) -> Path | None:
    """Return the script inside the pack, or None when it is missing or escapes the packs directory."""
    resolved_root = root.resolve()
    candidate_path = (resolved_root / pack_name / script_path).resolve()
    if resolved_root not in candidate_path.parents or not candidate_path.is_file():
        return None

    return candidate_path


def legacy_pack_roots(config_path: Path) -> dict[str, Path]:
    """Return the directories of the packs the user lists as living outside the installed packs.

    The file maps a pack name to the directory that holds that pack's ``scripts`` folder. It is
    the user's own file: the framework never writes it. A missing or unreadable file lists nothing.
    """
    try:
        config_document: Any = json.loads(config_path.read_text(encoding="utf-8"))
        listed_packs = config_document["packs"]
        return {
            pack_name: Path(pack_directory)
            for pack_name, pack_directory in listed_packs.items()
            if isinstance(pack_directory, str)
        }
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return {}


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
    """Return the script of an installed pack or, failing that, of a pack listed as living elsewhere."""
    resolved_script = resolve_script(packs_root(), pack_name, script_path)
    if resolved_script is not None:
        return resolved_script

    legacy_root = legacy_pack_roots(user_data_root().joinpath(*_LEGACY_PACKS_PATH)).get(pack_name)
    if legacy_root is None or not legacy_root.is_dir():
        return None

    # The listed directory is the whole of what the user vouched for, so the script must lie below it.
    resolved_root = legacy_root.resolve()
    candidate_path = (resolved_root / script_path).resolve()
    if resolved_root not in candidate_path.parents or not candidate_path.is_file():
        return None

    return candidate_path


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

    interpreter = (
        shell_command()
        if resolved_script.suffix == _SHELL_SUFFIX
        else _INTERPRETERS.get(resolved_script.suffix)
    )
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
