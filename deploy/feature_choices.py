"""Resolve optional pack contributions before generating harness and environment files."""

from __future__ import annotations

import copy
import dataclasses
import re
from typing import Any

from packs import Repository, RepositoryError, read_json


def _names(value: object, label: str) -> list[str]:
    """Reject malformed declarations even when a feature is disabled."""
    if not isinstance(value, list) or not all(isinstance(name, str) and name for name in value):
        raise RepositoryError(f"{label}: expected a list of names")
    return value


def catalog(repository: Repository) -> dict[str, dict[str, Any]]:
    """Index pack-local declarations and check that their targets still exist."""
    definitions: dict[str, dict[str, Any]] = {}
    for pack in repository.packs:
        path = pack.directory / "features.json"
        if not path.is_file():
            continue

        for name, spec in read_json(path).items():
            key = f"{pack.name}.{name}"
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name) or not isinstance(spec, dict):
                raise RepositoryError(f"{path}: invalid feature {name}")

            unknown = set(spec) - {"skills", "hooks", "scripts", "extension", "tools", "requires", "paseoFlag"}
            if unknown:
                raise RepositoryError(f"{key}: unknown fields {sorted(unknown)}")

            for field, members in (("skills", pack.skills), ("hooks", pack.hooks)):
                missing = set(_names(spec.get(field, []), key)) - {member.name for member in members}
                if missing:
                    raise RepositoryError(f"{key}: unknown {field} {sorted(missing)}")

            for script in _names(spec.get("scripts", []), key):
                if not re.fullmatch(r"[\w.-]+", script) or not (pack.directory / "scripts" / script).is_file():
                    raise RepositoryError(f"{key}: unknown script {script}")

            harness = spec.get("extension", "")
            if not isinstance(harness, str) or (harness and pack.name not in repository.extensions.get(harness, {})):
                raise RepositoryError(f"{key}: unknown extension {harness}")

            tools = spec.get("tools", {})
            if not isinstance(tools, dict):
                raise RepositoryError(f"{key}: expected a tool mapping")

            overlay = repository.overlays.get(harness, {}).get(pack.name, {})
            for skill, names in tools.items():
                fields = overlay.get("skills", {}).get(skill, {}).get("frontmatter", {})
                allowed = fields.get("allowed-tools", "").split(", ")
                if not set(_names(names, key)) <= set(allowed):
                    raise RepositoryError(f"{key}: unknown tool on {skill}")

            if "paseoFlag" in spec:
                flag = spec["paseoFlag"]
                if not isinstance(flag, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]*", flag):
                    raise RepositoryError(f"{key}: invalid Paseo flag")

            definitions[key] = spec

    visited: set[str] = set()

    def visit(key: str, chain: tuple[str, ...]) -> None:
        if key in chain or key not in definitions:
            raise RepositoryError(f"invalid feature dependency: {' -> '.join((*chain, key))}")

        if key not in visited:
            for dependency in _names(definitions[key].get("requires", []), key):
                visit(dependency, (*chain, key))
            visited.add(key)

    for key in definitions:
        visit(key, ())
    return definitions


def resolve_features(
    repository: Repository,
    selected_packs: tuple[str, ...],
    choices: dict[str, bool],
    is_explicit: bool,
) -> dict[str, dict[str, Any]]:
    """Return disabled contributions. Snapshots never opt in to newly added features."""
    definitions = catalog(repository)
    unknown = choices.keys() - definitions.keys()
    if unknown:
        raise RepositoryError(f"unknown features: {sorted(unknown)}")

    disabled = {key: spec for key, spec in definitions.items() if not choices.get(key, not is_explicit)}
    for key, spec in definitions.items():
        if key in disabled or key.partition(".")[0] not in selected_packs:
            continue

        for dependency in spec.get("requires", []):
            if dependency in disabled or dependency.partition(".")[0] not in selected_packs:
                raise RepositoryError(f"{key} requires {dependency}")

    return disabled


def filter_features(repository: Repository, disabled: dict[str, dict[str, Any]]) -> Repository:
    """Filter a copy so separate presets can be generated from the same sources."""
    extensions = copy.deepcopy(repository.extensions)
    overlays = copy.deepcopy(repository.overlays)
    packs = {pack.name: pack for pack in repository.packs}
    for key, spec in disabled.items():
        name = key.partition(".")[0]
        if name not in packs:
            continue

        pack = packs[name]
        packs[name] = dataclasses.replace(
            pack,
            skills=tuple(skill for skill in pack.skills if skill.name not in spec.get("skills", ())),
            hooks=tuple(hook for hook in pack.hooks if hook.name not in spec.get("hooks", ())),
            excluded_scripts=(*pack.excluded_scripts, *spec.get("scripts", ())),
        )
        if harness := spec.get("extension"):
            extensions[harness].pop(name, None)
            for skill, tools in spec.get("tools", {}).items():
                fields = overlays[harness][name]["skills"][skill]["frontmatter"]
                fields["allowed-tools"] = ", ".join(
                    tool for tool in fields["allowed-tools"].split(", ") if tool not in tools
                )

    return dataclasses.replace(repository, packs=tuple(packs.values()), extensions=extensions, overlays=overlays)
