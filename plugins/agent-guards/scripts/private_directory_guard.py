"""Before-tool hook for shell commands: keep out of the person's private directories.

The case this exists for: asked to find a file, the agent searched the whole home
directory and walked into the folder where the phone link mirrors the person's
phone, and into cloud storage. The harness's own deny rules covered the file
tools, but not a shell command such as ``find ~ -name ...``, and a deny rule
that named the phone folder by a name it does not have never matched at all.

Which directories are private is the person's choice, so the pack names none.
They are listed in the user data area (the directory named by ADF_HOME, by
default .adf below the home directory), in ``config/agent-guards.json``::

    {
      "privateDirectories": ["~/CrossDevice", "~/OneDrive"]
    }

With no list the guard does nothing. With one, a shell command is denied when

- one of its words is a path inside a private directory (``cat ~/OneDrive/a.txt``,
  ``cd ~/CrossDevice``), or
- it searches or lists recursively from a directory that contains a private
  directory (``find ~ -name x``, ``grep -r x /c/Users``, ``ls -R .`` run in the
  home directory). The way out is a narrower starting directory.

Paths are compared after resolving ``~``, ``$HOME``, ``$USERPROFILE``, the Git Bash
drive form (``/c/...``), backslashes, ``..`` and the case Windows ignores. Case is
ignored on every system, which on a case-sensitive one can only deny more. A
relative path is resolved against the command's working directory, followed
through ``cd`` within the command. A heredoc body is data (a commit message, a
document) and is not read, and neither is code inside a script: this stops the
ordinary shell commands an agent reaches for, not a determined program.

Contract with the harness: the payload arrives as JSON on standard input with the
shell command at ``tool_input.command`` and the working directory at ``cwd``. The
process always exits with code 0. To deny the command it prints one JSON object
that denies the tool call and carries the reason; to allow it, it prints nothing.
A payload or settings file that cannot be read lets the command through.
"""

from __future__ import annotations

import fnmatch
import json
import os
import re
import shlex
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from hook_io import EXIT_SUCCESS, read_payload, shell_command_of, write_output

# Name of the hook event, as the harnesses spell it in the hook output.
_HOOK_EVENT_NAME: Final = "PreToolUse"

# Environment variable that moves the user data area.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# The settings file, relative to the user data area.
SETTINGS_FILE: Final = "config/agent-guards.json"

# Key of the settings file that lists the private directories.
SETTINGS_KEY: Final = "privateDirectories"

# Denial for a command that names a path inside a private directory.
_REACH_MESSAGE: Final = (
    "Command denied: {path} is inside {private}, a directory the user has made private "
    "(listed in {settings}). Do not read, list or search it. "
    "If what you need is there, ask the user for it."
)

# Denial for a command that walks down into a private directory.
_SWEEP_MESSAGE: Final = (
    "Command denied: it searches {start} recursively, and that contains {private}, "
    "a directory the user has made private (listed in {settings}). "
    "Start from a narrower directory that does not contain it, such as the project directory."
)

# Spellings of the home directory at the start of a path, in lower case.
_HOME_PREFIXES: Final = (
    "~",
    "$home",
    "${home}",
    "$userprofile",
    "${userprofile}",
    "%userprofile%",
    "$env:userprofile",
    "$env:home",
)

# A drive path: "c:" or "c:/...".
_DRIVE_PATH: Final = re.compile(r"^([a-z]):(?:/|$)")

# A drive in the POSIX form of Git Bash, Cygwin and WSL: "/c/...", "/cygdrive/c/...", "/mnt/c/...".
_POSIX_DRIVE_PATH: Final = re.compile(r"^/(?:cygdrive/|mnt/)?([a-z])(?:/|$)")

# First part of a path below the root of a POSIX file system, where a Windows path has its drive.
POSIX_ROOT: Final = "/"

# Whether a path from "/" is a real path. On Windows only Git Bash spells one ("/tmp" of its own
# install), and this guard cannot place it; elsewhere it is where everything is, the home included.
_IS_POSIX_ROOT_A_PATH: Final = (os.name != "nt")

