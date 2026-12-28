"""Check the neutral sources before anything is generated from them.

Generation only runs when no error is found, so that a broken source never
reaches a harness. The checks cover the published formats (Agent Skills
frontmatter, Agent Plugins manifest), this framework's own conventions (roles,
overlays, placeholders) and the dependency boundary: common packs must not
mention a specific harness or a path on somebody's machine.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_adapters import adapter_of, bundles_hook_file, has_path_scoped_rules, pack_harnesses
from imports import HARNESS_EXTENSION_ORIGINS, PluginImport, extension_imports, import_problems
from packs import (
    COPIED_MANIFEST_FIELDS,
    EXTENSION_NAMESPACE,
    FACTS_MEMORY,
    FACTS_MEMORY_DIRECTORIES,
    FACTS_PROCESS_NAMES,
    FACTS_RECORDS_DIRECTORY,
    FACTS_SESSION,
    FACTS_SHELL_PID_VARIABLE,
    FACTS_SHELL_SESSION_ID_VARIABLE,
    HARNESS_EXTENSIONS_DIRECTORY,
    HARNESS_FACTS_FILE_NAME,
    HOOK_TOOL_MCP,
    HOOKS_FILE_PATH,
    IMPORTS_FILE,
    MANIFEST_FILE_NAME,
    MEMORY_DIRECTORY_WILDCARD,
    OPTIONAL_PACKS_KEY,
    OVERLAY_MANIFEST_KEY,
    OVERLAY_RULE_PATHS_KEY,
    OVERLAY_RULES_KEY,
    REFERENCES_DIRECTORY,
    RULES_DIRECTORY,
    SCRIPTS_DIRECTORY,
    SKILL_FILE_NAME,
    STANDALONE_OVERLAY_NAME,
    STANDALONE_SKILLS_DIRECTORY,
    Pack,
    Repository,
    RepositoryError,
    Role,
    Skill,
    extension_files,
    extension_rule_paths,
    optional_packs_of,
    read_json,
)
from placeholders import (
    KIND_ARGUMENTS,
    KIND_ASK,
    KIND_HARNESS,
    KIND_REFERENCE,
    KIND_ROLE,
    KIND_RUN,
    KIND_SKILL,
    KNOWN_KINDS,
    find_placeholders,
    split_reference,
)

# Severity of a finding that blocks generation.
SEVERITY_ERROR: Final = "error"

# Severity of a finding that is reported without blocking generation.
SEVERITY_WARNING: Final = "warning"

# Frontmatter fields the Agent Skills standard defines. Nothing else may appear in a neutral skill.
STANDARD_SKILL_FIELDS: Final = ("name", "description", "license", "compatibility", "metadata", "allowed-tools")

# Top-level fields the Agent Plugins 1.0.0 manifest allows (a closed schema).
MANIFEST_FIELDS: Final = (
    "$schema",
    "name",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "extensions",
)

# Frontmatter fields of a neutral role definition.
ROLE_FIELDS: Final = ("name", "description", "access", "model-tier", "max-turns")

# Values of a role's "access" field.
ROLE_ACCESS_VALUES: Final = ("read-only", "read-write")

# Values of a role's "model-tier" field.
ROLE_MODEL_TIERS: Final = ("high", "standard", "fast")

# Neutral hook events that belong to one tool call, so that a hook on them can be limited to a kind of tool.
HOOK_TOOL_EVENTS: Final = ("before-tool", "after-tool")

# Neutral hook events the tool can generate for.
HOOK_EVENTS: Final = (
    *HOOK_TOOL_EVENTS,
    "session-start",
    "session-end",
    "prompt-submit",
    "stop",
    "turn-failure",
    "subagent-start",
)

# Neutral kinds of tool a hook can be limited to. The empty string means every tool.
HOOK_TOOLS: Final = ("", "shell", "edit", "question", "subagent", HOOK_TOOL_MCP)

# What the start of an MCP server name in a hook may consist of.
_MCP_SERVER_PATTERN: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")

# Keys the session facts of a harness may have.
_SESSION_FACT_KEYS: Final = (
    FACTS_PROCESS_NAMES,
    FACTS_SHELL_PID_VARIABLE,
    FACTS_SHELL_SESSION_ID_VARIABLE,
    FACTS_RECORDS_DIRECTORY,
)

# Programs that can run a hook script.
HOOK_RUNTIMES: Final = ("python", "node")

# Longest skill description the Agent Skills standard allows.
_MAXIMUM_DESCRIPTION_LENGTH: Final = 1024

# Skill and role names: lowercase words joined by single hyphens.
_SKILL_NAME_PATTERN: Final = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")

# Pack names: lowercase letters, digits, hyphens and periods, alphanumeric at both ends.
_PACK_NAME_PATTERN: Final = re.compile(r"^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$")

# Longest skill, role or pack name.
_MAXIMUM_NAME_LENGTH: Final = 64

# Names a pack may not take. Packs write their files into a project under ".agents/<pack>/", and
# harnesses read ".agents/skills/" and ".agents/plugins/" there, so a pack of either name would
# write into a folder a harness reads.
_RESERVED_PACK_NAMES: Final = ("skills", "plugins")

# A path inside a user's home directory, on Windows, macOS or Linux.
_USER_PATH_PATTERN: Final = re.compile(r"[A-Za-z]:[\\/]+Users[\\/]|/Users/[A-Za-z0-9]|/home/[A-Za-z0-9]")

# A path into a project's settings folder of one harness, with "{folder}" standing for the escaped folder
# name: "<folder>/<name>", or the folder as the first part of a joined path (`join(".x", "y")`,
# `Path(".x") / "y"`). A pack writes its project files under ".agents/<pack>/" instead. The folder named
# on its own (in an exclusion list) is not a path into it, and one below the user home ("~/<folder>") is
# left to the harness-specific words.
_PROJECT_HARNESS_FOLDER_PATTERN_FORMAT: Final = (
    r"(?<!~/)(?<![\w.-]){folder}[/\\][\w.*-]"
    r"|['\"]{folder}['\"](?:[ \t]*[,/][ \t]*|\)[ \t]*/[ \t]*)['\"]"
)

# Words that let a line name a path into that folder: the line reads, moves or removes what a pack
# kept there before its files moved to ".agents/<pack>/". The second is the word Japanese text uses.
_LEGACY_LOCATION_MARKERS: Final = ("legacy", "旧い")

# Folder of a pack's tests. Tests build the legacy layouts that the migration reads, and are not deployed.
_PACK_TESTS_DIRECTORY: Final = "tests"

# File types scanned by the boundary check.
_TEXT_SUFFIXES: Final = (".md", ".json", ".py", ".js", ".ts", ".sh", ".ps1", ".txt", ".toml", ".yaml", ".yml")

# A shell command that runs a script file itself ("$SCRIPT_DIR/x.sh", "${HERE}/x.py", ./x.sh) instead of
# handing it to an interpreter. It needs the file's executable bit, which the deployed copies do not carry.
# The path has to stand where a command starts: at the start of the line, after a pipe, a list operator,
# an opening parenthesis or "$(", after a keyword that is followed by a command, or after variable
# assignments that prefix the command. Sourcing a library with "." or "source" is not a command start.
_DIRECT_SCRIPT_CALL_PATTERN: Final = re.compile(
    r"(?:^|[;&|(]|\b(?:if|then|do|else|elif|while|until|exec|time)\s)\s*"
    r"(?:\w+=(?:\"[^\"]*\"|'[^']*'|[^\s\"'();|&]*)\s+)*"
    r"\"?(?:\$\{?\w+\}?/[\w./-]*|\./)[\w.-]+\.(?:sh|bash|py|awk|js|mjs|cjs|ts)\"?"
    r"(?=\s|$|[;&|)])"
)

# Frontmatter fields an overlay may not set, because the neutral source owns them.
_OVERLAY_PROTECTED_FIELDS: Final = ("name", "description")

# Manifest fields an overlay may not add, because the neutral manifest or the deploy tool owns them.
_OVERLAY_PROTECTED_MANIFEST_FIELDS: Final = ("name", "version", "skills", *COPIED_MANIFEST_FIELDS)

# Top-level keys of an overlay.
_OVERLAY_KEYS: Final = ("skills", "roles", OVERLAY_MANIFEST_KEY, OVERLAY_RULES_KEY)

# Folders of a generated plugin that are filled from the neutral sources. A harness extension
# may not put files there, so that a neutral file is never replaced by a harness-specific one.
# Its own rules (Markdown files directly below "rules/") are generated beside the pack's and
# are not copied, so they are not counted among its files.
_GENERATED_FOLDERS: Final = ("skills", "agents", SCRIPTS_DIRECTORY, REFERENCES_DIRECTORY, RULES_DIRECTORY)


@dataclass(frozen=True)
class Finding:
    """One problem found in the sources."""

    # SEVERITY_ERROR or SEVERITY_WARNING.
    severity: str

    # Path of the file the finding is about, relative to the repository root.
    location: str

    # What is wrong, in one sentence.
    message: str


def validate_repository(repository: Repository) -> list[Finding]:
    """Run every check and return the findings in a stable order."""
    findings: list[Finding] = []
    for pack in repository.packs:
        findings.extend(_validate_manifest(repository, pack))
        optional_packs = optional_packs_of(pack)
        for skill in pack.skills:
            findings.extend(_validate_skill(repository, skill, optional_packs))

        for role in pack.roles:
            findings.extend(_validate_role(repository, role, optional_packs))

        findings.extend(_validate_references(repository, pack, optional_packs))
        findings.extend(_validate_hooks(repository, pack))

    for skill in repository.standalone_skills:
        findings.extend(_validate_skill(repository, skill, frozenset()))

    findings.extend(_validate_overlays(repository))
    findings.extend(_validate_extensions(repository))
    findings.extend(_validate_harness_facts(repository))
    findings.extend(_validate_boundary(repository))
    findings.extend(_validate_script_calls(repository))
    return sorted(findings, key=lambda finding: (finding.location, finding.message))


def has_errors(findings: list[Finding]) -> bool:
    """Return whether any finding blocks generation."""
    return any(finding.severity == SEVERITY_ERROR for finding in findings)


def _relative(repository: Repository, path: Path) -> str:
    """Return a path relative to the repository root, with forward slashes."""
    return path.relative_to(repository.root).as_posix()


def _error(location: str, message: str) -> Finding:
    """Build an error finding."""
    return Finding(severity=SEVERITY_ERROR, location=location, message=message)


def _validate_name(location: str, kind: str, declared_name: object, folder_name: str) -> list[Finding]:
    """Check a skill or role name against the naming rule and its folder or file name."""
    if not isinstance(declared_name, str) or not declared_name:
        return [_error(location, f"the {kind} must declare 'name'")]

    findings: list[Finding] = []
    if len(declared_name) > _MAXIMUM_NAME_LENGTH or not _SKILL_NAME_PATTERN.match(declared_name):
        findings.append(_error(location, f"'{declared_name}' is not a valid {kind} name"))

    if declared_name != folder_name:
        findings.append(_error(location, f"the {kind} name '{declared_name}' must equal '{folder_name}'"))

    return findings


def _validate_manifest(repository: Repository, pack: Pack) -> list[Finding]:
    """Check a pack's Agent Plugins manifest and its framework extension."""
    location = _relative(repository, pack.directory / MANIFEST_FILE_NAME)
    if not pack.manifest:
        return [_error(location, "the pack has no manifest")]

    findings = [
        _error(location, f"'{field_name}' is not a field of the Agent Plugins manifest")
        for field_name in pack.manifest
        if field_name not in MANIFEST_FIELDS
    ]
    if not isinstance(pack.manifest.get("$schema"), str):
        findings.append(_error(location, "the manifest must declare '$schema'"))

    manifest_name = pack.manifest.get("name")
    if (
        not isinstance(manifest_name, str) or
        len(manifest_name) > _MAXIMUM_NAME_LENGTH or
        not _PACK_NAME_PATTERN.match(manifest_name) or
        "--" in manifest_name or
        ".." in manifest_name
    ):
        findings.append(_error(location, "the manifest must declare a valid 'name'"))
    elif manifest_name in _RESERVED_PACK_NAMES:
        message = f"'{manifest_name}' is reserved: harnesses read '.agents/{manifest_name}/' in a project"
        findings.append(_error(location, message))
    elif manifest_name != pack.name:
        message = f"the manifest name '{manifest_name}' must equal the folder name '{pack.name}'"
        findings.append(_error(location, message))

    findings.extend(_validate_extension(location, pack))
    return findings


