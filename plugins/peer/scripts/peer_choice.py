"""Choose the peer of one request, or say why there is none.

A use names one peer or several in order; a name on the command line stands
alone. A use may name other peers, and another permission for the asking
harness, for the requests of one asking harness; those then apply in place of
the use's own. The checks run in a fixed order:

1. a peer is named (on the command line, or by the use in the settings);
2. the use is on;
3. then, for each named peer in order, until one passes every check:
   the peer is defined; it has arguments for the direction of the request;
   it is not of the asking harness, unless the use allows that; its program
   can be found.

The first named peer that passes takes the request. When none passes, the
reason lists why each was passed over.

A field of the second opinion ("opinion-<field>") takes what it does not hold
itself from "opinion" (see peer_settings); the reason then says that the value
was inherited.

Asking an agent of one's own kind is not a second view of the same matter, so a
use goes to a peer of the asking harness only when the user allowed it. Naming
a second peer of another harness lets the same use work from either harness.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from peer_settings import (
    SOURCE_INHERITED,
    ExecutableFinder,
    LoadedSettings,
    PeerDefinition,
    UseSettings,
    find_program,
    parse_peer,
    resolve_command,
    stored_peers,
    use_settings,
)

# First word of the answer when a peer takes the request.
ANSWER_EXTERNAL: Final = "external"

# First word of the answer when no peer takes the request.
ANSWER_NONE: Final = "none"


@dataclass(frozen=True)
class PeerChoice:
    """The outcome of choosing a peer."""

    # Peer that takes the request, or None when there is none.
    peer: PeerDefinition | None

    # Why no peer takes the request. Empty when one does.
    reason: str

    # Command line that starts the peer before its arguments, the program as a full path. Empty without a peer.
    command: tuple[str, ...]

    def answer(self) -> str:
        """Return the one-line answer: "external <name>" or "none (<reason>)"."""
        return (f"{ANSWER_EXTERNAL} {self.peer.name}" if self.peer is not None else f"{ANSWER_NONE} ({self.reason})")


def choose(
    settings: LoadedSettings,
    use_name: str,
    mode: str,
    host_harness: str,
    explicit_peer: str | None,
    find_executable: ExecutableFinder,
    deploy_commands: dict[str, tuple[str, ...]],
) -> PeerChoice:
    """Return the peer that takes a request of a use in a direction, asked from a session of a harness."""
    if not settings.exists:
        return _no_peer("no settings: run 'peer.py init'")

    use = use_settings(settings.content, use_name, host_harness)
    peer_names = ((explicit_peer,) if explicit_peer else use.peer_names)
    if not peer_names:
        return _no_peer(f"no peer is set for '{use_name}'{_inherited_note(use, use.peer_source)}")

    if not use.is_enabled:
        return _no_peer(f"the use '{use_name}' is off{_inherited_note(use, use.enabled_source)}")

    reasons: list[str] = []
    for peer_name in peer_names:
        peer_choice = _check_peer(
            settings,
            peer_name,
            mode,
            host_harness,
            use.allows_same_harness,
            find_executable,
            deploy_commands,
        )
        if peer_choice.peer is not None:
            return peer_choice

        reasons.append(peer_choice.reason)

    return _no_peer("; ".join(reasons))


def _check_peer(
    settings: LoadedSettings,
    peer_name: str,
    mode: str,
    host_harness: str,
    allows_same_harness: bool,
    find_executable: ExecutableFinder,
    deploy_commands: dict[str, tuple[str, ...]],
) -> PeerChoice:
    """Return the choice of one named peer, or why it cannot take the request."""
    peer = parse_peer(peer_name, stored_peers(settings.content).get(peer_name))
    if peer is None:
        return _no_peer(f"unknown peer '{peer_name}'")

    if peer.arguments_for(mode) is None:
        return _no_peer(f"{peer_name} has no {mode} arguments")

    if peer.harness is not None and peer.harness == host_harness and not allows_same_harness:
        return _no_peer(f"{peer_name} is the harness that is asking")

    command = resolve_command(peer, deploy_commands)
    if not command:
        return _no_peer(f"{peer_name} has no command")

    program_path = find_program(command[0], find_executable)
    if program_path is None:
        return _no_peer(f"the '{command[0]}' command was not found")

    return PeerChoice(peer=peer, reason="", command=(program_path, *command[1:]))


def _inherited_note(use: UseSettings, value_source: str) -> str:
    """Return the note after a reason whose value the use inherited, or an empty string when it is the use's own."""
    if value_source != SOURCE_INHERITED or use.inherits_from is None:
        return ""

    return f" (inherited from '{use.inherits_from}')"


def _no_peer(reason: str) -> PeerChoice:
    """Return the choice of no peer, for the given reason."""
    return PeerChoice(peer=None, reason=reason, command=())
