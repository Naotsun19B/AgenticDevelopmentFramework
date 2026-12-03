"""Carry out a plan, and keep what is needed to take it back once.

The order of the steps protects running sessions. Files are written before
anything points at them, and things stop being pointed at before their files
are removed. Each file is replaced in a single step, never emptied and
rewritten, because a harness may be reading the directory while it changes.

Before the first change, the content of every file about to be replaced or
removed is copied aside together with the record of the state being left and
a list of what each file about to change holds. That copy is one generation
deep: enough to undo the last deploy. A deploy that continues one that
stopped half-way adds to the copy instead of replacing it, so the generation
stays the state before the first attempt.
"""

from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path
from typing import Final, Protocol

from desired_states import DesiredState, Registration
from json_documents import load_json_document
from locations import PENDING_RECORD_PATH, PREVIOUS_DIRECTORY, RECORD_PATH, Locations
from planners import ACTION_ADD, ACTION_REMOVE, Plan
from records import InstallRecord, content_hash, load_record, record_of, save_record
from text_blocks import load_text_document

# Record of the state a deploy replaced, relative to the previous-generation directory.
_PREVIOUS_RECORD_FILE: Final = "install-record.json"

# Content of replaced and removed files, named by hash, relative to the previous-generation directory.
_PREVIOUS_CONTENT_DIRECTORY: Final = "content"

# List of the files a deploy changed and what each held before, relative to the previous-generation directory.
_PREVIOUS_FILES_FILE: Final = "kept-files.json"

# Version of the format of that list.
_PREVIOUS_FILES_SCHEMA: Final = 1

# What a content hash looks like. The list names kept content by it, so nothing else may stand in its place.
_CONTENT_HASH_PATTERN: Final = re.compile(r"[0-9a-f]{64}")

# Suffix of the temporary file a file is written to before it replaces the original.
_TEMPORARY_SUFFIX: Final = ".adf-tmp"


class RegistrationChanger(Protocol):
    """What the applier needs to change registrations with the harnesses."""

    def add(self, registration: Registration) -> None:
        """Make or refresh a registration."""

    def remove(self, registration: Registration) -> None:
        """Undo a registration."""


class ApplyError(Exception):
    """Raised when a plan cannot be applied."""


def apply_plan(
    plan: Plan,
    desired_state: DesiredState,
    committed_record: InstallRecord,
    locations: Locations,
    registrar: RegistrationChanger,
) -> None:
    """Change the machine as the plan says and record the new state."""
    if plan.conflicts:
        raise ApplyError("the plan has conflicts and was not applied")

    new_record = record_of(desired_state)
    if plan.change_count == 0:
        # Nothing to change on the machine. The record may still gain entries: a file that
        # already had the desired content becomes owned. The kept generation stays as it is.
        if new_record != committed_record:
            save_record(new_record, locations.adf_path(RECORD_PATH))

        locations.adf_path(PENDING_RECORD_PATH).unlink(missing_ok=True)
        return

    _keep_previous_generation(plan, committed_record, locations)

    # From here on the machine may be between two states. The pending record
    # makes whatever gets written count as owned if the deploy stops half-way.
    save_record(new_record, locations.adf_path(PENDING_RECORD_PATH))
    for file_operation in plan.file_operations:
        if file_operation.action != ACTION_REMOVE:
            managed_path = (file_operation.root_key, file_operation.relative_path)
            _write_file(locations.path_of(*managed_path), desired_state.files[managed_path])

    _apply_json_operations(plan, locations, ACTION_ADD)
    _apply_text_block_operations(plan, locations, is_removal=False)
    # Files the new state drops go before any registration is added: a harness or
    # environment loads a plugin when it is registered, and may resolve an import
    # without an extension to a stale file of the old name. Removing a registration
    # needs only its name, so nothing below depends on these files.
    _remove_dropped_files(plan, locations)
    for registration_operation in plan.registration_operations:
        if registration_operation.action == ACTION_ADD:
            registrar.add(registration_operation.registration)

    for registration_operation in plan.registration_operations:
        if registration_operation.action == ACTION_REMOVE:
            registrar.remove(registration_operation.registration)

    _apply_json_operations(plan, locations, ACTION_REMOVE)
    _apply_text_block_operations(plan, locations, is_removal=True)
    # Removing a registration may empty a directory the dropped files lay in (a
    # plugin's dependencies, say); a second pass prunes what is empty now.
    _remove_dropped_files(plan, locations)

    save_record(new_record, locations.adf_path(RECORD_PATH))
    locations.adf_path(PENDING_RECORD_PATH).unlink(missing_ok=True)


