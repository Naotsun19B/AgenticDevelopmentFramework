"""Work out what a deploy has to change, without changing anything.

A plan is the difference between three things: the desired state, the install
record (what the tool owns) and the machine as it is now. The rules are the
same for every kind of managed thing:

- Something desired that is already there is left alone.
- Something desired that is missing is added.
- Something owned that is no longer desired is removed.
- Something that is in the way but not owned is a conflict. A plan with
  conflicts is never applied: the tool does not overwrite what it did not write.

The one exception is the settings and keybindings of VS Code. They are the
user's own, so one the tool no longer deploys is released: it leaves the
record and stays in the profile as it is.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Protocol

from desired_states import DesiredState, JsonKey, JsonListItem, Registration, TextBlock
from json_documents import JsonDocument, JsonDocumentError, load_json_document
from locations import ROOT_VSCODE, Locations
from records import InstallRecord, content_hash
from text_blocks import TextDocumentError, load_text_document

# The managed thing does not exist yet and will be created.
ACTION_ADD: Final = "add"

# The managed thing exists with other content and will be replaced.
ACTION_UPDATE: Final = "update"

# The managed thing is owned but no longer desired and will be removed.
ACTION_REMOVE: Final = "remove"

# Roots whose keys and list items are released instead of removed when they are no longer desired. The
# VS Code settings and keybindings belong to the user: the values come from the user's own layers, or
# were written by a version of the tool that still deployed settings of its own, so taking them out
# would take away what the user relies on. Released ones leave the record and stay in the file.
_RELEASED_ROOTS: Final = frozenset((ROOT_VSCODE,))


class RegistrationInspector(Protocol):
    """What the planner needs to know about registrations with the harnesses."""

    def is_current(self, registration: Registration) -> bool:
        """Return whether the registration exists exactly as described."""

    def is_present(self, registration: Registration) -> bool:
        """Return whether something is registered under the registration's name."""


@dataclass(frozen=True)
class FileOperation:
    """One change to a file the tool owns."""

    # What to do, one of the ACTION_ constants.
    action: str

    # Root the file belongs to.
    root_key: str

    # Path of the file relative to the root.
    relative_path: str


@dataclass(frozen=True)
class JsonKeyOperation:
    """One change to a key in a shared JSON file."""

    # What to do: ACTION_ADD sets the key, ACTION_REMOVE deletes it.
    action: str

    # The key and the value it gets or had.
    json_key: JsonKey


@dataclass(frozen=True)
class JsonListOperation:
    """One change to a list in a shared JSON file."""

    # What to do: ACTION_ADD appends the item, ACTION_REMOVE deletes it.
    action: str

    # The list and the item.
    list_item: JsonListItem


@dataclass(frozen=True)
class TextBlockOperation:
    """One change to a marked block in a shared text file."""

    # What to do: ACTION_ADD and ACTION_UPDATE write the block, ACTION_REMOVE deletes it.
    action: str

    # The block and the content it gets or had.
    text_block: TextBlock


@dataclass(frozen=True)
class RegistrationOperation:
    """One change to a registration with a harness."""

    # What to do: ACTION_ADD registers or refreshes, ACTION_REMOVE unregisters.
    action: str

    # The registration.
    registration: Registration


@dataclass(frozen=True)
class Plan:
    """Everything a deploy would change, and what stands in its way."""

    # Changes to owned files.
    file_operations: tuple[FileOperation, ...]

    # Changes to keys in shared JSON files.
    json_key_operations: tuple[JsonKeyOperation, ...]

    # Changes to lists in shared JSON files.
    json_list_operations: tuple[JsonListOperation, ...]

    # Changes to registrations, additions in the order they must be made.
    registration_operations: tuple[RegistrationOperation, ...]

    # Reasons the plan must not be applied, one sentence each.
    conflicts: tuple[str, ...]

    # Things the user should know before applying, one sentence each.
    warnings: tuple[str, ...]

    # Changes to blocks in shared text files.
    text_block_operations: tuple[TextBlockOperation, ...] = ()

    @property
    def change_count(self) -> int:
        """Number of changes the plan makes."""
        return (
            len(self.file_operations) +
            len(self.json_key_operations) +
            len(self.json_list_operations) +
            len(self.text_block_operations) +
            len(self.registration_operations)
        )


