"""Before-tool hook for shell commands: do not wait on a path that was guessed.

The case this exists for: a wait loop watched a build result file in one
directory while the build tool writes it to another, and prints that path in
its own output. The file never appeared, the loop never expired, and the
session sat there until the user asked whether it had stopped.

The obvious guard - "deny when the parent directory does not exist" - does not
catch it, because the guessed directory exists in every project and looks
perfectly plausible right up until nothing ever arrives. What separates a
guessed path from a real one is that the producer's output path is fixed and
known. So this checks file names against where their producer puts them,
rather than trying to judge paths in general.

Anything not in the producer table is allowed: this is a guard against one
known, repeated mistake, not a filter on paths at large.

Contract with the harness: the hook payload arrives as JSON on standard input
with the shell command at ``tool_input.command``. The process always exits with
code 0. To block the command it prints one JSON object on standard output that
denies the tool call and carries the reason; to allow it, it prints nothing.

The decision is deliberately not expressed through the exit code. On Windows,
Codex starts hooks through a shell that turns every non-zero exit code into 1,
so "exit with 2 to block" lets the command run there. The JSON form is honoured
by both Claude Code and Codex, so no harness-specific adapter is needed.
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from typing import Final

# Exit code of the hook, whatever it decides. The decision travels in the output.
EXIT_SUCCESS: Final = 0

# Name of the hook event, as both harnesses spell it in the hook output.
_HOOK_EVENT_NAME: Final = "PreToolUse"


@dataclass(frozen=True)
class ProducerOutput:
    """Where a tool writes one of its well-known output files."""

    # Path of the file relative to the project root.
    canonical_path: str

    # Who writes the file, for the message shown to the agent.
    producer: str


# Output files whose location is fixed by their producer, keyed by file name.
PRODUCER_OUTPUTS: Final = {
    "last-build.json": ProducerOutput(
        canonical_path="Saved/UnrealToolbox/last-build.json",
        producer="unreal-toolbox build.py (it prints this path when it runs)",
    ),
}

# Message returned when a command waits on a guessed path.
_MESSAGE: Final = (
    "This command waits on {found}, but {name} is written to {canonical}.\n"
    "Written by: {producer}\n"
    "The path was guessed rather than taken from the producer, so nothing will "
    "ever appear there and the wait cannot end on its own. Use the canonical "
    "path, or read the path out of the producer's own output."
)

# Reading, testing or waiting on the path - as opposed to merely naming it.
# Matching the file name anywhere in the command would block a commit whose
# message describes the incident: prose that mentions a path is not a command
# that waits on one.
_ACCESS_BEFORE: Final = re.compile(
    r"(\[\s*!?\s*-[a-z]\s*|\b(cat|ls|stat|test|head|tail|wc|rm|cp|mv|touch|"
    r"getmtime|getsize|exists|isfile|open|load|read_text|Get-Content|Test-Path)\b"
    r"[^\n]{0,40})$"
)

# A heredoc, from its opening marker to the line that closes it.
_HEREDOC: Final = re.compile(r"<<-?\s*(['\"]?)(\w+)\1.*?^\2$", re.DOTALL | re.MULTILINE)


def referenced_paths(command: str, file_name: str) -> list[str]:
    """Return the paths ending in the file name that the command actually reaches for."""
    # A heredoc body is data - a commit message, a script, a document - not the
    # command's own file access.
    command_without_heredocs = _HEREDOC.sub("", command)
    path_pattern = re.compile(r"[^\s\"'`;|&$(){}<>]*" + re.escape(file_name))
    return [
        path_match.group(0)
        for path_match in path_pattern.finditer(command_without_heredocs)
        if _ACCESS_BEFORE.search(command_without_heredocs[:path_match.start()])
    ]


def check_command(command: str) -> str | None:
    """Return the reason to block a shell command, or None when it may run."""
    for file_name, producer_output in PRODUCER_OUTPUTS.items():
        if file_name not in command:
            continue

        for found_path in referenced_paths(command, file_name):
            # An absolute path that ends in the canonical location is still right.
            if _normalise(found_path).endswith(_normalise(producer_output.canonical_path)):
                continue

            return _MESSAGE.format(
                found=found_path,
                name=file_name,
                canonical=producer_output.canonical_path,
                producer=producer_output.producer,
            )

    return None


def command_of(payload: object) -> str:
    """Extract the shell command from a hook payload, or return an empty string."""
    if not isinstance(payload, dict):
        return ""

    tool_input = payload.get("tool_input")
    command = (tool_input.get("command") if isinstance(tool_input, dict) else None)
    if isinstance(command, list):
        # Some harnesses pass the command as an argument vector.
        return " ".join(str(argument) for argument in command)

    return (command if isinstance(command, str) else "")


def denial_output(reason: str) -> str:
    """Return the hook output that denies the tool call and passes the reason to the agent."""
    # Non-ASCII characters stay escaped: the console encoding of the harness is
    # not known, and a path in the reason must not make the hook fail to print.
    return json.dumps(
        {
            "hookSpecificOutput": {
                "hookEventName": _HOOK_EVENT_NAME,
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            },
        }
    )


def main() -> int:
    """Read the hook payload from standard input and decide."""
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, UnicodeDecodeError):
        # A payload this hook cannot read must not block the agent's work.
        return EXIT_SUCCESS

    reason = check_command(command_of(payload))
    if reason is not None:
        print(denial_output(reason))

    return EXIT_SUCCESS


def _normalise(path: str) -> str:
    """Normalise separators, a leading "./" and case so that paths can be compared."""
    return path.replace("\\", "/").lstrip("./").lower()


if __name__ == "__main__":
    sys.exit(main())