# A heredoc, from its opening marker to the line that closes it.
_HEREDOC: Final = re.compile(r"<<-?\s*(['\"]?)(\w+)\1.*?^\2$", re.DOTALL | re.MULTILINE)

# Characters the shell lexer returns as their own words: they separate commands.
_PUNCTUATION: Final = frozenset("();<>|&")

# Words in front of the program that only change how it runs.
_PREFIX_WORDS: Final = frozenset(("sudo", "env", "time", "command", "nice", "nohup", "exec", "xargs", "timeout"))

# Programs that change the working directory for the commands after them.
_DIRECTORY_CHANGERS: Final = frozenset(("cd", "pushd", "chdir", "set-location", "sl"))

# Programs that always walk down from their starting directories.
_ALWAYS_RECURSIVE: Final = frozenset(("find", "fd", "fdfind", "rg", "tree", "du"))

# Programs that walk down when given a recursive option.
_GREP_PROGRAMS: Final = frozenset(("grep", "egrep", "fgrep"))

# PowerShell's listing program and its aliases (the Bash tool's "ls" and "dir" are GNU ones).
_POWERSHELL_LISTERS: Final = frozenset(("get-childitem", "gci"))

# Programs whose first argument that is not an option is the pattern, not a starting directory.
_PATTERN_FIRST: Final = frozenset(("grep", "egrep", "fgrep", "rg", "fd", "fdfind"))

# Options that pass the pattern of a search, so that no argument is the pattern.
_PATTERN_OPTIONS: Final = frozenset(("-e", "-f", "--regexp", "--file"))

# Options of grep and rg that take the next word as their value (case matters: "-c" counts, "-C" takes
# a value). The value is neither the pattern nor a starting directory.
_VALUE_OPTIONS: Final = frozenset(
    (
        "-g",
        "-t",
        "-T",
        "-A",
        "-B",
        "-C",
        "-m",
        "-j",
        "-d",
        "--glob",
        "--type",
        "--type-not",
        "--max-depth",
        "--max-count",
        "--include",
        "--exclude",
        "--exclude-dir",
        "--context",
        "--after-context",
        "--before-context",
    )
)

# Options of PowerShell's listing program that take the next word as their value, in lower case.
_POWERSHELL_VALUE_OPTIONS: Final = frozenset(("-filter", "-include", "-exclude", "-depth"))

# Shells whose command text is one argument, after one of the options in _SHELL_COMMAND_OPTIONS.
_SHELLS: Final = frozenset(("bash", "sh", "zsh", "powershell", "pwsh", "cmd"))

# Options that pass a shell its command text.
_SHELL_COMMAND_OPTIONS: Final = frozenset(("-c", "-lc", "-command", "/c"))

# How deep shells started inside the command are followed.
_MAXIMUM_SHELL_DEPTH: Final = 3


@dataclass(frozen=True)
class PrivateDirectory:
    """One directory the person keeps away from the agent."""

    # The directory as the settings file spells it, for the message shown to the agent.
    configured_path: str

    # The directory as comparable parts: the drive first, all in lower case.
    parts: tuple[str, ...]


