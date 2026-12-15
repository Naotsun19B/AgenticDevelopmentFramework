"""Name the session after the work item a workflow command starts on.

A session started with `/workflow:decide <D number>` or `/workflow:implement
<root> <feature>` is about that one backlog item or decision, but its default
name is the head of the first message, which reads alike for every session.
This UserPromptSubmit hook recognises the workflow command in the prompt and
asks the pack's `work_item_title.py` for the title its arguments give, then
sets it as the session title.

The title goes to Claude Code through `sessionTitle`, an output only this
harness has, which is why the hook lives in the harness layer. The hook does
not rename the agent of a development environment the session runs in (a
Paseo agent, for one): that environment renames its agents itself, for every
kind of agent, from the same pack script.

Any problem leaves the session name as it is: this is a convenience, not a gate.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path
from types import ModuleType
from typing import Final

# A workflow slash command and everything typed after it.
COMMAND_PATTERN: Final = re.compile(
    r"^\s*/workflow:(?P<skill>[a-z-]+)(?:\s+(?P<arguments>.*))?$",
    re.DOTALL,
)

# The pack's script that decides the title. In the generated plugin the pack's
# scripts sit in `scripts/` beside this hook's `hooks/` directory.
TITLE_SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "work_item_title.py"

# Name the pack's script is loaded under.
TITLE_MODULE_NAME: Final = "work_item_title"


def load_title_module() -> ModuleType | None:
    """Load the pack's title script as a module, or return None when it is missing or broken."""
    module_spec = importlib.util.spec_from_file_location(TITLE_MODULE_NAME, TITLE_SCRIPT_PATH)
    if module_spec is None or module_spec.loader is None or not TITLE_SCRIPT_PATH.is_file():
        return None

    title_module = importlib.util.module_from_spec(module_spec)

    # Loading by file path does not put the script's sibling modules on the import path.
    sys.path.insert(0, str(TITLE_SCRIPT_PATH.parent))
    try:
        module_spec.loader.exec_module(title_module)
    except (OSError, SyntaxError, ImportError):
        return None
    finally:
        sys.path.pop(0)

    return title_module


def build_title(prompt: str, session_directory: Path | None) -> str | None:
    """Return the session title for this prompt, or None to keep the current one."""
    command_match = COMMAND_PATTERN.match(prompt)
    if not command_match:
        return None

    title_module = load_title_module()
    if title_module is None:
        return None

    title = title_module.build_title(
        command_match.group("skill"),
        command_match.group("arguments") or "",
        session_directory,
    )
    return (title if isinstance(title, str) else None)


def main() -> int:
    """Read the hook input and set the session title when the prompt names an item."""
    try:
        hook_input = json.loads(sys.stdin.buffer.read())
    except ValueError:
        return 0

    if not isinstance(hook_input, dict):
        return 0

    prompt = hook_input.get("prompt")
    cwd = hook_input.get("cwd")
    if not isinstance(prompt, str):
        return 0

    session_directory = (Path(cwd) if isinstance(cwd, str) and cwd else None)
    title = build_title(prompt, session_directory)
    if title is None:
        return 0

    print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "sessionTitle": title}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