def previous_state(locations: Locations) -> DesiredState | None:
    """Return the state the last deploy replaced, or None when nothing was kept.

    The result can be planned and applied like any desired state, which is
    all a rollback is. A file the last deploy changed gets back what it held
    just before, which is an edit made by hand if there was one. A file the
    last deploy did not touch is still on disk and is read from there.
    """
    previous_directory = locations.adf_path(PREVIOUS_DIRECTORY)
    if not (previous_directory / _PREVIOUS_RECORD_FILE).is_file():
        return None

    previous_record = load_record(previous_directory / _PREVIOUS_RECORD_FILE)
    earlier_hashes = _load_earlier_hashes(previous_directory)
    files: dict[tuple[str, str], bytes] = {}
    notes: list[str] = []
    for managed_path, recorded_hash in previous_record.file_hashes.items():
        is_listed = managed_path in earlier_hashes

        # A generation kept before the tool wrote the list names content by the recorded hash.
        earlier_hash = (earlier_hashes[managed_path] if is_listed else recorded_hash)
        if earlier_hash is None:
            # The file was missing before the last deploy, so it is left out and the rollback removes it.
            continue

        kept_content_path = previous_directory / _PREVIOUS_CONTENT_DIRECTORY / earlier_hash
        current_path = locations.path_of(*managed_path)
        if kept_content_path.is_file():
            files[managed_path] = kept_content_path.read_bytes()
        elif not is_listed and current_path.is_file():
            current_content = current_path.read_bytes()
            files[managed_path] = current_content
            if content_hash(current_content) != recorded_hash:
                notes.append(
                    f"{current_path}: holds other content than was recorded and nothing else was kept, "
                    "so it is left as it is"
                )
        else:
            notes.append(f"{current_path}: its earlier content was not kept, so it cannot be restored")

    return DesiredState(
        files=files,
        json_keys=previous_record.json_keys,
        json_list_items=previous_record.json_list_items,
        registrations=previous_record.registrations,
        notes=tuple(notes),
        text_blocks=previous_record.text_blocks,
    )


def _keep_previous_generation(plan: Plan, committed_record: InstallRecord, locations: Locations) -> None:
    """Copy aside the record being left and the content of every file about to change.

    A pending record says the deploy before this one stopped half-way. What
    that deploy kept is then still the state to go back to, and the files it
    had already written no longer hold what they held before it. So this
    deploy adds the files only it changes and keeps the rest as it is.
    """
    previous_directory = locations.adf_path(PREVIOUS_DIRECTORY)
    is_continuation = (
        locations.adf_path(PENDING_RECORD_PATH).is_file() and
        (previous_directory / _PREVIOUS_FILES_FILE).is_file() and
        (previous_directory / _PREVIOUS_RECORD_FILE).is_file()
    )
    earlier_hashes = (_load_earlier_hashes(previous_directory) if is_continuation else {})
    if not is_continuation and previous_directory.exists():
        shutil.rmtree(previous_directory)

    content_directory = previous_directory / _PREVIOUS_CONTENT_DIRECTORY
    content_directory.mkdir(parents=True, exist_ok=True)
    for file_operation in plan.file_operations:
        managed_path = (file_operation.root_key, file_operation.relative_path)
        if managed_path in earlier_hashes:
            # The unfinished deploy listed this file before it changed it.
            continue

        if file_operation.action == ACTION_ADD:
            earlier_hashes[managed_path] = None
            continue

        current_content = locations.path_of(*managed_path).read_bytes()
        earlier_hashes[managed_path] = content_hash(current_content)
        (content_directory / content_hash(current_content)).write_bytes(current_content)

    _save_earlier_hashes(earlier_hashes, previous_directory)
    if not is_continuation:
        save_record(committed_record, previous_directory / _PREVIOUS_RECORD_FILE)