def build_plan(
    desired_state: DesiredState,
    owned_record: InstallRecord,
    locations: Locations,
    inspector: RegistrationInspector,
) -> Plan:
    """Compare the desired state with the record and the machine."""
    conflicts: list[str] = []
    warnings: list[str] = []
    file_operations = _plan_files(desired_state, owned_record, locations, conflicts, warnings)
    documents = _DocumentCache(locations, conflicts)
    json_key_operations = _plan_json_keys(desired_state, owned_record, documents, conflicts, warnings)
    json_list_operations = _plan_json_lists(desired_state, owned_record, documents, warnings)
    warnings.extend(_released_warnings(desired_state, owned_record, locations))
    text_block_operations = _plan_text_blocks(desired_state, owned_record, locations, conflicts, warnings)
    return Plan(
        file_operations=tuple(file_operations),
        json_key_operations=tuple(json_key_operations),
        json_list_operations=tuple(json_list_operations),
        registration_operations=tuple(_plan_registrations(desired_state, owned_record, inspector)),
        conflicts=tuple(conflicts),
        warnings=tuple(warnings),
        text_block_operations=tuple(text_block_operations),
    )


class _DocumentCache:
    """Loads each shared JSON file once per plan and reports the unreadable ones as conflicts."""

    def __init__(self, locations: Locations, conflicts: list[str]) -> None:
        # Where the roots are.
        self._locations = locations

        # Conflict list of the plan being built. An unreadable file is added to it once.
        self._conflicts = conflicts

        # Loaded documents keyed by root key and file path. None marks an unreadable file.
        self._documents: dict[tuple[str, str], JsonDocument | None] = {}

    def document_of(self, root_key: str, file_path: str) -> JsonDocument | None:
        """Return the document, or None when the file cannot be used."""
        document_key = (root_key, file_path)
        if document_key not in self._documents:
            try:
                self._documents[document_key] = load_json_document(self._locations.path_of(root_key, file_path))
            except JsonDocumentError as error:
                self._documents[document_key] = None
                self._conflicts.append(str(error))

        return self._documents[document_key]


def _plan_files(
    desired_state: DesiredState,
    owned_record: InstallRecord,
    locations: Locations,
    conflicts: list[str],
    warnings: list[str],
) -> list[FileOperation]:
    """Plan the changes to owned files."""
    file_operations: list[FileOperation] = []
    for (root_key, relative_path), content in sorted(desired_state.files.items()):
        file_path = locations.path_of(root_key, relative_path)
        if not file_path.exists():
            file_operations.append(FileOperation(ACTION_ADD, root_key, relative_path))
            continue

        if not file_path.is_file():
            conflicts.append(f"{file_path}: a directory is in the way of a file the deploy would write")
            continue

        current_hash = content_hash(file_path.read_bytes())
        if current_hash == content_hash(content):
            continue

        recorded_hash = owned_record.file_hashes.get((root_key, relative_path))
        is_unconfirmed = (root_key, relative_path) in owned_record.unconfirmed_files
        if recorded_hash is None or (is_unconfirmed and current_hash != recorded_hash):
            conflicts.append(f"{file_path}: exists with other content and was not written by this tool")
            continue

        if current_hash != recorded_hash:
            warnings.append(f"{file_path}: was edited after the last deploy; the edit is kept for one rollback")

        file_operations.append(FileOperation(ACTION_UPDATE, root_key, relative_path))

    for (root_key, relative_path), recorded_hash in sorted(owned_record.file_hashes.items()):
        file_path = locations.path_of(root_key, relative_path)
        if (root_key, relative_path) in desired_state.files or not file_path.is_file():
            continue

        if content_hash(file_path.read_bytes()) != recorded_hash:
            if (root_key, relative_path) in owned_record.unconfirmed_files:
                # Only an unfinished deploy claims this path, and the file is not what that
                # deploy would have written: someone else put it there.
                continue

            warnings.append(f"{file_path}: was edited after the last deploy; the edit is kept for one rollback")

        file_operations.append(FileOperation(ACTION_REMOVE, root_key, relative_path))

    return file_operations


