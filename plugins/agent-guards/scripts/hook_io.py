"""Read what a harness hands a hook, and write what the hook answers.

The payload arrives as UTF-8 on standard input, but on Windows the standard
streams default to the ANSI code page. Decoded that way, a Japanese text turns
into characters that are not Japanese, and a guard would refuse it for the very
thing it got right. So the bytes are decoded here, and the answer is written
with every non-ASCII character escaped, which any console encoding can carry.
"""

from __future__ import annotations

import json
import sys
from typing import Any, Final

# Exit code of a hook, whatever it decides. The decision travels in the output, because some
# harnesses start hooks through a shell that does not tell one failing exit code from another.
EXIT_SUCCESS: Final = 0


def read_payload() -> dict[str, Any] | None:
    """Return the hook payload from standard input, or None when it cannot be read.

    A payload a hook cannot read must not stop the agent's work, so the caller lets the event pass.
    """
    try:
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except ValueError:
        return None

    return (payload if isinstance(payload, dict) else None)


def shell_command_of(payload: object) -> str:
    """Return the shell command a before-tool payload carries, or an empty string."""
    if not isinstance(payload, dict):
        return ""

    tool_input = payload.get("tool_input")
    command = (tool_input.get("command") if isinstance(tool_input, dict) else None)
    if isinstance(command, list):
        # Some harnesses pass the command as an argument vector.
        return " ".join(str(argument) for argument in command)

    return (command if isinstance(command, str) else "")


def write_output(output_document: dict[str, Any]) -> None:
    """Write the one JSON document a hook answers with to standard output."""
    print(json.dumps(output_document))