def _validate_extension(location: str, pack: Pack) -> list[Finding]:
    """Check that the roles listed in the manifest match the role files."""
    extensions = pack.manifest.get("extensions", {})
    if not isinstance(extensions, dict) or not all(isinstance(value, dict) for value in extensions.values()):
        return [_error(location, "'extensions' must map namespaces to objects")]

    listed_roles = extensions.get(EXTENSION_NAMESPACE, {}).get("roles", [])
    if not isinstance(listed_roles, list):
        return [_error(location, f"'extensions.{EXTENSION_NAMESPACE}.roles' must be a list")]

    actual_roles = [role.name for role in pack.roles]
    if sorted(listed_roles) != sorted(actual_roles):
        message = f"listed roles {sorted(listed_roles)} do not match the role files {sorted(actual_roles)}"
        return [_error(location, message)]

    listed_packs = extensions.get(EXTENSION_NAMESPACE, {}).get(OPTIONAL_PACKS_KEY, [])
    if (
        not isinstance(listed_packs, list) or
        not all(isinstance(pack_name, str) and _PACK_NAME_PATTERN.match(pack_name) for pack_name in listed_packs)
    ):
        key_label = f"extensions.{EXTENSION_NAMESPACE}.{OPTIONAL_PACKS_KEY}"
        return [_error(location, f"'{key_label}' must be a list of pack names")]

    if pack.name in listed_packs:
        return [_error(location, "a pack cannot list itself as an optional pack")]

    return []


