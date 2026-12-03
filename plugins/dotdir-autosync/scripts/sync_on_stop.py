"""Hook for the end of a turn: commit and push the repositories the person keeps.

Every repository named in the person's settings is synced, one after the other.
With no settings the hook does nothing.

The hook never sends the agent back and never answers anything: it prints
nothing and always exits with 0. Whatever the sync held back or failed at is in
its log. A sync that fails must not stop a turn from ending, and one repository
that fails must not keep the next from being synced.
"""

from __future__ import annotations

import sys
from typing import Final

import sync_log
from sync_procedure import sync_repository
from sync_settings import configured_targets

# Exit code of the hook, whatever happened.
EXIT_SUCCESS: Final = 0

# Event of the log for a sync that ended in an error nobody foresaw.
_EVENT_FAILED: Final = "failed"


def main() -> int:
    """Sync every configured repository."""
    # The harness waits for its payload to be taken. Nothing in it changes what is synced.
    sys.stdin.buffer.read()

    for target in configured_targets():
        try:
            sync_repository(target)
        except Exception as error:  # noqa: BLE001 - a hook must not fail, whatever went wrong
            sync_log.append_condition(target.path.name, _EVENT_FAILED, type(error).__name__)

    return EXIT_SUCCESS


if __name__ == "__main__":
    sys.exit(main())
