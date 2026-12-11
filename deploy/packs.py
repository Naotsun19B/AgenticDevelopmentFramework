"""Load the harness-neutral sources of this repository into memory.

The loader only reads and parses. Whether the loaded content is acceptable is
decided by the validators, so that every problem is reported in one pass.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from frontmatters import Document, FrontmatterError, parse_document

# Directory of feature packs, relative to the repository root.
PACKS_DIRECTORY: Final = "plugins"

# Directory of the development-environment sources, relative to the repository root.
ENVIRONMENTS_DIRECTORY: Final = "environments"

# Directory of the packs that only make sense with one environment, relative to that environment's directory.
ENVIRONMENT_PACKS_DIRECTORY: Final = "packs"

# Directory of standalone skills, relative to the repository root.
STANDALONE_SKILLS_DIRECTORY: Final = "skills"

# Directory of harness-specific layers, relative to the repository root.
HARNESSES_DIRECTORY: Final = "harnesses"

# Directory of the packs that only make sense with one harness, relative to that harness's directory.
HARNESS_PACKS_DIRECTORY: Final = "packs"

# File that defines a skill inside its directory.
SKILL_FILE_NAME: Final = "SKILL.md"

# Agent Plugins manifest at the root of a pack.
MANIFEST_FILE_NAME: Final = "plugin.json"

# Neutral hook definitions of a pack, relative to the pack root.
HOOKS_FILE_PATH: Final = "hooks/hooks.json"

# Directory of the scripts a pack ships, relative to the pack root.
SCRIPTS_DIRECTORY: Final = "scripts"

# Directory of the documents several skills and roles of a pack read, relative to the pack root.
REFERENCES_DIRECTORY: Final = "references"

# Directory of the rules a pack wants every session to read, relative to the pack root.
RULES_DIRECTORY: Final = "rules"

# Namespace of this framework's entries in the manifest's "extensions". Agent Plugins asks for a
# reverse-domain name the client controls; this one is built from the GitHub owner of the repository.
EXTENSION_NAMESPACE: Final = "io.github.naotsun19b.adf"

# Key of the manifest extension that lists the packs this pack can use but does not need.
OPTIONAL_PACKS_KEY: Final = "optionalPacks"

# File that states the facts about one harness that scripts need at run time, below the harness directory.
HARNESS_FACTS_FILE_NAME: Final = "harness.json"

# Key of the harness facts that describes how to recognise the agent process of a session.
FACTS_SESSION: Final = "session"

# Key of the session facts that lists the executable names of the agent process.
FACTS_PROCESS_NAMES: Final = "processNames"

# Key of the session facts that names the environment variable through which the harness tells the
# processes of its shell tool the PID of the agent process.
FACTS_SHELL_PID_VARIABLE: Final = "shellPidVariable"

# Key of the session facts that names the environment variable through which the harness tells the
# processes of its shell tool and its hooks the identifier of the session.
FACTS_SHELL_SESSION_ID_VARIABLE: Final = "shellSessionIdVariable"

# Key of the session facts that names the directory, relative to the harness's own directory, in
# which the harness keeps one JSON record per live session.
FACTS_RECORDS_DIRECTORY: Final = "recordsDirectory"

# Key of the harness facts that describes where the harness keeps what its agent remembers across sessions.
FACTS_MEMORY: Final = "memory"

# Key of the memory facts that lists the directories of those notes, relative to the harness's own
# directory. A path part that is a single asterisk stands for every directory at that place.
FACTS_MEMORY_DIRECTORIES: Final = "directories"

# Path part of a memory directory that stands for every directory at that place.
MEMORY_DIRECTORY_WILDCARD: Final = "*"

# Kind of tool of a hook that applies to the tools of MCP servers.
HOOK_TOOL_MCP: Final = "mcp"

# Harnesses that have each neutral hook event only some harnesses have. An event that is not listed
# exists in every harness. A hook on an event a harness lacks is left out for it. Codex runs no hook
# when a turn dies on an API error, and Antigravity runs none when a subagent starts. Antigravity has
# no event for a submitted prompt either; its hook before a model call stands in for one (the
# hook adapter runs a prompt hook once for each new input of the person).
HOOK_EVENT_HARNESSES: Final = {
    "turn-failure": ("claude",),
    "session-end": ("claude", "codex"),
    "prompt-submit": ("claude", "codex", "antigravity"),
    "subagent-start": ("claude", "codex"),
}

# Harnesses with no hook registration a deploy can write. Every hook is left
# out for them, whatever its event or tool, and the generation note says so:
# a hook without a tool limit ("before-tool" for every tool, the turn-ending
# "stop") is left out just the same, never silently.
HOOKLESS_HARNESSES: Final = ("muse",)

# Directory of the files only one harness can use, below the harness directory, one folder per pack.
HARNESS_EXTENSIONS_DIRECTORY: Final = "extensions"

# Key of an overlay that adds fields to the manifest a harness reads for the pack.
OVERLAY_MANIFEST_KEY: Final = "manifest"

# Key of an overlay that limits rules of the pack to the files they are about, keyed by rule name.
OVERLAY_RULES_KEY: Final = "rules"

# Key of one rule in that section: the glob patterns of the files whose reading loads the rule.
OVERLAY_RULE_PATHS_KEY: Final = "paths"

# File in which a plugin, or the part of a pack written for one harness, declares what it takes from elsewhere.
IMPORTS_FILE: Final = "imports.json"

# Folder name every import destination must contain, so that copies are never mistaken for sources.
IMPORTED_DIRECTORY: Final = "vendored-modules"

# Folders that never belong to the sources: installed dependencies, copies, caches.
UNTRACKED_DIRECTORIES: Final = ("node_modules", IMPORTED_DIRECTORY, "__pycache__")

# Manifest fields copied as they are from the neutral manifest into a harness manifest.
COPIED_MANIFEST_FIELDS: Final = ("description", "author", "homepage", "repository", "license", "keywords")

# Overlay file that carries harness-specific data for the standalone skills.
STANDALONE_OVERLAY_NAME: Final = "standalone-skills"


class RepositoryError(Exception):
    """Raised when a source file cannot be read or parsed at all."""


@dataclass(frozen=True)
class Skill:
    """One skill: a directory with SKILL.md and the files it ships."""

    # Folder name of the skill. The declared name must match it.
    name: str

    # Directory that holds SKILL.md.
    directory: Path

    # Parsed SKILL.md.
    skill_document: Document


@dataclass(frozen=True)
class Role:
    """One subagent role in the neutral form."""

    # File name of the role definition without the extension.
    name: str

    # Path of the role definition.
    path: Path

    # Parsed role definition: neutral attributes and the instructions.
    role_document: Document


@dataclass(frozen=True)
class HookDefinition:
    """One hook in the neutral form."""

    # Name of the hook, unique in its pack.
    name: str

    # Neutral event name, such as "before-tool".
    event: str

    # Neutral kind of tool the hook applies to, such as "shell". Empty for every tool.
    tool: str

    # Start of the names of the MCP servers whose tools the hook applies to. Empty unless the tool is
    # "mcp".
    server: str

    # Program that runs the script, such as "python".
    runtime: str

    # Path of the script relative to the pack root.
    script: str

    # Harnesses that use this hook. Empty means every harness with the event.
    harnesses: tuple[str, ...] = ()


@dataclass(frozen=True)
class Pack:
    """One feature pack."""

    # Folder name of the pack. The manifest name must match it.
    name: str

    # Root directory of the pack.
    directory: Path

    # Parsed Agent Plugins manifest.
    manifest: dict[str, Any]

    # Skills of the pack, sorted by name.
    skills: tuple[Skill, ...]

    # Roles of the pack, sorted by name.
    roles: tuple[Role, ...]

    # Hooks of the pack, in file order.
    hooks: tuple[HookDefinition, ...]

    # The only harness the pack is generated for, or None when it is generated for every harness.
    harness: str | None = None


@dataclass(frozen=True)
class Repository:
    """Everything the deploy tool reads from the repository."""

    # Repository root.
    root: Path

    # Feature packs, sorted by name.
    packs: tuple[Pack, ...]

    # Skills that do not belong to a pack, sorted by name.
    standalone_skills: tuple[Skill, ...]

    # Overlays keyed by harness name, then by pack name (or the standalone overlay name).
    overlays: dict[str, dict[str, dict[str, Any]]]

    # Facts about each harness that scripts need at run time, keyed by harness name.
    harness_facts: dict[str, dict[str, Any]]

    # Directories of harness-only files, keyed by harness name, then by pack name.
    extensions: dict[str, dict[str, Path]]


def load_repository(root: Path) -> Repository:
    """Load packs, standalone skills and harness overlays from a repository root."""
    pack_directories = _sorted_directories(root / PACKS_DIRECTORY)
    for environment_directory in _sorted_directories(root / ENVIRONMENTS_DIRECTORY):
        pack_directories.extend(_sorted_directories(environment_directory / ENVIRONMENT_PACKS_DIRECTORY))

    loaded_packs = [_load_pack(pack_directory, None) for pack_directory in pack_directories]
    for harness_directory in _sorted_directories(root / HARNESSES_DIRECTORY):
        loaded_packs.extend(
            _load_pack(pack_directory, harness_directory.name)
            for pack_directory in _sorted_directories(harness_directory / HARNESS_PACKS_DIRECTORY)
        )

    packs = tuple(sorted(loaded_packs, key=lambda pack: pack.name))
    pack_names = [pack.name for pack in packs]
    repeated_names = sorted({pack_name for pack_name in pack_names if pack_names.count(pack_name) > 1})
    if repeated_names:
        raise RepositoryError(f"more than one pack is named {', '.join(repeated_names)}")

    standalone_skills = _load_skills(root / STANDALONE_SKILLS_DIRECTORY)
    overlays = _load_overlays(root / HARNESSES_DIRECTORY)
    harness_facts = _load_harness_facts(root / HARNESSES_DIRECTORY)
    return Repository(
        root=root,
        packs=packs,
        standalone_skills=standalone_skills,
        overlays=overlays,
        harness_facts=harness_facts,
        extensions=_load_extensions(root / HARNESSES_DIRECTORY),
    )


def read_json(path: Path) -> dict[str, Any]:
    """Read a JSON file whose top level must be an object."""
    try:
        parsed_content = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RepositoryError(f"{path}: {error}") from error

    if not isinstance(parsed_content, dict):
        raise RepositoryError(f"{path}: the top level must be a JSON object")

    return parsed_content


def _sorted_directories(parent: Path) -> list[Path]:
    """Return the child directories of a directory in name order (empty if it is missing)."""
    if not parent.is_dir():
        return []

    return sorted(child for child in parent.iterdir() if child.is_dir())


def _read_document(path: Path) -> Document:
    """Read and parse one Markdown file with frontmatter."""
    try:
        return parse_document(path.read_text(encoding="utf-8"))
    except (OSError, FrontmatterError) as error:
        raise RepositoryError(f"{path}: {error}") from error


def _load_pack(pack_directory: Path, harness: str | None) -> Pack:
    """Load one pack directory."""
    manifest_path = pack_directory / MANIFEST_FILE_NAME
    manifest = (read_json(manifest_path) if manifest_path.is_file() else {})
    roles_directory = pack_directory / "roles"
    role_paths = (sorted(roles_directory.glob("*.md")) if roles_directory.is_dir() else [])
    roles = tuple(
        Role(name=role_path.stem, path=role_path, role_document=_read_document(role_path))
        for role_path in role_paths
    )
    return Pack(
        name=pack_directory.name,
        directory=pack_directory,
        manifest=manifest,
        skills=_load_skills(pack_directory / "skills"),
        roles=roles,
        hooks=_load_hooks(pack_directory / HOOKS_FILE_PATH),
        harness=harness,
    )


def _load_hooks(hooks_path: Path) -> tuple[HookDefinition, ...]:
    """Load the neutral hook definitions of a pack (empty when it has none).

    Missing or mistyped fields become empty strings here and are reported by
    the validators, so that every problem of a file is listed at once.
    """
    if not hooks_path.is_file():
        return ()

    hook_entries = read_json(hooks_path).get("hooks", [])
    if not isinstance(hook_entries, list):
        raise RepositoryError(f"{hooks_path}: 'hooks' must be a list")

    return tuple(
        HookDefinition(
            name=_text_field(hook_entry, "name"),
            event=_text_field(hook_entry, "event"),
            tool=_text_field(hook_entry, "tool"),
            server=_text_field(hook_entry, "server"),
            runtime=_text_field(hook_entry, "runtime"),
            script=_text_field(hook_entry, "script"),
            harnesses=_hook_harnesses(hook_entry, hooks_path),
        )
        for hook_entry in hook_entries
    )


def _hook_harnesses(entry: object, hooks_path: Path) -> tuple[str, ...]:
    """Read an optional explicit list of harnesses without treating invalid input as unrestricted."""
    if not isinstance(entry, dict) or "harnesses" not in entry:
        return ()

    harnesses = entry["harnesses"]
    if not isinstance(harnesses, list) or not harnesses or not all(isinstance(name, str) for name in harnesses):
        raise RepositoryError(f"{hooks_path}: hook 'harnesses' must be a nonempty list of names")

    return tuple(harnesses)


def _text_field(entry: object, field_name: str) -> str:
    """Return a string field of a JSON object, or an empty string when it is absent or not a string."""
    field_value = (entry.get(field_name) if isinstance(entry, dict) else None)
    return (field_value if isinstance(field_value, str) else "")


def _load_skills(skills_root: Path) -> tuple[Skill, ...]:
    """Load every directory under a skills root that holds SKILL.md."""
    skills: list[Skill] = []
    for skill_directory in _sorted_directories(skills_root):
        skill_path = skill_directory / SKILL_FILE_NAME
        if not skill_path.is_file():
            continue

        skills.append(
            Skill(
                name=skill_directory.name,
                directory=skill_directory,
                skill_document=_read_document(skill_path),
            )
        )

    return tuple(skills)


def _load_overlays(harnesses_root: Path) -> dict[str, dict[str, dict[str, Any]]]:
    """Load ``harnesses/<harness>/overlays/<pack>.json`` for every harness."""
    overlays: dict[str, dict[str, dict[str, Any]]] = {}
    for harness_directory in _sorted_directories(harnesses_root):
        overlays_directory = harness_directory / "overlays"
        if not overlays_directory.is_dir():
            continue

        overlays[harness_directory.name] = {
            overlay_path.stem: read_json(overlay_path)
            for overlay_path in sorted(overlays_directory.glob("*.json"))
        }

    return overlays


def _load_harness_facts(harnesses_root: Path) -> dict[str, dict[str, Any]]:
    """Load ``harnesses/<harness>/harness.json`` for every harness that has one."""
    return {
        harness_directory.name: read_json(harness_directory / HARNESS_FACTS_FILE_NAME)
        for harness_directory in _sorted_directories(harnesses_root)
        if (harness_directory / HARNESS_FACTS_FILE_NAME).is_file()
    }


def _load_extensions(harnesses_root: Path) -> dict[str, dict[str, Path]]:
    """Find ``harnesses/<harness>/extensions/<pack>/`` for every harness."""
    return {
        harness_directory.name: {
            extension_directory.name: extension_directory
            for extension_directory in _sorted_directories(harness_directory / HARNESS_EXTENSIONS_DIRECTORY)
        }
        for harness_directory in _sorted_directories(harnesses_root)
    }


def has_hook_event(harness: str, hook: HookDefinition) -> bool:
    """Return whether a harness has the event a hook runs on."""
    return (
        harness not in HOOKLESS_HARNESSES and
        (not hook.harnesses or harness in hook.harnesses) and
        harness in HOOK_EVENT_HARNESSES.get(hook.event, (harness,))
    )


def packs_of(repository: Repository, harness: str) -> tuple[Pack, ...]:
    """Return the packs that are generated for a harness.

    These are the packs bound to it, and the common packs that hold something its agent can use.
    A common pack that only holds code other parts take in, or that is extended for another
    harness only, would reach this harness as an empty plugin, so it is left out.
    """
    return tuple(pack for pack in repository.packs if _is_generated_for(repository, pack, harness))


def _is_generated_for(repository: Repository, pack: Pack, harness: str) -> bool:
    """Return whether a pack leaves anything in the plugin of a harness besides its scripts."""
    if pack.harness is not None:
        return pack.harness == harness

    has_rules = any((pack.directory / RULES_DIRECTORY).glob("*.md"))
    has_hooks = any(has_hook_event(harness, hook) for hook in pack.hooks)
    has_agent_content = bool(pack.skills or pack.roles or has_hooks or has_rules)
    return has_agent_content or pack.name in repository.extensions.get(harness, {})


def extension_files(repository: Repository, harness: str, pack_name: str) -> dict[str, bytes]:
    """Return the files one harness adds to a pack, keyed by path relative to the pack root.

    These are copied byte for byte: they are written for that harness, so nothing in them is neutral.
    The declaration of what the extension takes from elsewhere is not one of them; what it names is
    copied in by the generator. Nor are the extension's rules: they are generated like the pack's own.
    """
    extension_directory = repository.extensions.get(harness, {}).get(pack_name)
    if extension_directory is None:
        return {}

    files: dict[str, bytes] = {}
    for file_path in sorted(extension_directory.rglob("*")):
        relative_path = file_path.relative_to(extension_directory)
        if (
            file_path.is_file() and
            relative_path.as_posix() != IMPORTS_FILE and
            not _is_rule_file(relative_path) and
            not any(part in UNTRACKED_DIRECTORIES for part in relative_path.parts[:-1])
        ):
            files[relative_path.as_posix()] = file_path.read_bytes()

    return files


def extension_rule_paths(repository: Repository, harness: str, pack_name: str) -> tuple[Path, ...]:
    """Return the rules one harness adds to a pack, in name order.

    A harness extension may hold rules that only make sense in that harness, such as
    how to work within its sandbox. They reach the instruction file of that harness
    beside the pack's own rules, and only when the pack is installed there.
    """
    extension_directory = repository.extensions.get(harness, {}).get(pack_name)
    if extension_directory is None:
        return ()

    return tuple(
        sorted(rule_path for rule_path in (extension_directory / RULES_DIRECTORY).glob("*.md") if rule_path.is_file())
    )


def _is_rule_file(relative_path: Path) -> bool:
    """Return whether a path relative to a pack or an extension root names a rule file."""
    return (
        len(relative_path.parts) == 2 and
        relative_path.parts[0] == RULES_DIRECTORY and
        relative_path.suffix == ".md"
    )


def overlay_manifest(repository: Repository, harness: str, pack_name: str) -> dict[str, Any]:
    """Return the fields a harness overlay adds to the manifest of a pack."""
    manifest_fields = repository.overlays.get(harness, {}).get(pack_name, {}).get(OVERLAY_MANIFEST_KEY, {})
    return (dict(manifest_fields) if isinstance(manifest_fields, dict) else {})


def overlay_rule_paths(repository: Repository, harness: str, pack_name: str, rule_name: str) -> tuple[str, ...]:
    """Return the glob patterns a harness overlay limits one rule of a pack to.

    An empty result means the rule is not limited: every session reads it.
    """
    rules_section = repository.overlays.get(harness, {}).get(pack_name, {}).get(OVERLAY_RULES_KEY, {})
    rule_overlay = (rules_section.get(rule_name, {}) if isinstance(rules_section, dict) else {})
    rule_paths = (rule_overlay.get(OVERLAY_RULE_PATHS_KEY, []) if isinstance(rule_overlay, dict) else [])
    return (tuple(rule_paths) if isinstance(rule_paths, list) else ())


def optional_packs_of(pack: Pack) -> frozenset[str]:
    """Return the names of the packs a pack may refer to without requiring them.

    A reference to one of these packs is not checked when that pack is not in
    the repository: it may live elsewhere, or not be installed at all, and the
    text that refers to it has to say what happens then.
    """
    extension = pack.manifest.get("extensions", {}).get(EXTENSION_NAMESPACE, {})
    listed_packs = (extension.get(OPTIONAL_PACKS_KEY, []) if isinstance(extension, dict) else [])
    if not isinstance(listed_packs, list):
        return frozenset()

    return frozenset(pack_name for pack_name in listed_packs if isinstance(pack_name, str))