def _validate_skill(repository: Repository, skill: Skill, optional_packs: frozenset[str]) -> list[Finding]:
    """Check one skill against the Agent Skills standard and the placeholder rules."""
    location = _relative(repository, skill.directory / SKILL_FILE_NAME)
    fields = skill.skill_document.fields
    findings = [
        _error(location, f"'{field_name}' is not an Agent Skills frontmatter field; move it to a harness overlay")
        for field_name in fields
        if field_name not in STANDARD_SKILL_FIELDS
    ]
    findings.extend(_validate_name(location, "skill", fields.get("name"), skill.name))

    description = fields.get("description")
    if not isinstance(description, str) or not description.strip():
        findings.append(_error(location, "the skill must declare 'description'"))
    elif len(description) > _MAXIMUM_DESCRIPTION_LENGTH:
        findings.append(_error(location, f"the description exceeds {_MAXIMUM_DESCRIPTION_LENGTH} characters"))

    findings.extend(_validate_placeholders(repository, location, skill.skill_document.body, optional_packs))
    return findings


def _validate_references(repository: Repository, pack: Pack, optional_packs: frozenset[str]) -> list[Finding]:
    """Check the placeholders of the documents a pack ships beside its skills and roles.

    These are the documents several skills and roles read, and the rules every session reads.
    """
    findings: list[Finding] = []
    document_paths = [
        *(pack.directory / REFERENCES_DIRECTORY).rglob("*.md"),
        *(pack.directory / RULES_DIRECTORY).glob("*.md"),
    ]
    for document_path in sorted(document_paths):
        location = _relative(repository, document_path)
        document_text = document_path.read_text(encoding="utf-8")
        findings.extend(_validate_placeholders(repository, location, document_text, optional_packs))

    return findings


