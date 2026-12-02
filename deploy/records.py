"""The install record: what the tool wrote on this machine.

Ownership is decided by this record and by nothing else. A file, a settings
key, a list item or a registration that is not in the record is not the
tool's, whatever its name looks like, and is never changed or removed.

The record holds no timestamp, so deploying the same sources twice leaves it
byte for byte the same.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from desired_states import DesiredState, JsonKey, JsonListItem, Registration

# Version of the record format.
_SCHEMA_VERSION: Final = 1

# Suffix of the temporary file a record is written to before it replaces the original.
_TEMPORARY_SUFFIX: Final = ".adf-tmp"


class RecordError(Exception):
    """Raised when an install record cannot be read."""


@dataclass(frozen=True)
class InstallRecord:
    """What the tool owns on this machine."""

    # SHA-256 of every owned file as it was written, keyed by root key and path relative to that root.
    file_hashes: dict[tuple[str, str], str]

    # Owned keys in shared JSON files, with the value that was written.
    json_keys: tuple[JsonKey, ...]

    # Owned list items in shared JSON files.
    json_list_items: tuple[JsonListItem, ...]

    # Registrations that were made.
    registrations: tuple[Registration, ...]


# Record of a machine the tool has written nothing to.
EMPTY_RECORD: Final = InstallRecord(file_hashes={}, json_keys=(), json_list_items=(), registrations=())


def content_hash(content: bytes) -> str:
    """Return the hash a record identifies file content by."""
    return hashlib.sha256(content).hexdigest()


def record_of(desired_state: DesiredState) -> InstallRecord:
    """Return the record of a machine that matches a desired state."""
    return InstallRecord(
        file_hashes={managed_path: content_hash(content) for managed_path, content in desired_state.files.items()},
        json_keys=desired_state.json_keys,
        json_list_items=desired_state.json_list_items,
        registrations=desired_state.registrations,
    )


def merged_record(committed_record: InstallRecord, pending_record: InstallRecord) -> InstallRecord:
    """Return a record that owns everything either record owns.

    A deploy that stopped half-way leaves its intended record behind as
    pending. Whatever it managed to write must still count as owned, or the
    next deploy would refuse to touch its own leftovers.
    """
    return InstallRecord(
        file_hashes={**pending_record.file_hashes, **committed_record.file_hashes},
        json_keys=_united(committed_record.json_keys, pending_record.json_keys),
        json_list_items=_united(committed_record.json_list_items, pending_record.json_list_items),
        registrations=_united(committed_record.registrations, pending_record.registrations),
    )


def load_record(path: Path) -> InstallRecord:
    """Load a record. A missing file is the empty record."""
    if not path.is_file():
        return EMPTY_RECORD

    try:
        content = json.loads(path.read_text(encoding="utf-8"))
        return InstallRecord(
            file_hashes={
                (root_key, relative_path): file_hash
                for root_key, root_files in content["files"].items()
                for relative_path, file_hash in root_files.items()
            },
            json_keys=tuple(
                JsonKey(entry["root"], entry["file"], tuple(entry["path"]), entry["value"])
                for entry in content["jsonKeys"]
            ),
            json_list_items=tuple(
                JsonListItem(entry["root"], entry["file"], tuple(entry["path"]), entry["item"])
                for entry in content["jsonListItems"]
            ),
            registrations=tuple(
                Registration(entry["kind"], entry["name"], entry["detail"]) for entry in content["registrations"]
            ),
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError, AttributeError) as error:
        raise RecordError(f"{path}: the install record cannot be read: {error!r}") from error


def save_record(record: InstallRecord, path: Path) -> None:
    """Write a record, replacing the previous one in a single step."""
    files: dict[str, dict[str, str]] = {}
    for (root_key, relative_path), file_hash in sorted(record.file_hashes.items()):
        files.setdefault(root_key, {})[relative_path] = file_hash

    content: dict[str, Any] = {
        "schema": _SCHEMA_VERSION,
        "files": files,
        "jsonKeys": [
            {
                "root": json_key.root_key,
                "file": json_key.file_path,
                "path": list(json_key.key_path),
                "value": json_key.value,
            }
            for json_key in record.json_keys
        ],
        "jsonListItems": [
            {
                "root": list_item.root_key,
                "file": list_item.file_path,
                "path": list(list_item.list_path),
                "item": list_item.item,
            }
            for list_item in record.json_list_items
        ],
        "registrations": [
            {"kind": registration.kind, "name": registration.name, "detail": registration.detail}
            for registration in record.registrations
        ],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_name(path.name + _TEMPORARY_SUFFIX)
    temporary_path.write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(temporary_path, path)


def _united(first_entries: tuple[Any, ...], second_entries: tuple[Any, ...]) -> tuple[Any, ...]:
    """Return the entries of both tuples without repeating equal ones, keeping their order."""
    united_entries = list(first_entries)
    united_entries.extend(entry for entry in second_entries if entry not in first_entries)
    return tuple(united_entries)
