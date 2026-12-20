"""Portable, named installation choices kept separately from machine-specific commands."""

from __future__ import annotations

import copy
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Final


class SelectionError(Exception):
    """Raised when the selection file or a named preset cannot be used."""


# Only these fields can cross machines. A preset cannot supply executable commands.
_PORTABLE: Final = {"harnesses", "packs", "skills", "environments", "features", "harnessPacks"}


def _read(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise SelectionError(f"{path}: cannot be read as JSON: {error}") from error

    if not isinstance(data, dict):
        raise SelectionError(f"{path}: the top level must be an object")
    return data


def preset_path(selection_path: Path, name: str) -> Path:
    """Limit inheritance to the same user preset directory."""
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", name):
        raise SelectionError(f"invalid preset name: {name!r}")

    return selection_path.parent.parent / "presets" / f"{name}.json"


def _merge(base: dict, overrides: dict) -> dict:
    """Lists replace their parent. Mapping entries can be overridden independently."""
    result = dict(base)
    for key, value in overrides.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = _merge(result[key], value)
        else:
            result[key] = value
    return result


def resolve_preset(selection_path: Path, name: str, chain: tuple[str, ...] = ()) -> dict:
    """Resolve one parent at a time, rejecting ambiguous or machine-local data."""
    path = preset_path(selection_path, name)
    if name in chain or len(chain) >= 32:
        raise SelectionError(f"invalid preset inheritance: {' -> '.join((*chain, name))}")

    data = _read(path)
    if type(data.get("version")) is not int or data.pop("version") != 1:
        raise SelectionError(f"{path}: expected version 1")

    if "extends" in data:
        parent = resolve_preset(selection_path, data.pop("extends"), (*chain, name))
        data = _merge(parent, data)

    unknown = data.keys() - _PORTABLE
    missing = {"packs", "skills", "harnesses", "environments"} - data.keys()
    if unknown or missing:
        raise SelectionError(f"{path}: unknown {sorted(unknown)}, missing {sorted(missing)}")

    environments = data["environments"]
    allowed = {"paseo": "plugins", "muse": "panels", "vscode": "layer"}
    if not isinstance(environments, dict):
        raise SelectionError(f"{path}: invalid environments")

    for target, settings in environments.items():
        if target not in allowed or not isinstance(settings, dict) or set(settings) != {allowed[target]}:
            raise SelectionError(f"{path}: invalid settings for {target}")

    return data


def effective_config(path: Path, preset: str | None = None) -> dict:
    """Resolve the named selection while keeping local tools and editor profiles."""
    local = _read(path)
    name = (preset if preset is not None else local.get("preset"))
    if name is None:
        return local

    portable = resolve_preset(path, name)
    local_environments = local.get("environments", {})
    if not isinstance(local_environments, dict) or not isinstance(local_environments.get("vscode", {}), dict):
        raise SelectionError(f"{path}: invalid local environments")

    profile = local_environments.get("vscode", {}).get("profile", "")
    portable["environments"].setdefault("vscode", {})["profile"] = profile
    return {**portable, "commands": local.get("commands", {}), "preset": name}


def local_commands(path: Path) -> dict:
    """Allow recovery from the install record even after a preset was moved or removed."""
    return {"commands": _read(path).get("commands", {})}


def _render(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def _difference(parent: dict, child: dict) -> dict:
    """Keep inherited choices live until the child explicitly overrides them."""
    overrides = {}
    for key, value in child.items():
        if key in parent and parent[key] == value:
            continue

        if isinstance(value, dict) and isinstance(parent.get(key), dict):
            overrides[key] = _difference(parent[key], value)
        else:
            overrides[key] = value
    return overrides


def save_preset(path: Path, name: str, data: dict, parent: str | None = None) -> None:
    """Never overwrite another preset or export machine-local settings."""
    destination = preset_path(path, name)
    destination.parent.mkdir(parents=True, exist_ok=True)
    portable = {key: copy.deepcopy(value) for key, value in data.items() if key in _PORTABLE}
    portable["environments"]["vscode"].pop("profile", None)
    if parent is not None:
        inherited = resolve_preset(path, parent)
        changes = _difference(inherited, portable)
        if _merge(inherited, changes) != portable:
            raise SelectionError("cannot remove inherited mapping keys, use --from for an independent copy")
        portable = {"extends": parent, **changes}

    if destination.exists():
        raise SelectionError(f"preset already exists: {name}")

    with destination.open("x", encoding="utf-8", newline="\n") as handle:
        handle.write(_render({"version": 1, **portable}))


def remember_preset(path: Path, name: str, original: bytes) -> None:
    """Update the pointer only after a successful apply, preserving local settings."""
    local = _read(path)
    if local.get("preset") == name:
        return

    local["preset"] = name
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
    try:
        temporary.write_text(_render(local), encoding="utf-8", newline="\n")
        if path.read_bytes() != original:
            raise SelectionError(f"{path} changed while deploying, preset was not remembered")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