def _validate_role(repository: Repository, role: Role, optional_packs: frozenset[str]) -> list[Finding]:
    """Check one neutral role definition."""
    location = _relative(repository, role.path)
    fields = role.role_document.fields
    findings = [
        _error(location, f"'{field_name}' is not a field of a neutral role definition")
        for field_name in fields
        if field_name not in ROLE_FIELDS
    ]
    findings.extend(_validate_name(location, "role", fields.get("name"), role.name))
    if not isinstance(fields.get("description"), str) or not str(fields.get("description")).strip():
        findings.append(_error(location, "the role must declare 'description'"))

    if fields.get("access") not in ROLE_ACCESS_VALUES:
        findings.append(_error(location, f"'access' must be one of {list(ROLE_ACCESS_VALUES)}"))

    if "model-tier" in fields and fields["model-tier"] not in ROLE_MODEL_TIERS:
        findings.append(_error(location, f"'model-tier' must be one of {list(ROLE_MODEL_TIERS)}"))

    if "max-turns" in fields and not str(fields["max-turns"]).isdigit():
        findings.append(_error(location, "'max-turns' must be a positive integer"))

    findings.extend(_validate_placeholders(repository, location, role.role_document.body, optional_packs))
    return findings


def _validate_hooks(repository: Repository, pack: Pack) -> list[Finding]:
    """Check the neutral hook definitions of a pack."""
    location = _relative(repository, pack.directory / HOOKS_FILE_PATH)
    listed_path = pack.manifest.get("extensions", {}).get(EXTENSION_NAMESPACE, {}).get("hooks")
    if not pack.hooks:
        if listed_path is None:
            return []

        return [_error(location, "the manifest lists hooks, but the pack defines none")]

    findings: list[Finding] = []
    if listed_path != HOOKS_FILE_PATH:
        manifest_location = _relative(repository, pack.directory / MANIFEST_FILE_NAME)
        message = f"'extensions.{EXTENSION_NAMESPACE}.hooks' must be '{HOOKS_FILE_PATH}'"
        findings.append(_error(manifest_location, message))

    hook_names = [hook.name for hook in pack.hooks]
    for hook in pack.hooks:
        hook_label = (hook.name or "(unnamed)")
        if not _SKILL_NAME_PATTERN.match(hook.name) or hook_names.count(hook.name) > 1:
            findings.append(_error(location, f"hook '{hook_label}': 'name' must be a unique lowercase name"))

        if hook.event not in HOOK_EVENTS:
            findings.append(_error(location, f"hook '{hook_label}': 'event' must be one of {list(HOOK_EVENTS)}"))

        if hook.tool not in HOOK_TOOLS:
            findings.append(_error(location, f"hook '{hook_label}': 'tool' must be one of {list(HOOK_TOOLS)}"))

        if hook.tool and hook.event in HOOK_EVENTS and hook.event not in HOOK_TOOL_EVENTS:
            message = f"hook '{hook_label}': 'tool' is only for the events {list(HOOK_TOOL_EVENTS)}"
            findings.append(_error(location, message))

        if hook.tool == HOOK_TOOL_MCP and not _MCP_SERVER_PATTERN.match(hook.server):
            message = f"hook '{hook_label}': 'server' must be the start of an MCP server name"
            findings.append(_error(location, message))

        if hook.tool != HOOK_TOOL_MCP and hook.server:
            message = f"hook '{hook_label}': 'server' is only for the tool '{HOOK_TOOL_MCP}'"
            findings.append(_error(location, message))

        if any(harness not in pack_harnesses() for harness in hook.harnesses):
            findings.append(_error(location, f"hook '{hook.name}' names an unsupported harness"))

        if hook.runtime not in HOOK_RUNTIMES:
            findings.append(_error(location, f"hook '{hook_label}': 'runtime' must be one of {list(HOOK_RUNTIMES)}"))

        script_path = pack.directory / hook.script
        if (
            not hook.script.startswith(f"{SCRIPTS_DIRECTORY}/") or
            ".." in Path(hook.script).parts or
            not script_path.is_file()
        ):
            message = f"hook '{hook_label}': 'script' must be an existing file under '{SCRIPTS_DIRECTORY}/'"
            findings.append(_error(location, message))

    return findings