def user_data_directory() -> Path:
    """Return the user data area."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    return (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)


def path_parts(
    path_text: str,
    home_parts: tuple[str, ...],
    working_parts: tuple[str, ...] | None,
    is_bare_name_a_path: bool,
) -> tuple[str, ...] | None:
    """Return a path as comparable parts, or None when the text is not a path this guard can place.

    A bare name ("Documents") counts as a relative path only when is_bare_name_a_path is set, which
    the caller does for words in a position where a path is expected.
    """
    lowered_text = path_text.strip().replace("\\", "/").lower()
    if not lowered_text or lowered_text.startswith("-"):
        return None

    for home_prefix in _HOME_PREFIXES:
        if lowered_text == home_prefix or lowered_text.startswith(home_prefix + "/"):
            return _collapse(home_parts + tuple(lowered_text[len(home_prefix):].split("/")))

    drive_match = (_DRIVE_PATH.match(lowered_text) or _POSIX_DRIVE_PATH.match(lowered_text))
    if drive_match is not None:
        drive_part = drive_match.group(1) + ":"
        return _collapse((drive_part,) + tuple(lowered_text[drive_match.end():].split("/")))

    if lowered_text.startswith("/") and _IS_POSIX_ROOT_A_PATH:
        return _collapse((POSIX_ROOT,) + tuple(lowered_text[1:].split("/")))

    if lowered_text.startswith(("/", "$", "%")):
        # Another POSIX root of Git Bash ("/tmp", "/") or a variable this guard cannot resolve.
        return None

    is_relative_path = (lowered_text.startswith(".") or "/" in lowered_text or is_bare_name_a_path)
    if working_parts is None or not is_relative_path:
        return None

    return _collapse(working_parts + tuple(lowered_text.split("/")))


def parse_private_directories(settings_text: str | None, home_parts: tuple[str, ...]) -> tuple[PrivateDirectory, ...]:
    """Return the private directories a settings text lists. A text that is not the expected shape lists none."""
    if settings_text is None:
        return ()

    try:
        settings: Any = json.loads(settings_text)
    except ValueError:
        return ()

    entries = (settings.get(SETTINGS_KEY) if isinstance(settings, dict) else None)
    if not isinstance(entries, list):
        return ()

    private_directories: list[PrivateDirectory] = []
    for entry in entries:
        if not isinstance(entry, str):
            continue

        # Without a working directory only an absolute path, or one below the home directory, resolves.
        entry_parts = path_parts(entry, home_parts, None, False)
        if entry_parts is not None and len(entry_parts) > 1:
            private_directories.append(PrivateDirectory(configured_path=entry.strip(), parts=entry_parts))

    return tuple(private_directories)


def configured_private_directories(home_parts: tuple[str, ...]) -> tuple[PrivateDirectory, ...]:
    """Return the private directories the person's settings list."""
    try:
        settings_text = (user_data_directory() / SETTINGS_FILE).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ()

    return parse_private_directories(settings_text, home_parts)


def check_command(
    command: str,
    working_parts: tuple[str, ...] | None,
    private_directories: tuple[PrivateDirectory, ...],
    home_parts: tuple[str, ...],
) -> str | None:
    """Return the reason to deny a shell command, or None when it may run."""
    return _check_command_text(command, working_parts, private_directories, home_parts, 0)


def main() -> int:
    """Read the payload of a shell command from standard input and deny one that reaches a private directory."""
    payload = read_payload()
    if payload is None:
        return EXIT_SUCCESS

    home_parts = path_parts(str(Path.home()), (), None, False)
    if home_parts is None:
        return EXIT_SUCCESS

    private_directories = configured_private_directories(home_parts)
    if not private_directories:
        return EXIT_SUCCESS

    working_directory = payload.get("cwd")
    working_parts = (
        path_parts(working_directory, home_parts, None, False)
        if isinstance(working_directory, str)
        else None
    )
    reason = check_command(shell_command_of(payload), working_parts, private_directories, home_parts)
    if reason is not None:
        write_output(
            {
                "hookSpecificOutput": {
                    "hookEventName": _HOOK_EVENT_NAME,
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                },
            }
        )

    return EXIT_SUCCESS


def _check_command_text(
    command: str,
    working_parts: tuple[str, ...] | None,
    private_directories: tuple[PrivateDirectory, ...],
    home_parts: tuple[str, ...],
    shell_depth: int,
) -> str | None:
    """Return the reason to deny a command text, following the working directory from one command to the next."""
    # A heredoc body is data - a commit message, a document - not the command's own file access.
    words = _words(_HEREDOC.sub("", command).replace("\\", "/"))
    current_working_parts = working_parts
    for command_words in _commands(words):
        reason = _check_one_command(
            command_words,
            current_working_parts,
            private_directories,
            home_parts,
            shell_depth,
        )
        if reason is not None:
            return reason

        current_working_parts = _working_parts_after(command_words, current_working_parts, home_parts)

    return None


