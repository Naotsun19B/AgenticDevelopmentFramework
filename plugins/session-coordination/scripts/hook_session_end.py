"""Hook that runs when a session ends: give back what the ending session holds.

A session's leases are tied to its identifier. When the conversation is cleared,
the agent keeps running in the same process under a new identifier, so the leases
taken before the clear belong to "somebody else" from then on. The editor lease
has no release path at all, and the index lease is only given back by a commit,
so both used to sit until their TTL and refuse the session's own successor. The
presence record did the same for four hours, making a session working alone look
like one of several. This hook ends both at the moment the agent says the
session is over.

It never stops the session from ending: it prints nothing to standard output,
ends with exit code 0 whatever happens, and reports a failure on standard error
only. It does its work in this process instead of starting coord.py, because the
time a harness gives a session's end can be short.
"""

from __future__ import annotations

import json
import sys
from typing import Final

import coord
import coord_calls

# Keys of the hook input that can hold the identifier of the ending session, in the order they
# are tried. Harnesses are not known to agree on the input of this event, so a spelling that is
# not the documented one is accepted too.
_INPUT_SESSION_KEYS: Final = ("session_id", "sessionId")


def read_hook_input() -> object:
    """Return the hook input, or None when it cannot be read as JSON.

    Read as bytes and decoded as UTF-8: on Windows the standard input otherwise
    uses the system code page.
    """
    try:
        return json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except (OSError, ValueError):
        return None


def ending_session_identity(hook_input: object) -> str | None:
    """Return the identity of the session that is ending, or None when nothing names one.

    The input outranks the environment here, unlike in the other hooks. When a
    conversation is cleared, the agent goes on in the same process with a new
    session, and whether the session variable in this hook's environment still
    names the ending session or already names the next one has not been checked.
    The input is written for this event and names the session that ends. The
    environment is only the fallback for an input without an identifier.
    """
    if isinstance(hook_input, dict):
        for input_key in _INPUT_SESSION_KEYS:
            input_session = hook_input.get(input_key)
            if isinstance(input_session, str) and input_session.strip():
                return input_session.strip()

    return coord_calls.session_identity(None)


def main() -> None:
    """Give back the ending session's leases and presence records; never fail the session's end."""
    try:
        session = ending_session_identity(read_hook_input())
        if session:
            coord.retire_session(session, coord.agent_process_pid())
    except Exception as error:  # noqa: BLE001
        # Broad on purpose: whatever goes wrong while cleaning up, the session must still end. What
        # was not given back expires on its own, as it did before this hook existed.
        print(f"session-coordination: could not give back the session's leases ({error})", file=sys.stderr)

    sys.exit(0)


if __name__ == "__main__":
    main()