def _validate_placeholders(
    repository: Repository,
    location: str,
    text: str,
    optional_packs: frozenset[str],
) -> list[Finding]:
    """Check that every placeholder is known and refers to something that exists.

    A reference into an optional pack that is not in the repository cannot be checked and is let
    through. Once that pack is in the repository, its references are checked like any other.
    """
    known_packs = {pack.name for pack in repository.packs}
    pack_skills = {(pack.name, skill.name) for pack in repository.packs for skill in pack.skills}
    pack_roles = {(pack.name, role.name) for pack in repository.packs for role in pack.roles}
    standalone_skills = {skill.name for skill in repository.standalone_skills}
    pack_scripts = {
        (pack.name, script_path.relative_to(pack.directory).as_posix())
        for pack in repository.packs
        for script_path in (pack.directory / SCRIPTS_DIRECTORY).rglob("*")
        if script_path.is_file()
    }
    # A folder of reference files can be named as well: a skill may copy a whole tree of templates.
    pack_references = {
        (pack.name, document_path.relative_to(pack.directory / REFERENCES_DIRECTORY).as_posix())
        for pack in repository.packs
        for document_path in (pack.directory / REFERENCES_DIRECTORY).rglob("*")
    }

    findings: list[Finding] = []
    for placeholder in find_placeholders(text):
        pack_name, member_name = split_reference(placeholder.argument)
        if placeholder.kind not in KNOWN_KINDS:
            findings.append(_error(location, f"unknown placeholder kind '{placeholder.kind}'"))
        elif placeholder.kind in (KIND_ARGUMENTS, KIND_HARNESS, KIND_ASK):
            if placeholder.argument:
                findings.append(_error(location, f"the '{placeholder.kind}' placeholder takes no argument"))
        elif pack_name in optional_packs and pack_name not in known_packs:
            continue
        elif placeholder.kind == KIND_RUN and (pack_name, member_name) not in pack_scripts:
            findings.append(_error(location, f"the script '{placeholder.argument}' does not exist"))
        elif placeholder.kind == KIND_REFERENCE and (pack_name, member_name) not in pack_references:
            message = f"the reference document '{placeholder.argument}' does not exist"
            findings.append(_error(location, message))
        elif placeholder.kind == KIND_ROLE and (pack_name, member_name) not in pack_roles:
            findings.append(_error(location, f"the role '{placeholder.argument}' does not exist"))
        elif (
            placeholder.kind == KIND_SKILL and
            (pack_name, member_name) not in pack_skills and
            not (pack_name == "" and member_name in standalone_skills)
        ):
            findings.append(_error(location, f"the skill '{placeholder.argument}' does not exist"))

    return findings


def _validate_overlays(repository: Repository) -> list[Finding]:
    """Check that overlays point at existing skills and roles and leave neutral fields alone."""
    skills_by_owner = {pack.name: {skill.name for skill in pack.skills} for pack in repository.packs}
    skills_by_owner[STANDALONE_OVERLAY_NAME] = {skill.name for skill in repository.standalone_skills}
    roles_by_owner = {pack.name: {role.name for role in pack.roles} for pack in repository.packs}

    findings: list[Finding] = []
    for harness_name, harness_overlays in repository.overlays.items():
        for owner_name, overlay in harness_overlays.items():
            location = f"harnesses/{harness_name}/overlays/{owner_name}.json"
            if owner_name not in skills_by_owner:
                findings.append(_error(location, f"no pack is named '{owner_name}'"))
                continue

            unknown_keys = sorted(set(overlay) - set(_OVERLAY_KEYS))
            if unknown_keys:
                findings.append(_error(location, f"unknown keys {unknown_keys}"))

            findings.extend(_validate_overlay_section(location, "skills", overlay, skills_by_owner[owner_name]))
            known_roles = roles_by_owner.get(owner_name, set())
            findings.extend(_validate_overlay_section(location, "roles", overlay, known_roles))
            findings.extend(_validate_overlay_manifest(location, owner_name, overlay))
            findings.extend(_validate_overlay_rules(repository, location, harness_name, owner_name, overlay))

    return findings


def _validate_overlay_rules(
    repository: Repository,
    location: str,
    harness_name: str,
    owner_name: str,
    overlay: dict[str, Any],
) -> list[Finding]:
    """Check the rules one overlay limits to the files they are about.

    Each entry must name a rule the pack or the harness's extension holds,
    and give at least one glob pattern. Only a harness that loads rules by
    the files a session reads can honor the limit.
    """
    if OVERLAY_RULES_KEY not in overlay:
        return []

    if owner_name == STANDALONE_OVERLAY_NAME:
        return [_error(location, f"'{OVERLAY_RULES_KEY}' has no meaning for standalone skills")]

    if not has_path_scoped_rules(harness_name):
        return [_error(location, f"'{OVERLAY_RULES_KEY}' has no meaning for {harness_name}, which loads every rule")]

    rules_section = overlay[OVERLAY_RULES_KEY]
    if not isinstance(rules_section, dict):
        return [_error(location, f"'{OVERLAY_RULES_KEY}' must be an object")]

    pack = next(pack for pack in repository.packs if pack.name == owner_name)
    known_rules = {
        *(rule_path.stem for rule_path in (pack.directory / RULES_DIRECTORY).glob("*.md")),
        *(rule_path.stem for rule_path in extension_rule_paths(repository, harness_name, owner_name)),
    }
    findings: list[Finding] = []
    for rule_name, rule_overlay in rules_section.items():
        rule_label = f"{OVERLAY_RULES_KEY}.{rule_name}"
        if rule_name not in known_rules:
            findings.append(_error(location, f"'{rule_label}' is not a rule of the pack"))
            continue

        if not isinstance(rule_overlay, dict) or set(rule_overlay) != {OVERLAY_RULE_PATHS_KEY}:
            findings.append(_error(location, f"'{rule_label}' must be an object with only '{OVERLAY_RULE_PATHS_KEY}'"))
            continue

        rule_paths = rule_overlay[OVERLAY_RULE_PATHS_KEY]
        is_path_list = (
            isinstance(rule_paths, list) and
            bool(rule_paths) and
            all(isinstance(rule_path, str) and rule_path for rule_path in rule_paths)
        )
        if not is_path_list:
            message = f"'{rule_label}.{OVERLAY_RULE_PATHS_KEY}' must be a non-empty list of glob patterns"
            findings.append(_error(location, message))

    return findings