def _plan_json_keys(
    desired_state: DesiredState,
    owned_record: InstallRecord,
    documents: _DocumentCache,
    conflicts: list[str],
    warnings: list[str],
) -> list[JsonKeyOperation]:
    """Plan the changes to keys in shared JSON files."""
    owned_keys = {_key_identity(json_key): json_key for json_key in owned_record.json_keys}
    desired_identities = {_key_identity(json_key) for json_key in desired_state.json_keys}
    json_key_operations: list[JsonKeyOperation] = []
    for json_key in desired_state.json_keys:
        document = documents.document_of(json_key.root_key, json_key.file_path)
        if document is None:
            continue

        is_found, current_value = document.value_at(json_key.key_path)
        if is_found and current_value == json_key.value:
            continue

        key_label = f"{document.path}: {'.'.join(json_key.key_path)}"
        owned_key = owned_keys.get(_key_identity(json_key))
        if is_found and owned_key is None:
            conflicts.append(f"{key_label} is set to {current_value!r} and was not written by this tool")
            continue

        if is_found and owned_key is not None and current_value != owned_key.value:
            warnings.append(f"{key_label} was changed to {current_value!r} after the last deploy and is set again")

        json_key_operations.append(JsonKeyOperation(ACTION_ADD, json_key))

    for identity, owned_key in owned_keys.items():
        if identity in desired_identities or owned_key.root_key in _RELEASED_ROOTS:
            continue

        document = documents.document_of(owned_key.root_key, owned_key.file_path)
        if document is None:
            continue

        is_found, current_value = document.value_at(owned_key.key_path)
        if not is_found:
            continue

        if current_value != owned_key.value:
            key_label = f"{document.path}: {'.'.join(owned_key.key_path)}"
            warnings.append(f"{key_label} was changed to {current_value!r} after the last deploy and is left alone")
            continue

        json_key_operations.append(JsonKeyOperation(ACTION_REMOVE, owned_key))

    return json_key_operations


def _plan_json_lists(
    desired_state: DesiredState,
    owned_record: InstallRecord,
    documents: _DocumentCache,
    warnings: list[str],
) -> list[JsonListOperation]:
    """Plan the changes to lists in shared JSON files."""
    json_list_operations: list[JsonListOperation] = []
    for list_item in desired_state.json_list_items:
        document = documents.document_of(list_item.root_key, list_item.file_path)
        if document is not None and not document.has_item(list_item.list_path, list_item.item):
            json_list_operations.append(JsonListOperation(ACTION_ADD, list_item))

    for list_item in owned_record.json_list_items:
        if list_item in desired_state.json_list_items or list_item.root_key in _RELEASED_ROOTS:
            continue

        document = documents.document_of(list_item.root_key, list_item.file_path)
        if document is None or not document.has_item(list_item.list_path, list_item.item):
            continue

        list_label = f"{document.path}: {'.'.join(list_item.list_path)}"
        warnings.append(f"{list_label}: removing an item moves the items after it, which may need approving again")
        json_list_operations.append(JsonListOperation(ACTION_REMOVE, list_item))

    return json_list_operations


def _released_warnings(desired_state: DesiredState, owned_record: InstallRecord, locations: Locations) -> list[str]:
    """Return one sentence for each shared file in which owned keys or list items are released.

    The file is not read: releasing changes nothing in it, and a file the
    user has since given comments would otherwise count as a conflict.
    """
    desired_identities = {_key_identity(json_key) for json_key in desired_state.json_keys}
    released_keys: dict[tuple[str, str], list[str]] = {}
    for json_key in owned_record.json_keys:
        if json_key.root_key in _RELEASED_ROOTS and _key_identity(json_key) not in desired_identities:
            file_key = (json_key.root_key, json_key.file_path)
            released_keys.setdefault(file_key, []).append(".".join(json_key.key_path))

    released_item_counts: dict[tuple[str, str], int] = {}
    for list_item in owned_record.json_list_items:
        if list_item.root_key in _RELEASED_ROOTS and list_item not in desired_state.json_list_items:
            file_key = (list_item.root_key, list_item.file_path)
            released_item_counts[file_key] = released_item_counts.get(file_key, 0) + 1

    released_warnings = [
        f"{locations.path_of(*file_key)}: no longer deployed and left as the user's own: {', '.join(key_labels)}"
        for file_key, key_labels in sorted(released_keys.items())
    ]
    released_warnings.extend(
        f"{locations.path_of(*file_key)}: {item_count} item(s) no longer deployed and left as the user's own"
        for file_key, item_count in sorted(released_item_counts.items())
    )
    return released_warnings