def _load_earlier_hashes(previous_directory: Path) -> dict[tuple[str, str], str | None]:
    """Return the hash of what each file the last deploy changed held before, None for a file that was missing.

    A generation kept before the tool wrote this list has none, which reads as an empty list.
    """
    list_path = previous_directory / _PREVIOUS_FILES_FILE
    if not list_path.is_file():
        return {}

    try:
        content = json.loads(list_path.read_text(encoding="utf-8"))
        if content["schema"] != _PREVIOUS_FILES_SCHEMA:
            raise ValueError(f"format {content['schema']!r} is not the format {_PREVIOUS_FILES_SCHEMA} this tool reads")

        earlier_hashes: dict[tuple[str, str], str | None] = {}
        for entry in content["files"]:
            root_key, relative_path, earlier_hash = (entry["root"], entry["file"], entry["hash"])
            if not isinstance(root_key, str) or not isinstance(relative_path, str):
                raise ValueError(f"{entry!r} does not name a file")

            is_hash = isinstance(earlier_hash, str) and _CONTENT_HASH_PATTERN.fullmatch(earlier_hash) is not None
            if earlier_hash is not None and not is_hash:
                raise ValueError(f"{earlier_hash!r} is not a content hash")

            earlier_hashes[(root_key, relative_path)] = earlier_hash

        return earlier_hashes
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ApplyError(f"{list_path}: the list of kept files cannot be read: {error!r}") from error


def _save_earlier_hashes(earlier_hashes: dict[tuple[str, str], str | None], previous_directory: Path) -> None:
    """Write the list of what each changed file held before, replacing the previous list in a single step."""
    content = {
        "schema": _PREVIOUS_FILES_SCHEMA,
        "files": [
            {"root": root_key, "file": relative_path, "hash": earlier_hash}
            for (root_key, relative_path), earlier_hash in sorted(earlier_hashes.items())
        ],
    }
    list_path = previous_directory / _PREVIOUS_FILES_FILE
    temporary_path = list_path.with_name(list_path.name + _TEMPORARY_SUFFIX)
    temporary_path.write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(temporary_path, list_path)


def _apply_json_operations(plan: Plan, locations: Locations, action: str) -> None:
    """Apply the additions or the removals of the plan to the shared JSON files.

    Each file is loaded, changed and saved in one go. A document is never held
    across a harness command, because those commands edit the same files.
    """
    file_keys = {
        (operation.json_key.root_key, operation.json_key.file_path)
        for operation in plan.json_key_operations
        if operation.action == action
    }
    file_keys.update(
        (operation.list_item.root_key, operation.list_item.file_path)
        for operation in plan.json_list_operations
        if operation.action == action
    )
    for root_key, file_path in sorted(file_keys):
        document = load_json_document(locations.path_of(root_key, file_path))
        for key_operation in plan.json_key_operations:
            json_key = key_operation.json_key
            if key_operation.action != action or (json_key.root_key, json_key.file_path) != (root_key, file_path):
                continue

            if action == ACTION_ADD:
                document.set_value(json_key.key_path, json_key.value)
            else:
                document.remove_value(json_key.key_path)

        for list_operation in plan.json_list_operations:
            list_item = list_operation.list_item
            if list_operation.action != action or (list_item.root_key, list_item.file_path) != (root_key, file_path):
                continue

            if action == ACTION_ADD:
                document.append_item(list_item.list_path, list_item.item)
            else:
                document.remove_item(list_item.list_path, list_item.item)

        document.save()


def _apply_text_block_operations(plan: Plan, locations: Locations, is_removal: bool) -> None:
    """Write or remove the blocks of the plan in the shared text files.

    Blocks are written after the files they point at exist, and removed before those files go.
    """
    for block_operation in plan.text_block_operations:
        if (block_operation.action == ACTION_REMOVE) != is_removal:
            continue

        text_block = block_operation.text_block
        document = load_text_document(locations.path_of(text_block.root_key, text_block.file_path))
        if is_removal:
            document.remove_block(text_block.name)
        else:
            document.set_block(text_block.name, text_block.content)

        document.save()


def _write_file(file_path: Path, content: bytes) -> None:
    """Write a file so that a reader sees either the old content or the new, never a part."""
    file_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = file_path.with_name(file_path.name + _TEMPORARY_SUFFIX)
    temporary_path.write_bytes(content)
    os.replace(temporary_path, file_path)


def _remove_dropped_files(plan: Plan, locations: Locations) -> None:
    """Remove every file the plan drops, with the directories that leaves empty. Safe to repeat."""
    for file_operation in plan.file_operations:
        if file_operation.action == ACTION_REMOVE:
            root_directory = locations.roots[file_operation.root_key]
            _remove_file(root_directory / file_operation.relative_path, root_directory)


def _remove_file(file_path: Path, root_directory: Path) -> None:
    """Remove a file and every directory below the root that the removal left empty."""
    file_path.unlink(missing_ok=True)
    for parent_directory in file_path.parents:
        if parent_directory == root_directory or root_directory not in parent_directory.parents:
            return

        try:
            parent_directory.rmdir()
        except OSError:
            # The directory still holds something that is not this tool's, so it stays.
            return