def _check_one_command(
    command_words: list[str],
    working_parts: tuple[str, ...] | None,
    private_directories: tuple[PrivateDirectory, ...],
    home_parts: tuple[str, ...],
    shell_depth: int,
) -> str | None:
    """Return the reason to deny one simple command, or None."""
    program_index = _program_index(command_words)
    if program_index is None:
        return None

    arguments = command_words[program_index + 1:]
    for argument in arguments:
        for path_text in _path_texts(argument):
            argument_parts = path_parts(path_text, home_parts, working_parts, True)
            private_directory = _first_reached(argument_parts, private_directories)
            if private_directory is not None:
                return _REACH_MESSAGE.format(
                    path=argument,
                    private=private_directory.configured_path,
                    settings=_settings_location(),
                )

    program = _program_name(command_words[program_index])
    if _is_recursive(program, arguments):
        for start_parts in _start_directories(program, arguments, working_parts, home_parts):
            private_directory = _first_contained(start_parts, private_directories)
            if private_directory is not None:
                return _SWEEP_MESSAGE.format(
                    start=_display_path(start_parts),
                    private=private_directory.configured_path,
                    settings=_settings_location(),
                )

    if program in _SHELLS and shell_depth < _MAXIMUM_SHELL_DEPTH:
        for argument_index, argument in enumerate(arguments[:-1]):
            if argument.lower() in _SHELL_COMMAND_OPTIONS:
                return _check_command_text(
                    arguments[argument_index + 1],
                    working_parts,
                    private_directories,
                    home_parts,
                    shell_depth + 1,
                )

    return None


def _words(command: str) -> list[str]:
    """Split a command into shell words, with each run of separators such as "&&" or "|" as its own word."""
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True

    # "#" inside a word is not a comment, and reading past a real one only makes the guard stricter.
    lexer.commenters = ""
    try:
        return list(lexer)
    except ValueError:
        # Unbalanced quotes: fall back to plain words rather than letting the command through unread.
        return command.split()


def _commands(words: list[str]) -> list[list[str]]:
    """Split shell words into the simple commands between separators."""
    commands: list[list[str]] = [[]]
    for word in words:
        if word and set(word) <= _PUNCTUATION:
            commands.append([])
        else:
            commands[-1].append(word)

    return [command_words for command_words in commands if command_words]


def _program_index(command_words: list[str]) -> int | None:
    """Return the index of the program a simple command runs, past variable assignments and prefix words."""
    is_after_timeout = False
    for word_index, word in enumerate(command_words):
        if re.match(r"^\w+=", word) or _program_name(word) in _PREFIX_WORDS:
            is_after_timeout = (_program_name(word) == "timeout")
            continue

        if is_after_timeout or word.startswith("-"):
            # The duration of timeout, or an option of a prefix word.
            is_after_timeout = False
            continue

        return word_index

    return None


def _program_name(word: str) -> str:
    """Return the bare, lower-case name of a program word: "/usr/bin/find" and "FIND.EXE" are both "find"."""
    program_name = word.replace("\\", "/").rsplit("/", 1)[-1].lower()
    return program_name.removesuffix(".exe")


def _path_texts(argument: str) -> list[str]:
    """Return the texts of an argument that may be paths: the whole word, and the value of "--option=value"."""
    if "=" in argument and not argument.startswith("="):
        return [argument, argument.split("=", 1)[1]]

    return [argument]


def _is_recursive(program: str, arguments: list[str]) -> bool:
    """Return whether a program walks down from its starting directories."""
    if program in _ALWAYS_RECURSIVE:
        return True

    lowered_arguments = [argument.lower() for argument in arguments]
    if program in _GREP_PROGRAMS:
        return any(
            re.match(r"^-[a-z]*r", argument, re.IGNORECASE) is not None or
            argument in ("--recursive", "--dereference-recursive", "--directories=recurse")
            for argument in arguments
        )

    if program == "ls":
        return any(
            re.match(r"^-[a-z]*R", argument) is not None or argument == "--recursive"
            for argument in arguments
        )

    if program in _POWERSHELL_LISTERS:
        return any(
            (len(argument) > 1 and "-recurse".startswith(argument)) or argument == "-depth"
            for argument in lowered_arguments
        )

    if program == "dir":
        return ("/s" in lowered_arguments)

    return False


