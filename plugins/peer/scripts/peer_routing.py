"""Change who takes the requests of each use, for every asking harness or for one, and describe it as JSON.

A change names a use and, optionally, an asking harness. Without a harness it
changes the use itself: its peers, its permission for the same harness, and its
switch. With a harness it changes the override of that harness: its peers and
its permission for the same harness, or it removes either of them (or the whole
override) so the use's own values apply again. A use that inherits (a field of
the second opinion) may also lose its own values, one by one or all together
with its overrides, so the values of the use it inherits from apply again.

Every change is checked before anything is applied, and a list of changes is
applied whole or not at all. The settings file is written by the caller; this
module only computes the new content.

A change may name a peer the settings do not define when the pack's template
defines it: its definition is then copied into the settings with the change.

The JSON description is what a settings screen draws from: the peers as they
are defined (shown, not edited), the peers of the template that can still be
added, the asking harnesses the peers, the overrides and the caller name, and
every use the framework knows or the settings name, with
its values, its overrides, where each value came from, and what a request from
each asking harness gets.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from peer_settings import (
    KEY_ALLOW_SAME_HARNESS,
    KEY_BY_HARNESS,
    KEY_ENABLED,
    KEY_PEER,
    KEY_PEERS,
    KEY_USES,
    KNOWN_USES,
    ExecutableFinder,
    HarnessOverride,
    LoadedSettings,
    UseSettings,
    find_program,
    harness_overrides,
    parent_use,
    parse_peer,
    resolve_command,
    stored_peers,
    stored_uses,
    use_settings,
)

# Key of the JSON a caller sends that holds the list of changes.
_DOCUMENT_KEY_CHANGES: Final = "changes"

# Key of one change that names the use.
_CHANGE_KEY_USE: Final = "use"

# Key of one change that names the asking harness, or is null for the use itself.
_CHANGE_KEY_HARNESS: Final = "harness"

# Key of one change that removes the whole override of the asking harness.
_CHANGE_KEY_INHERIT: Final = "inherit"


class RoutingError(ValueError):
    """A change that cannot be made. The message says why, without the path of the settings."""


@dataclass(frozen=True)
class RoutingChange:
    """One change of the routing of a use, for every asking harness or for one."""

    # Name of the use.
    use_name: str

    # Asking harness whose override changes, or None for the use itself.
    harness: str | None = None

    # Peers to try in order (empty for none), or None to leave them as they are.
    peer_names: tuple[str, ...] | None = None

    # Whether the peers are removed: those of the override, so the use's apply, or without a harness those of a
    # use that inherits, so the inherited ones apply.
    should_inherit_peer: bool = False

    # Whether a peer of the asking harness may take the request, or None to leave it as it is.
    allows_same_harness: bool | None = None

    # Whether the permission for the same harness is removed, the same way as the peers.
    should_inherit_same_harness: bool = False

    # Whether the use is on, or None to leave it as it is. Only without a harness.
    is_enabled: bool | None = None

    # Whether the switch of a use that inherits is removed, so the inherited one applies. Only without a harness.
    should_inherit_enabled: bool = False

    # Whether every override of a use that inherits is removed, so it follows the inherited use for every asking
    # harness. Only without a harness.
    should_inherit_overrides: bool = False


def parse_changes(document: object) -> tuple[RoutingChange, ...]:
    """Return the changes a JSON document asks for, or raise RoutingError when it is not well formed.

    The document is {"changes": [<change>, ...]}. A change is an object with
    "use" (a name), and optionally "harness" (a name, or null for the use
    itself), "peer" (a list of peer names in order; an empty list names none),
    "allowSameHarness" (true or false), "enabled" (true or false, only without a
    harness), or "inherit": true (alone: with a harness, removes the whole
    override). With a harness, a null "peer" or "allowSameHarness" removes that
    one value of the override, as "routing" shows null for a value left to the
    use. Without a harness, only for a use that inherits, a null "peer",
    "allowSameHarness" or "enabled" removes that one value of the use, and
    "inherit": true removes all three and every override, so the use follows the
    use it inherits from again. Unknown keys are refused, so a mistyped key is
    never ignored.
    """
    if not isinstance(document, dict):
        raise RoutingError("the input is not a JSON object")

    unknown_keys = [key for key in document if key != _DOCUMENT_KEY_CHANGES]
    if unknown_keys:
        raise RoutingError(f"unknown key '{unknown_keys[0]}' in the input")

    stored_changes = document.get(_DOCUMENT_KEY_CHANGES)
    if not isinstance(stored_changes, list) or not stored_changes:
        raise RoutingError(f"'{_DOCUMENT_KEY_CHANGES}' is not a non-empty list")

    return tuple(
        _parse_change(change_index, stored_change)
        for change_index, stored_change in enumerate(stored_changes)
    )


def apply_changes(
    content: dict[str, object],
    changes: Sequence[RoutingChange],
    template_peers: Mapping[str, object] | None = None,
) -> dict[str, object]:
    """Return the settings content with the changes applied, or raise RoutingError when one cannot be made.

    Every key the changes do not touch is kept, in the file and in each use. An
    override left empty is removed, and so is a map of overrides left empty, and
    a use left empty. A peer that only the template defines is added to the
    peers of the settings as the template defines it.
    """
    defined_peers = stored_peers(content)
    addable_peers = _addable_peers(content, template_peers)
    added_peers: dict[str, object] = {}
    stored_use_values = content.get(KEY_USES, {})
    if not isinstance(stored_use_values, dict):
        raise RoutingError(f"'{KEY_USES}' is not an object")

    updated_uses = dict(stored_use_values)
    for change in changes:
        if change.harness is not None and not _is_name(change.harness):
            raise RoutingError(f"'{change.harness}' is not a name of a harness")

        unknown_names = [
            peer_name
            for peer_name in (change.peer_names or ())
            if peer_name not in defined_peers and peer_name not in addable_peers
        ]
        if unknown_names:
            defined_names = (", ".join([*defined_peers, *addable_peers]) or "none")
            raise RoutingError(f"unknown peer '{unknown_names[0]}' (defined peers: {defined_names})")

        added_peers.update(
            {
                peer_name: addable_peers[peer_name]
                for peer_name in (change.peer_names or ())
                if peer_name in addable_peers
            },
        )
        stored_use = updated_uses.get(change.use_name, {})
        if not isinstance(stored_use, dict):
            raise RoutingError(f"the use '{change.use_name}' is not an object")

        updated_use = (
            _changed_use(stored_use, change)
            if change.harness is None
            else _changed_override(stored_use, change, change.harness)
        )
        if updated_use:
            updated_uses[change.use_name] = updated_use
        else:
            updated_uses.pop(change.use_name, None)

    updated_content = {**content, KEY_USES: updated_uses}
    if added_peers:
        updated_content[KEY_PEERS] = {**defined_peers, **added_peers}

    return updated_content


def routing_document(
    settings: LoadedSettings,
    deploy_commands: dict[str, tuple[str, ...]],
    find_executable: ExecutableFinder,
    template_peers: Mapping[str, object] | None = None,
    asking_harnesses: Sequence[str] = (),
) -> dict[str, object]:
    """Return the peers, the asking harnesses and the uses of the settings, as a JSON-ready mapping.

    "availablePeers" holds the peers of the template the settings lack. The
    given asking harnesses are described as well as those the settings name.
    """
    content = settings.content
    peer_entries = [
        _peer_entry(peer_name, stored_peer, deploy_commands, find_executable)
        for peer_name, stored_peer in stored_peers(content).items()
    ]
    use_names = [
        *(known_use.name for known_use in KNOWN_USES),
        *(use_name for use_name in stored_uses(content) if use_name not in _known_use_names()),
    ]
    harness_names = list(
        dict.fromkeys(
            [
                *(entry["harness"] for entry in peer_entries if isinstance(entry["harness"], str)),
                *(harness for use_name in use_names for harness in harness_overrides(content, use_name)),
                *asking_harnesses,
            ],
        ),
    )
    use_entries = [_use_entry(content, use_name, harness_names) for use_name in use_names]
    return {
        "settings": {
            "path": str(settings.path),
            "exists": settings.exists,
            "problem": settings.problem,
            "canBeWritten": settings.can_be_written,
        },
        "peers": peer_entries,
        "availablePeers": [
            _peer_entry(peer_name, template_peer, deploy_commands, find_executable)
            for peer_name, template_peer in _addable_peers(content, template_peers).items()
        ],
        "harnesses": harness_names,
        "uses": use_entries,
    }


def stored_peer_value(peer_names: tuple[str, ...]) -> object:
    """Return how a list of peers is stored: one name as a name, several as a list, none as null."""
    if not peer_names:
        return None

    return (peer_names[0] if len(peer_names) == 1 else list(peer_names))


def _addable_peers(
    content: dict[str, object],
    template_peers: Mapping[str, object] | None,
) -> dict[str, object]:
    """Return the peers of the template the settings do not define."""
    defined_peers = stored_peers(content)
    return {
        peer_name: template_peer
        for peer_name, template_peer in (template_peers or {}).items()
        if peer_name not in defined_peers
    }


def _parse_change(change_index: int, stored_change: object) -> RoutingChange:
    """Return one change of the JSON document, or raise RoutingError naming the change that is wrong."""
    label = f"change {change_index + 1}"
    if not isinstance(stored_change, dict):
        raise RoutingError(f"{label} is not an object")

    allowed_keys = (
        _CHANGE_KEY_USE,
        _CHANGE_KEY_HARNESS,
        KEY_PEER,
        KEY_ALLOW_SAME_HARNESS,
        KEY_ENABLED,
        _CHANGE_KEY_INHERIT,
    )
    unknown_keys = [key for key in stored_change if key not in allowed_keys]
    if unknown_keys:
        raise RoutingError(f"{label}: unknown key '{unknown_keys[0]}'")

    use_name = stored_change.get(_CHANGE_KEY_USE)
    if not _is_name(use_name):
        raise RoutingError(f"{label}: '{_CHANGE_KEY_USE}' is not a name")

    harness = stored_change.get(_CHANGE_KEY_HARNESS)
    if harness is not None and not _is_name(harness):
        raise RoutingError(f"{label}: '{_CHANGE_KEY_HARNESS}' is neither a name nor null")

    if harness is not None and KEY_ENABLED in stored_change:
        raise RoutingError(f"{label}: '{KEY_ENABLED}' belongs to the use, not to a harness")

    # A null value removes that one value: of the override, so the use's applies again, or without a harness of a
    # use that inherits, so the inherited one applies again.
    null_keys = tuple(
        value_key
        for value_key in (KEY_PEER, KEY_ALLOW_SAME_HARNESS, KEY_ENABLED)
        if value_key in stored_change and stored_change[value_key] is None
    )
    can_inherit_without_harness = (parent_use(str(use_name)) is not None)
    if harness is None and null_keys and not can_inherit_without_harness:
        raise RoutingError(f"{label}: a null '{null_keys[0]}' needs a harness, or a use that inherits")

    for flag_key in (KEY_ALLOW_SAME_HARNESS, KEY_ENABLED, _CHANGE_KEY_INHERIT):
        if flag_key in stored_change and flag_key not in null_keys and not isinstance(stored_change[flag_key], bool):
            raise RoutingError(f"{label}: '{flag_key}' is neither true nor false")

    peer_names = (
        _parse_peer_names(label, stored_change[KEY_PEER])
        if KEY_PEER in stored_change and KEY_PEER not in null_keys
        else None
    )
    allows_same_harness = stored_change.get(KEY_ALLOW_SAME_HARNESS)
    is_enabled = stored_change.get(KEY_ENABLED)
    should_inherit = (stored_change.get(_CHANGE_KEY_INHERIT) is True)
    if harness is None and should_inherit and not can_inherit_without_harness:
        raise RoutingError(f"{label}: '{_CHANGE_KEY_INHERIT}' needs a harness, or a use that inherits")

    has_values = any(value_key in stored_change for value_key in (KEY_PEER, KEY_ALLOW_SAME_HARNESS, KEY_ENABLED))
    if should_inherit and has_values:
        raise RoutingError(f"{label}: '{_CHANGE_KEY_INHERIT}' cannot be given together with values")

    is_change_empty = (
        peer_names is None and
        allows_same_harness is None and
        is_enabled is None and
        not should_inherit and
        not null_keys
    )
    if is_change_empty:
        raise RoutingError(f"{label} changes nothing")

    return RoutingChange(
        use_name=str(use_name),
        harness=(str(harness) if harness is not None else None),
        peer_names=peer_names,
        should_inherit_peer=(should_inherit or KEY_PEER in null_keys),
        allows_same_harness=(allows_same_harness if isinstance(allows_same_harness, bool) else None),
        should_inherit_same_harness=(should_inherit or KEY_ALLOW_SAME_HARNESS in null_keys),
        is_enabled=(is_enabled if isinstance(is_enabled, bool) else None),
        should_inherit_enabled=((should_inherit and harness is None) or KEY_ENABLED in null_keys),
        should_inherit_overrides=(should_inherit and harness is None),
    )


def _parse_peer_names(label: str, stored_peer: object) -> tuple[str, ...]:
    """Return the peers of a change, or raise RoutingError when they are not a list of distinct names."""
    if not isinstance(stored_peer, list) or not all(_is_name(peer_name) for peer_name in stored_peer):
        raise RoutingError(f"{label}: '{KEY_PEER}' is not a list of peer names")

    if len(set(stored_peer)) != len(stored_peer):
        raise RoutingError(f"{label}: a peer is named more than once")

    return tuple(str(peer_name) for peer_name in stored_peer)


def _changed_use(stored_use: dict[str, object], change: RoutingChange) -> dict[str, object]:
    """Return the values of a use with a change for every asking harness applied.

    Removing a value is refused for a use that inherits from none: it has nothing to fall back on but its default.
    """
    removed_keys = tuple(
        value_key
        for value_key, should_remove in (
            (KEY_PEER, change.should_inherit_peer),
            (KEY_ALLOW_SAME_HARNESS, change.should_inherit_same_harness),
            (KEY_ENABLED, change.should_inherit_enabled),
            (KEY_BY_HARNESS, change.should_inherit_overrides),
        )
        if should_remove
    )
    if removed_keys and parent_use(change.use_name) is None:
        raise RoutingError(f"the use '{change.use_name}' inherits from no use, so its values cannot be removed")

    updated_use = {key: value for key, value in stored_use.items() if key not in removed_keys}
    if change.peer_names is not None:
        updated_use[KEY_PEER] = stored_peer_value(change.peer_names)

    if change.allows_same_harness is not None:
        updated_use[KEY_ALLOW_SAME_HARNESS] = change.allows_same_harness

    if change.is_enabled is not None:
        updated_use[KEY_ENABLED] = change.is_enabled

    return updated_use


def _changed_override(stored_use: dict[str, object], change: RoutingChange, harness: str) -> dict[str, object]:
    """Return the values of a use with a change of the override of one asking harness applied."""
    stored_overrides = stored_use.get(KEY_BY_HARNESS, {})
    if not isinstance(stored_overrides, dict):
        raise RoutingError(f"'{KEY_BY_HARNESS}' of the use '{change.use_name}' is not an object")

    stored_override = stored_overrides.get(harness, {})
    if not isinstance(stored_override, dict):
        raise RoutingError(f"the override of '{harness}' in the use '{change.use_name}' is not an object")

    updated_override = dict(stored_override)
    if change.should_inherit_peer:
        updated_override.pop(KEY_PEER, None)

    if change.peer_names is not None:
        updated_override[KEY_PEER] = stored_peer_value(change.peer_names)

    if change.should_inherit_same_harness:
        updated_override.pop(KEY_ALLOW_SAME_HARNESS, None)

    if change.allows_same_harness is not None:
        updated_override[KEY_ALLOW_SAME_HARNESS] = change.allows_same_harness

    updated_overrides = {
        override_harness: override_values
        for override_harness, override_values in stored_overrides.items()
        if override_harness != harness
    }
    if updated_override:
        updated_overrides[harness] = updated_override

    updated_use = {key: value for key, value in stored_use.items() if key != KEY_BY_HARNESS}
    if updated_overrides:
        updated_use[KEY_BY_HARNESS] = updated_overrides

    return updated_use


def _peer_entry(
    peer_name: str,
    stored_peer: object,
    deploy_commands: dict[str, tuple[str, ...]],
    find_executable: ExecutableFinder,
) -> dict[str, object]:
    """Return what the JSON says about one peer."""
    peer = parse_peer(peer_name, stored_peer)
    if peer is None:
        return {
            "name": peer_name,
            "problem": "the definition is not an object",
            "harness": None,
            "command": None,
            "startedWith": [],
            "isFound": False,
            "readArguments": None,
            "writeArguments": None,
            "lastMessage": None,
        }

    command = resolve_command(peer, deploy_commands)
    return {
        "name": peer_name,
        "problem": "",
        "harness": peer.harness,
        "command": (list(peer.command) if isinstance(peer.command, tuple) else peer.command),
        "startedWith": list(command),
        "isFound": (bool(command) and find_program(command[0], find_executable) is not None),
        "readArguments": (list(peer.read_arguments) if peer.read_arguments is not None else None),
        "writeArguments": (list(peer.write_arguments) if peer.write_arguments is not None else None),
        "lastMessage": peer.last_message,
    }


def _use_entry(content: dict[str, object], use_name: str, harness_names: list[str]) -> dict[str, object]:
    """Return what the JSON says about one use.

    The values for every asking harness are those a request without an override
    gets (the use's own, or inherited), and "valueFrom" says which. "byHarness"
    holds only the use's own overrides as they are stored. "effectiveByHarness"
    holds what a request from each asking harness gets, and where each value
    came from: the use's override ("harness"), the use's value ("use"), or the
    use it inherits from ("inherited").
    """
    use = use_settings(content, use_name)
    known_use = next((candidate for candidate in KNOWN_USES if candidate.name == use_name), None)
    return {
        "name": use_name,
        "isKnown": (known_use is not None),
        "isStored": (use_name in stored_uses(content)),
        "mode": (known_use.mode if known_use is not None else None),
        "description": (known_use.description if known_use is not None else ""),
        "inheritsFrom": use.inherits_from,
        "peer": list(use.peer_names),
        "allowSameHarness": use.allows_same_harness,
        "enabled": use.is_enabled,
        "valueFrom": {
            KEY_PEER: use.peer_source,
            KEY_ALLOW_SAME_HARNESS: use.same_harness_source,
            KEY_ENABLED: use.enabled_source,
        },
        "byHarness": {
            harness: _override_entry(harness_override)
            for harness, harness_override in harness_overrides(content, use_name).items()
        },
        "effectiveByHarness": {
            harness: _effective_entry(use_settings(content, use_name, harness))
            for harness in harness_names
        },
    }


def _effective_entry(use: UseSettings) -> dict[str, object]:
    """Return what a request from one asking harness gets, and where each value came from."""
    return {
        "peer": list(use.peer_names),
        "allowSameHarness": use.allows_same_harness,
        "valueFrom": {KEY_PEER: use.peer_source, KEY_ALLOW_SAME_HARNESS: use.same_harness_source},
    }


def _override_entry(harness_override: HarnessOverride) -> dict[str, object]:
    """Return what the JSON says about one override. Null stands for "as the use"."""
    return {
        "peer": (list(harness_override.peer_names) if harness_override.peer_names is not None else None),
        "allowSameHarness": harness_override.allows_same_harness,
    }


def _known_use_names() -> tuple[str, ...]:
    """Return the names of the uses the framework knows."""
    return tuple(known_use.name for known_use in KNOWN_USES)


def _is_name(value: object) -> bool:
    """Return whether a value is a non-empty string without surrounding white space."""
    return (isinstance(value, str) and value != "" and value == value.strip())