def _validate_overlay_manifest(location: str, owner_name: str, overlay: dict[str, Any]) -> list[Finding]:
    """Check the manifest fields one overlay adds."""
    if OVERLAY_MANIFEST_KEY not in overlay:
        return []

    if owner_name == STANDALONE_OVERLAY_NAME:
        return [_error(location, f"'{OVERLAY_MANIFEST_KEY}' has no meaning for standalone skills")]

    manifest_fields = overlay[OVERLAY_MANIFEST_KEY]
    if not isinstance(manifest_fields, dict):
        return [_error(location, f"'{OVERLAY_MANIFEST_KEY}' must be an object")]

    return [
        _error(location, f"an overlay may not set the manifest field '{field_name}'")
        for field_name in sorted(manifest_fields)
        if field_name in _OVERLAY_PROTECTED_MANIFEST_FIELDS
    ]


def _validate_extensions(repository: Repository) -> list[Finding]:
    """Check that harness extensions belong to a pack and stay out of what the neutral sources fill."""
    packs_by_name = {pack.name: pack for pack in repository.packs}
    findings: list[Finding] = []
    for harness_name, harness_extensions in repository.extensions.items():
        for pack_name in harness_extensions:
            location = f"harnesses/{harness_name}/{HARNESS_EXTENSIONS_DIRECTORY}/{pack_name}"
            pack = packs_by_name.get(pack_name)
            if pack is None:
                findings.append(_error(location, f"no pack is named '{pack_name}'"))
                continue

            extension_directory = repository.extensions[harness_name][pack_name]
            for relative_path in extension_files(repository, harness_name, pack_name):
                top_folder = relative_path.split("/")[0]
                is_shared_hooks_file = (relative_path == HOOKS_FILE_PATH and bool(pack.hooks))
                if is_shared_hooks_file and bundles_hook_file(harness_name):
                    findings.extend(_validate_added_hooks_file(location, extension_directory / relative_path))
                    continue

                if top_folder in _GENERATED_FOLDERS or top_folder.startswith(".") or is_shared_hooks_file:
                    message = f"'{relative_path}' is a place the deploy tool fills from the neutral sources"
                    findings.append(_error(location, message))

            findings.extend(_validate_extension_imports(repository, harness_name, pack_name, location))
            findings.extend(_validate_extension_rules(repository, harness_name, pack))

    return findings


def _validate_extension_rules(repository: Repository, harness_name: str, pack: Pack) -> list[Finding]:
    """Check the rules a harness extension adds to a pack.

    They are written for one harness, so they may name its tools and settings. They
    are still generated like the pack's own rules: a placeholder must refer to
    something that exists, a path inside somebody's home does not belong in them,
    and a rule of the pack is never replaced by one of the extension.
    """
    findings: list[Finding] = []
    for rule_path in extension_rule_paths(repository, harness_name, pack.name):
        location = _relative(repository, rule_path)
        if (pack.directory / RULES_DIRECTORY / rule_path.name).is_file():
            message = f"the pack has a rule of the same name; give the {harness_name} extension's rule another name"
            findings.append(_error(location, message))

        rule_text = rule_path.read_text(encoding="utf-8")
        findings.extend(_validate_placeholders(repository, location, rule_text, optional_packs_of(pack)))
        if _USER_PATH_PATTERN.search(rule_text):
            findings.append(_error(location, "a path inside a user's home directory in a rule"))

    return findings


def _validate_extension_imports(
    repository: Repository,
    harness_name: str,
    pack_name: str,
    location: str,
) -> list[Finding]:
    """Check what a harness extension takes from elsewhere, and that the copies stay out of generated places."""
    imports_location = f"{location}/{IMPORTS_FILE}"
    try:
        plugin_imports = extension_imports(repository, harness_name, pack_name)
    except RepositoryError as error:
        return [_error(imports_location, str(error))]

    findings = [
        _error(imports_location, problem)
        for problem in import_problems(repository.root, None, plugin_imports, HARNESS_EXTENSION_ORIGINS)
    ]
    findings.extend(
        _error(
            imports_location,
            f"'{plugin_import.destination}' is a place the deploy tool fills from the neutral sources",
        )
        for plugin_import in plugin_imports
        if _is_generated_place(plugin_import)
    )
    return findings


def _is_generated_place(plugin_import: PluginImport) -> bool:
    """Return whether an import would be copied to where the neutral sources are generated."""
    top_folder = plugin_import.destination.split("/")[0]
    return top_folder in _GENERATED_FOLDERS or top_folder.startswith(".")