def _start_directories(
    program: str,
    arguments: list[str],
    working_parts: tuple[str, ...] | None,
    home_parts: tuple[str, ...],
) -> list[tuple[str, ...]]:
    """Return the directories a recursive program starts from: its path arguments, or the working directory."""
    if program == "find":
        # find takes its starting points before the first option or expression.
        candidates = []
        for argument in arguments:
            if argument.startswith(("-", "!")):
                break

            candidates.append(argument)
    else:
        candidates = []
        is_option_value = False
        for argument in arguments:
            if is_option_value:
                is_option_value = False
            elif argument.startswith("-"):
                is_option_value = (argument in _VALUE_OPTIONS or argument.lower() in _POWERSHELL_VALUE_OPTIONS)
            else:
                candidates.append(argument)

        is_pattern_an_argument = not any(argument in _PATTERN_OPTIONS for argument in arguments)
        if program in _PATTERN_FIRST and is_pattern_an_argument and candidates:
            candidates = candidates[1:]

    start_parts = [path_parts(candidate, home_parts, working_parts, True) for candidate in candidates]
    resolved_starts = [parts for parts in start_parts if parts is not None]
    if candidates:
        return resolved_starts

    return ([working_parts] if working_parts is not None else [])


def _working_parts_after(
    command_words: list[str],
    working_parts: tuple[str, ...] | None,
    home_parts: tuple[str, ...],
) -> tuple[str, ...] | None:
    """Return the working directory after a simple command, which only a directory change moves."""
    program_index = _program_index(command_words)
    if program_index is None or _program_name(command_words[program_index]) not in _DIRECTORY_CHANGERS:
        return working_parts

    targets = [word for word in command_words[program_index + 1:] if not word.startswith("-")]
    if not targets:
        return home_parts

    target_parts = path_parts(targets[0], home_parts, working_parts, True)
    return (target_parts if target_parts is not None else working_parts)


def _first_reached(
    argument_parts: tuple[str, ...] | None,
    private_directories: tuple[PrivateDirectory, ...],
) -> PrivateDirectory | None:
    """Return the first private directory a path is in or names (a glob in the path counts as matching)."""
    if argument_parts is None:
        return None

    for private_directory in private_directories:
        if _matches_leading_parts(argument_parts, private_directory.parts, len(private_directory.parts)):
            return private_directory

    return None


def _first_contained(
    start_parts: tuple[str, ...],
    private_directories: tuple[PrivateDirectory, ...],
) -> PrivateDirectory | None:
    """Return the first private directory below a starting directory."""
    for private_directory in private_directories:
        if (
            len(start_parts) < len(private_directory.parts) and
            _matches_leading_parts(start_parts, private_directory.parts, len(start_parts))
        ):
            return private_directory

    return None


def _matches_leading_parts(pattern_parts: tuple[str, ...], path_parts_to_match: tuple[str, ...], count: int) -> bool:
    """Return whether the first count parts of a path match those of a pattern, each part as a glob."""
    if len(pattern_parts) < count or len(path_parts_to_match) < count:
        return False

    return all(
        fnmatch.fnmatchcase(path_parts_to_match[part_index], pattern_parts[part_index])
        for part_index in range(count)
    )


def _collapse(parts: tuple[str, ...]) -> tuple[str, ...]:
    """Drop empty and "." parts and resolve "..", never above the drive."""
    collapsed_parts: list[str] = []
    for part in parts:
        if part in ("", "."):
            continue

        if part == "..":
            if len(collapsed_parts) > 1:
                collapsed_parts.pop()
            continue

        collapsed_parts.append(part)

    return tuple(collapsed_parts)


def _display_path(parts: tuple[str, ...]) -> str:
    """Return comparable parts as a path to show: "c:/users" for a drive, "/home" below the POSIX root."""
    if parts and parts[0] == POSIX_ROOT:
        return POSIX_ROOT + "/".join(parts[1:])

    return "/".join(parts)


def _settings_location() -> str:
    """Return where the settings file is, for the message shown to the agent."""
    return str(user_data_directory() / SETTINGS_FILE)


if __name__ == "__main__":
    sys.exit(main())
