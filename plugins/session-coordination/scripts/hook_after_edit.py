"""Hook that runs after a file edit: record when this session last changed a file.

The build wrapper reads that time to decide whether a build another session
is already running started late enough to contain this session's edits. With
no record, the wrapper assumes the running build is too old and builds again,
which is the safe side: one build more instead of a wrong success.

The hook never refuses and never prints: whatever happens here, the edit has
already been made.
"""

from __future__ import annotations

import json
import sys

from coord_calls import run_coord, session_identity


def main() -> None:
    """Read the hook input and record the edit for the calling session."""
    try:
        hook_input: object = json.load(sys.stdin)
    except ValueError:
        # No readable input still means a file was edited; the session is then named by its environment.
        hook_input = None

    run_coord(session_identity(hook_input), "touch-edit")


if __name__ == "__main__":
    main()