def _validate_added_hooks_file(location: str, hooks_path: Path) -> list[Finding]:
    """Check an extension's hook file for a pack whose hooks come from the neutral sources.

    The two are merged: the extension may add other top-level keys, never the
    hook definitions themselves.
    """
    try:
        added_document = read_json(hooks_path)
    except RepositoryError as error:
        return [_error(location, str(error))]

    if "hooks" in added_document:
        message = f"'{HOOKS_FILE_PATH}' may not define 'hooks': the pack defines them in the neutral form"
        return [_error(location, message)]

    return []


def _validate_harness_facts(repository: Repository) -> list[Finding]:
    """Check the shape of every ``harnesses/<harness>/harness.json``."""
    findings: list[Finding] = []
    for harness_name, facts in repository.harness_facts.items():
        location = f"harnesses/{harness_name}/{HARNESS_FACTS_FILE_NAME}"
        unknown_keys = sorted(set(facts) - {FACTS_SESSION, FACTS_MEMORY, "projectMcp"})
        if "projectMcp" in facts:
            path = facts["projectMcp"]
            if not isinstance(path, str) or not re.fullmatch(r"(?:\.[\w-]+/)?\.?[\w-]+\.(?:json|toml)", path):
                findings.append(_error(location, "projectMcp must be a relative JSON or TOML file"))
        if unknown_keys:
            findings.append(_error(location, f"unknown keys {unknown_keys}"))

        findings.extend(_validate_memory_facts(location, facts.get(FACTS_MEMORY, {})))

        session_facts = facts.get(FACTS_SESSION, {})
        if not isinstance(session_facts, dict):
            findings.append(_error(location, f"'{FACTS_SESSION}' must be an object"))
            continue

        unknown_session_keys = sorted(set(session_facts) - set(_SESSION_FACT_KEYS))
        if unknown_session_keys:
            findings.append(_error(location, f"unknown keys {unknown_session_keys} in '{FACTS_SESSION}'"))

        process_names = session_facts.get(FACTS_PROCESS_NAMES, [])
        if (
            not isinstance(process_names, list) or
            not all(_is_plain_word(process_name) for process_name in process_names)
        ):
            findings.append(
                _error(location, f"'{FACTS_PROCESS_NAMES}' must be a list of names without commas or spaces")
            )

        for variable_key in (FACTS_SHELL_PID_VARIABLE, FACTS_SHELL_SESSION_ID_VARIABLE):
            variable_name = session_facts.get(variable_key, "")
            if variable_name != "" and not _is_plain_word(variable_name):
                findings.append(_error(location, f"'{variable_key}' must be a name without commas or spaces"))

        records_directory = session_facts.get(FACTS_RECORDS_DIRECTORY, "")
        if records_directory != "" and not _is_relative_directory(records_directory):
            message = f"'{FACTS_RECORDS_DIRECTORY}' must be a directory relative to the harness's own directory"
            findings.append(_error(location, message))

    return findings


def _validate_memory_facts(location: str, memory_facts: object) -> list[Finding]:
    """Check the facts about where a harness keeps what its agent remembers."""
    if not isinstance(memory_facts, dict):
        return [_error(location, f"'{FACTS_MEMORY}' must be an object")]

    findings: list[Finding] = []
    unknown_memory_keys = sorted(set(memory_facts) - {FACTS_MEMORY_DIRECTORIES})
    if unknown_memory_keys:
        findings.append(_error(location, f"unknown keys {unknown_memory_keys} in '{FACTS_MEMORY}'"))

    memory_directories = memory_facts.get(FACTS_MEMORY_DIRECTORIES, [])
    if (
        not isinstance(memory_directories, list) or
        not all(_is_relative_directory(memory_directory, True) for memory_directory in memory_directories)
    ):
        message = (
            f"'{FACTS_MEMORY_DIRECTORIES}' must be a list of directories relative to the harness's own directory, "
            f"in which a whole path part may be '{MEMORY_DIRECTORY_WILDCARD}'"
        )
        findings.append(_error(location, message))

    return findings


def _is_relative_directory(value: object, is_wildcard_allowed: bool = False) -> bool:
    """Return whether a value names a directory below another one, without leaving it.

    Where a wildcard is allowed, it must be a whole path part.
    """
    if not isinstance(value, str) or value == "" or "\\" in value or ":" in value:
        return False

    path_parts = value.split("/")
    if any(path_part in ("", ".", "..") for path_part in path_parts):
        return False

    return all(
        MEMORY_DIRECTORY_WILDCARD not in path_part or (is_wildcard_allowed and path_part == MEMORY_DIRECTORY_WILDCARD)
        for path_part in path_parts
    )


def _is_plain_word(value: object) -> bool:
    """Return whether a value is a non-empty string that can sit in a comma-separated list."""
    return isinstance(value, str) and value != "" and not any(character in value for character in ", \t\n")