def _plan_text_blocks(
    desired_state: DesiredState,
    owned_record: InstallRecord,
    locations: Locations,
    conflicts: list[str],
    warnings: list[str],
) -> list[TextBlockOperation]:
    """Plan the changes to blocks in shared text files."""
    owned_blocks = {_block_identity(text_block): text_block for text_block in owned_record.text_blocks}
    desired_identities = {_block_identity(text_block) for text_block in desired_state.text_blocks}
    text_block_operations: list[TextBlockOperation] = []
    for text_block in desired_state.text_blocks:
        is_usable, current_content = _read_block(text_block, locations, conflicts)
        if not is_usable or current_content == text_block.content:
            continue

        if current_content is None:
            text_block_operations.append(TextBlockOperation(ACTION_ADD, text_block))
            continue

        block_label = _block_label(text_block, locations)
        owned_block = owned_blocks.get(_block_identity(text_block))
        if owned_block is None:
            conflicts.append(f"{block_label} exists and was not written by this tool")
            continue

        if current_content != owned_block.content:
            warnings.append(f"{block_label} was edited after the last deploy and is written again")

        text_block_operations.append(TextBlockOperation(ACTION_UPDATE, text_block))

    for identity, owned_block in owned_blocks.items():
        if identity in desired_identities:
            continue

        is_usable, current_content = _read_block(owned_block, locations, conflicts)
        if not is_usable or current_content is None:
            continue

        if current_content != owned_block.content:
            block_label = _block_label(owned_block, locations)
            warnings.append(f"{block_label} was edited after the last deploy and is left alone")
            continue

        text_block_operations.append(TextBlockOperation(ACTION_REMOVE, owned_block))

    return text_block_operations


def _read_block(text_block: TextBlock, locations: Locations, conflicts: list[str]) -> tuple[bool, str | None]:
    """Return whether the file of a block can be used and, if so, the content the block has in it now.

    A file that cannot be read, or whose markers do not pair up, is reported as a conflict.
    """
    try:
        document = load_text_document(locations.path_of(text_block.root_key, text_block.file_path))
        return (True, document.block_content(text_block.name))
    except TextDocumentError as error:
        conflicts.append(str(error))
        return (False, None)


def _block_label(text_block: TextBlock, locations: Locations) -> str:
    """Return how a block is named in a message."""
    return f"{locations.path_of(text_block.root_key, text_block.file_path)}: the block '{text_block.name}'"


def _block_identity(text_block: TextBlock) -> tuple[str, str, str]:
    """Return what identifies a block apart from its content."""
    return (text_block.root_key, text_block.file_path, text_block.name)


def _plan_registrations(
    desired_state: DesiredState,
    owned_record: InstallRecord,
    inspector: RegistrationInspector,
) -> list[RegistrationOperation]:
    """Plan the changes to registrations with the harnesses."""
    registration_operations = [
        RegistrationOperation(ACTION_ADD, registration)
        for registration in desired_state.registrations
        if not inspector.is_current(registration)
    ]
    desired_identities = {(registration.kind, registration.name) for registration in desired_state.registrations}

    # Removal runs in the reverse of the order things were registered in: a
    # plugin has to go before the marketplace it came from.
    for registration in reversed(owned_record.registrations):
        is_desired = (registration.kind, registration.name) in desired_identities
        if not is_desired and inspector.is_present(registration):
            registration_operations.append(RegistrationOperation(ACTION_REMOVE, registration))

    return registration_operations


def _key_identity(json_key: JsonKey) -> tuple[str, str, tuple[str, ...]]:
    """Return what identifies a key apart from its value."""
    return (json_key.root_key, json_key.file_path, json_key.key_path)