def _validate_overlay_section(
    location: str,
    section_name: str,
    overlay: dict[str, Any],
    known_names: set[str],
) -> list[Finding]:
    """Check the "skills" or "roles" section of one overlay."""
    section = overlay.get(section_name, {})
    if not isinstance(section, dict):
        return [_error(location, f"'{section_name}' must be an object")]

    findings: list[Finding] = []
    for member_name, member_overlay in section.items():
        if member_name not in known_names:
            findings.append(_error(location, f"'{section_name}.{member_name}' does not exist in the neutral sources"))
            continue

        frontmatter = (member_overlay.get("frontmatter", {}) if isinstance(member_overlay, dict) else None)
        if not isinstance(frontmatter, dict):
            findings.append(_error(location, f"'{section_name}.{member_name}.frontmatter' must be an object"))
            continue

        member_label = f"{section_name}.{member_name}"
        for field_name, field_value in frontmatter.items():
            if field_name in _OVERLAY_PROTECTED_FIELDS:
                findings.append(_error(location, f"an overlay may not set '{field_name}' ({member_label})"))
            elif not isinstance(field_value, str):
                findings.append(_error(location, f"'{member_label}.frontmatter.{field_name}' must be a string"))

    return findings


def _validate_boundary(repository: Repository) -> list[Finding]:
    """Scan the common sources for harness-specific words and machine-specific paths."""
    findings: list[Finding] = []
    scanned_roots = [pack.directory for pack in repository.packs]
    scanned_roots.append(repository.root / STANDALONE_SKILLS_DIRECTORY)

    # A pack bound to one harness may name that harness's tools; what it may not hold is a machine's paths.
    harness_bound_roots = {pack.directory for pack in repository.packs if pack.harness is not None}
    harness_specific_words = _harness_specific_words()
    project_folder_patterns = _project_harness_folder_patterns()
    for scanned_root in scanned_roots:
        if not scanned_root.is_dir():
            continue

        forbidden_tokens = (() if scanned_root in harness_bound_roots else harness_specific_words)

        for file_path in sorted(scanned_root.rglob("*")):
            if not file_path.is_file() or file_path.suffix not in _TEXT_SUFFIXES or "__pycache__" in file_path.parts:
                continue

            location = _relative(repository, file_path)
            text = file_path.read_text(encoding="utf-8", errors="replace")
            for token in forbidden_tokens:
                if token in text:
                    findings.append(_error(location, f"harness-specific word '{token}' in a common source"))

            if _USER_PATH_PATTERN.search(text):
                findings.append(_error(location, "a path inside a user's home directory in a common source"))

            is_checked_for_harness_folder = (
                scanned_root not in harness_bound_roots and
                file_path.relative_to(scanned_root).parts[0] != _PACK_TESTS_DIRECTORY
            )
            if not is_checked_for_harness_folder:
                continue

            for project_folder, folder_pattern in project_folder_patterns:
                line_number = _project_harness_folder_line(text, folder_pattern)
                if line_number is not None:
                    message = (
                        f"line {line_number}: a path into a project's '{project_folder}' folder in a common source; "
                        "a pack keeps its project files under '.agents/<pack>/' (a line that only reads or removes "
                        "the legacy location says 'legacy' on it)"
                    )
                    findings.append(_error(location, message))

    return findings


def _harness_specific_words() -> tuple[str, ...]:
    """Return the words that tie a text to one harness, each once, in order of harness name."""
    return tuple(
        dict.fromkeys(
            specific_word
            for harness in pack_harnesses()
            for specific_word in adapter_of(harness).specific_words
        )
    )


def _project_harness_folder_patterns() -> tuple[tuple[str, re.Pattern[str]], ...]:
    """Return each project settings folder the scan watches, with the pattern of a path into it."""
    project_folders = dict.fromkeys(
        project_folder
        for harness in pack_harnesses()
        if (project_folder := adapter_of(harness).project_settings_folder) is not None
    )
    return tuple(
        (
            project_folder,
            re.compile(_PROJECT_HARNESS_FOLDER_PATTERN_FORMAT.format(folder=re.escape(project_folder))),
        )
        for project_folder in project_folders
    )


def _validate_script_calls(repository: Repository) -> list[Finding]:
    """Refuse shell scripts that run another script file directly instead of through an interpreter.

    Deployed files are written without an executable bit, and a harness that copies a plugin may drop the
    mode as well, so on POSIX a direct call ends in "Permission denied". Comment lines are skipped: they
    describe usage rather than run anything.
    """
    findings: list[Finding] = []
    scanned_roots = [pack.directory for pack in repository.packs]
    scanned_roots.append(repository.root / STANDALONE_SKILLS_DIRECTORY)
    for scanned_root in scanned_roots:
        if not scanned_root.is_dir():
            continue

        for file_path in sorted(scanned_root.rglob("*.sh")):
            if not file_path.is_file() or "node_modules" in file_path.parts:
                continue

            location = _relative(repository, file_path)
            lines = file_path.read_text(encoding="utf-8", errors="replace").splitlines()
            for line_number, line in enumerate(lines, start=1):
                if line.lstrip().startswith("#"):
                    continue

                if _DIRECT_SCRIPT_CALL_PATTERN.search(line):
                    message = f"line {line_number} runs a script directly; name its interpreter (bash, python, ...)"
                    findings.append(_error(location, message))

    return findings


def _project_harness_folder_line(text: str, folder_pattern: re.Pattern[str]) -> int | None:
    """Return the first line number that names a path into a project's harness folder without a legacy marker."""
    for line_number, line in enumerate(text.splitlines(), start=1):
        if folder_pattern.search(line) is None:
            continue

        folded_line = line.casefold()
        if not any(marker in folded_line for marker in _LEGACY_LOCATION_MARKERS):
            return line_number

    return None
