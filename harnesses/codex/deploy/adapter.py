"""Deploy to Codex.

The packs become the plugins of a marketplace that Codex registers, and each
plugin is installed into Codex by its version. Roles become custom agents
outside the plugins. Codex ties the trust of a plugin's hooks to a hash of the
whole plugin, so the hooks are registered at user level instead of bundled.

Codex reads its user-level instruction file whole and never cuts it. When the
instructions of a session, that file and the project's AGENTS.md together,
are larger than ``project_doc_max_bytes`` of its configuration, it warns at
the start of every session. Only the project's file is cut, at that size of
its own. This was checked against the sources of Codex CLI v0.174.0. So the
plan notes how close the instruction file comes to that size: the size of the
whole file as the plan would leave it, the user's own text outside the managed
blocks included, with the white space at both ends trimmed as Codex trims it.

The deploy core loads this module by its path; the deploy modules are on the
import path then, as they are for every deploy module.
"""

from __future__ import annotations

import json
import tomllib
from dataclasses import dataclass
from typing import Any, Final

from desired_states import (
    DesiredState,
    JsonListItem,
    Registration,
    launcher_command,
    marketplace_directory,
    plugin_selector,
)
from duplicates import plugin_duplicates
from generators import (
    HOOK_EVENTS,
    MARKETPLACE_NAME,
    GenerationResult,
    encode_json,
    encode_text,
    generate_reference_files,
    generate_rule_files,
    generate_skill_files,
    harness_files,
    harness_manifest,
    hashed_version,
    hook_group_of,
    hooks_of,
    left_out_hooks_note,
    support_files,
)
from harness_adapters import HarnessContribution, HarnessRegistrar
from locations import Locations
from packs import (
    EXTENSION_NAMESPACE,
    SKILL_FILE_NAME,
    HookDefinition,
    Pack,
    Repository,
    Role,
    overlay_manifest,
    packs_of,
)
from placeholders import Dialect, expand_document
from plan_notes import planned_text_document
from planners import Plan
from registrars import HarnessCommand, is_same_path
from text_blocks import TextDocumentError

# Root key of the Codex home directory.
_ROOT_KEY: Final = "codex"

# Environment variable with which Codex itself moves its home directory.
_ROOT_VARIABLE: Final = "CODEX_HOME"

# Home directory below the user home when nothing moves it.
_DEFAULT_ROOT_DIRECTORY: Final = ".codex"

# Registration of the generated marketplace with Codex.
_REGISTRATION_MARKETPLACE: Final = "codex-marketplace"

# Installation of one generated plugin into Codex.
_REGISTRATION_PLUGIN: Final = "codex-plugin"

# Codex configuration, relative to its home directory.
_CONFIG_FILE: Final = "config.toml"

# Plugin copies Codex keeps, relative to its home directory.
_PLUGIN_CACHE_DIRECTORY: Final = "plugins/cache"

# Directory of standalone skills below the Codex home directory.
_SKILLS_DIRECTORY: Final = "skills"

# Second place below the user home where Codex looks for skills.
_SHARED_SKILLS_DIRECTORY: Final = ".agents/skills"

# Key of the Codex configuration that sets the size at which Codex warns about the instructions.
_PROJECT_DOC_MAX_BYTES_KEY: Final = "project_doc_max_bytes"

# Size at which Codex warns when its configuration does not set one.
_DEFAULT_PROJECT_DOC_MAX_BYTES: Final = 32768

# The file is pointed out as close to the size once less than the size divided by this is left, a quarter.
# The project's AGENTS.md counts towards the same size, and such files commonly run from under one kilobyte
# to about eight, so with less than a quarter of the default left an ordinary project can raise the warning.
_CLOSE_SHARE_DIVISOR: Final = 4

# Words that tie a text to Codex: its question tool, its home directory and the prefix of the MCP tool names.
_SPECIFIC_WORDS: Final = ("request_user_input", "~/.codex", "CODEX_HOME", "mcp__")

# Codex: a plugin's skill is listed and started as "<plugin>:<skill>". Custom agents live in one
# flat directory outside the plugin, so a role carries the pack name as a prefix.
_DIALECT: Final = Dialect(
    harness="codex",
    arguments_text="スキル起動時に渡された引数",
    pack_skill_format="${pack}:{skill}",
    standalone_skill_format="${skill}",
    role_format="{pack}-{role}",
    ask_text="ユーザーへの質問",
    ask_note=(
        "## ユーザーへの質問について\n\n"
        "この文書の「ユーザーへの質問」は、選択肢と推奨案（先頭に置いて「(推奨)」を付ける）を応答の本文に示し、"
        "ユーザーの回答を待つことを指す。質問用のツール `request_user_input` は計画モードでしか動かないので、"
        "通常のモードでは呼ばない。回答が得られるまで、質問の先の手順には進まない。\n"
    ),
)

# Instruction file every Codex session reads, relative to its home directory.
_INSTRUCTION_FILE: Final = "AGENTS.md"

# Neutral hook events Codex runs no hook on: it runs none when a turn dies on an API error.
_MISSING_HOOK_EVENTS: Final = frozenset(("turn-failure",))

# Tool matcher of Codex for each neutral kind of tool. Codex has a question tool only in its planning
# mode, and no hook was seen to run for it. The subagent kind is the tool that brings a subagent's
# report back: Codex returns reports from waiting for subagents, under a name that may carry the
# tool's namespace in front ("multi_agent_v1wait_agent"), so its matcher only anchors the end.
_HOOK_TOOL_MATCHERS: Final = {"shell": "Bash", "edit": "apply_patch", "subagent": "wait_agent$"}

# Tool matcher for the tools of the MCP servers whose names start with a given text.
_MCP_TOOL_MATCHER_FORMAT: Final = "mcp__{server}.*"

# Manifest of a generated plugin, relative to the plugin's folder.
_PLUGIN_MANIFEST_PATH: Final = ".codex-plugin/plugin.json"

# Codex user-level hook definitions, relative to its home directory.
_HOOKS_FILE: Final = "hooks.json"

# Seconds Codex waits for a hook. The value is part of what Codex asks the user to trust, so it is fixed.
_HOOK_TIMEOUT_SECONDS: Final = 30

# Seconds Codex waits for a hook at the end of a session. Codex clamps that event to this and warns
# about larger values.
_SESSION_END_TIMEOUT_SECONDS: Final = 3


class CodexAdapter:
    """The part of a deploy that only Codex needs."""

    # Packs are built for Codex.
    has_packs: bool = True

    # Codex's home directory.
    root_key: str = _ROOT_KEY

    # Variable that moves the home directory.
    root_variable: str = _ROOT_VARIABLE

    # Home directory below the user home.
    default_root_directory: str = _DEFAULT_ROOT_DIRECTORY

    # Instruction file every session reads.
    instruction_file: str = _INSTRUCTION_FILE

    # Codex reads its instruction file as it is, without importing other files.
    can_import_files: bool = False

    # Whether to reference conditional rules from the instruction file.
    should_index_rules: bool = True

    # How Codex writes what a neutral text refers to.
    dialect: Dialect = _DIALECT

    # Neutral hook events Codex runs hooks on.
    hook_events: frozenset[str] = frozenset(HOOK_EVENTS) - _MISSING_HOOK_EVENTS

    # Tool matcher for each neutral kind of tool.
    hook_tool_matchers: dict[str, str] = _HOOK_TOOL_MATCHERS

    # Codex loads every rule of a plugin with the plugin.
    has_path_scoped_rules: bool = False

    # Codex's hooks are registered at user level, so a generated plugin carries no hook file.
    bundles_hook_file: bool = False

    # Words that tie a text to Codex.
    specific_words: tuple[str, ...] = _SPECIFIC_WORDS

    # The deploy does not watch for paths into a project's Codex folder.
    project_settings_folder: str | None = None

    def build(self, repository: Repository, dialect: Dialect) -> GenerationResult:
        """Generate a Codex marketplace, the custom agents and the standalone skills."""
        harness_packs = packs_of(repository, dialect.harness)
        artifacts: dict[str, bytes] = {}
        notes: list[str] = []
        for pack in harness_packs:
            pack_artifacts: dict[str, bytes] = {}
            for skill in pack.skills:
                # Codex namespaces a plugin's skills as "<plugin>:<skill>" by itself, so the name stays as it is.
                frontmatter = dict(skill.skill_document.fields)
                pack_artifacts.update(generate_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))

            for role in pack.roles:
                artifacts[f"agents/{pack.name}-{role.name}.toml"] = _role_document(pack, role, dialect)
                dropped_fields = [
                    field_name
                    for field_name in ("model-tier", "max-turns")
                    if field_name in role.role_document.fields
                ]
                role_label = f"{pack.name}/{role.name}"
                if dropped_fields:
                    notes.append(f"codex: role {role_label}: {dropped_fields} have no counterpart and were dropped")

                if role.role_document.fields.get("access") == "read-only":
                    # Measured: a custom agent's read-only sandbox does not hold when the parent session
                    # runs without a sandbox. The instructions in the role are then the only restraint.
                    notes.append(
                        f"codex: role {role_label}: read-only access is advisory when the parent session is unsandboxed"
                    )

            # Codex ties the trust of a plugin's hooks to a hash of the whole plugin, so any change to
            # a skill would silently disable them. Hooks therefore have to be registered at user level.
            pack_artifacts.update(generate_reference_files(pack, dialect))
            pack_artifacts.update(generate_rule_files(repository, pack, dialect))
            pack_artifacts.update(support_files(pack, bundled_hooks_dialect=None))
            pack_artifacts.update(harness_files(repository, dialect.harness, pack.name))
            added_manifest_fields = overlay_manifest(repository, dialect.harness, pack.name)
            version = hashed_version(pack, pack_artifacts, added_manifest_fields)
            manifest = harness_manifest(pack, version, added_manifest_fields)
            if pack.skills:
                manifest["skills"] = "./skills/"

            registered_hooks = hooks_of(dialect.harness, pack)
            if registered_hooks:
                hook_names = [hook.name for hook in registered_hooks]
                notes.append(
                    f"codex: pack {pack.name}: hooks {hook_names} are registered at user level, not bundled; "
                    "Codex asks to trust each of them once"
                )

            left_out_note = left_out_hooks_note(dialect.harness, pack)
            if left_out_note is not None:
                notes.append(left_out_note)

            pack_artifacts[_PLUGIN_MANIFEST_PATH] = encode_json(manifest)
            for relative_path, content in pack_artifacts.items():
                artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

            if pack.manifest.get("extensions", {}).get(EXTENSION_NAMESPACE, {}).get("roles"):
                notes.append(f"codex: pack {pack.name}: roles are installed as custom agents outside the plugin")

        artifacts["marketplace/.agents/plugins/marketplace.json"] = encode_json(
            {
                "name": MARKETPLACE_NAME,
                "interface": {"displayName": MARKETPLACE_NAME},
                "plugins": [
                    {
                        "name": pack.name,
                        "source": {"source": "local", "path": f"./plugins/{pack.name}"},
                        "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
                        "category": "Developer Tools",
                    }
                    for pack in harness_packs
                ],
            }
        )
        for skill in repository.standalone_skills:
            frontmatter = dict(skill.skill_document.fields)
            artifacts.update(generate_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))

        return GenerationResult(artifacts=artifacts, notes=tuple(notes))

    def mcp_tool_matcher(self, server: str) -> str:
        """Return the matcher for the tools of the MCP servers whose names start with a text."""
        return _MCP_TOOL_MATCHER_FORMAT.format(server=server)

    def contribute(
        self,
        repository: Repository,
        generation_result: GenerationResult,
        locations: Locations,
        python_command: str,
    ) -> HarnessContribution:
        """Return the registration of the marketplace, the installation of each plugin and the user-level hooks."""
        harness = _DIALECT.harness
        registrations = [
            Registration(
                _REGISTRATION_MARKETPLACE,
                MARKETPLACE_NAME,
                str(marketplace_directory(locations, harness)),
            ),
        ]
        json_list_items: list[JsonListItem] = []
        for pack in packs_of(repository, harness):
            manifest_path = f"marketplace/plugins/{pack.name}/{_PLUGIN_MANIFEST_PATH}"
            version = json.loads(generation_result.artifacts[manifest_path])["version"]
            registrations.append(Registration(_REGISTRATION_PLUGIN, plugin_selector(pack.name), version))
            json_list_items.extend(
                _hook_item(pack, hook, locations, python_command)
                for hook in hooks_of(harness, pack)
            )

        return HarnessContribution(
            files={},
            json_list_items=tuple(json_list_items),
            registrations=tuple(registrations),
        )

    def registrars(self, locations: Locations, harness_command: HarnessCommand) -> dict[str, HarnessRegistrar]:
        """Return the registrars of the marketplace and of the plugins."""
        return {
            _REGISTRATION_MARKETPLACE: _MarketplaceRegistrar(locations, harness_command),
            _REGISTRATION_PLUGIN: _PluginRegistrar(locations, harness_command),
        }

    def find_duplicates(self, desired_state: DesiredState, locations: Locations) -> list[str]:
        """Return the plugins Codex would have enabled from two marketplaces, then the skills it would find twice."""
        desired_selectors = {
            registration.name
            for registration in desired_state.registrations
            if registration.kind == _REGISTRATION_PLUGIN
        }
        return [
            *plugin_duplicates("Codex", desired_selectors, _enabled_plugins(locations)),
            *_skill_duplicates(desired_state, locations),
        ]

    def plan_notes(self, plan: Plan, desired_state: DesiredState, locations: Locations) -> tuple[str, ...]:
        """Return a note for every instruction file the deploy writes to that is at or close to the warning size.

        A file whose markers do not pair up is left out: the plan reports it as
        a conflict and is not applied.
        """
        instruction_files = sorted(
            {text_block.file_path for text_block in desired_state.text_blocks if text_block.root_key == _ROOT_KEY}
        )
        notes: list[str] = []
        if (_ROOT_KEY, "marketplace/plugins/workflow/scripts/documents.py") in desired_state.files:
            configuration = _config(locations)
            profile = configuration.get("default_permissions")
            permissions = configuration.get("permissions", {})
            selected = (permissions.get(profile, {}) if isinstance(permissions, dict) and isinstance(profile, str) else {})
            filesystem = (selected.get("filesystem", {}) if isinstance(selected, dict) else {})
            roots = (filesystem.get(":workspace_roots", {}) if isinstance(filesystem, dict) else {})
            if not isinstance(roots, dict) or roots.get(".agents/workflow") != "write":
                notes.append(
                    "codex: no explicit .agents/workflow write grant in the default profile. "
                    "Check workspace permissions before migration (docs/setup.md)."
                )

        if not instruction_files:
            return tuple(notes)

        warning_limit = _warning_limit(locations)
        limit_label = f"{warning_limit.byte_count} bytes of {_PROJECT_DOC_MAX_BYTES_KEY} ({warning_limit.source})"
        for instruction_file in instruction_files:
            instruction_path = locations.path_of(_ROOT_KEY, instruction_file)
            try:
                planned_document = planned_text_document(plan, locations, _ROOT_KEY, instruction_file)
            except TextDocumentError:
                continue

            instruction_size = len("".join(planned_document.lines).strip().encode("utf-8"))
            room_left = warning_limit.byte_count - instruction_size
            if room_left < 0:
                notes.append(
                    f"codex: {instruction_path} comes to {instruction_size} bytes, {-room_left} bytes over the "
                    f"{limit_label}; Codex still reads all of it, but warns at the start of every session"
                )
            elif room_left < warning_limit.byte_count // _CLOSE_SHARE_DIVISOR:
                notes.append(
                    f"codex: {instruction_path} comes to {instruction_size} bytes, {room_left} bytes short of the "
                    f"{limit_label}; a project's AGENTS.md counts towards the same size, and above it Codex warns "
                    "at the start of every session"
                )

        return tuple(notes)


@dataclass(frozen=True)
class _SizeLimit:
    """The size at which Codex warns, and where it was taken from."""

    # Number of bytes above which Codex warns.
    byte_count: int

    # Where the number comes from, as the note names it.
    source: str


class _MarketplaceRegistrar:
    """Registers the generated marketplace through the Codex command line."""

    def __init__(self, locations: Locations, harness_command: HarnessCommand) -> None:
        # Where the Codex home directory is.
        self._locations = locations

        # Runs the Codex command line.
        self._harness_command = harness_command

    def is_current(self, registration: Registration) -> bool:
        """Return whether the marketplace is registered from the described directory."""
        marketplace = _config(self._locations).get("marketplaces", {}).get(registration.name, {})
        return is_same_path(marketplace.get("source", ""), registration.detail)

    def is_present(self, registration: Registration) -> bool:
        """Return whether a marketplace of the registration's name is registered."""
        return registration.name in _config(self._locations).get("marketplaces", {})

    def add(self, registration: Registration) -> None:
        """Register the marketplace, removing one of the same name from another place first."""
        if self.is_present(registration):
            self._harness_command.run(["plugin", "marketplace", "remove", registration.name])

        self._harness_command.run(["plugin", "marketplace", "add", registration.detail])

    def remove(self, registration: Registration) -> None:
        """Remove the marketplace."""
        self._harness_command.run(["plugin", "marketplace", "remove", registration.name])


class _PluginRegistrar:
    """Installs a generated plugin through the Codex command line."""

    def __init__(self, locations: Locations, harness_command: HarnessCommand) -> None:
        # Where the Codex home directory is.
        self._locations = locations

        # Runs the Codex command line.
        self._harness_command = harness_command

    def is_current(self, registration: Registration) -> bool:
        """Return whether the plugin is enabled and Codex keeps the copy of the described version."""
        plugin_name, _separator, marketplace_name = registration.name.partition("@")
        cache_directory = self._locations.path_of(
            _ROOT_KEY,
            f"{_PLUGIN_CACHE_DIRECTORY}/{marketplace_name}/{plugin_name}/{registration.detail}",
        )
        return self.is_present(registration) and cache_directory.is_dir()

    def is_present(self, registration: Registration) -> bool:
        """Return whether the plugin is enabled."""
        plugin = _config(self._locations).get("plugins", {}).get(registration.name, {})
        return bool(plugin.get("enabled", False))

    def add(self, registration: Registration) -> None:
        """Install the plugin."""
        self._harness_command.run(["plugin", "add", registration.name])

    def remove(self, registration: Registration) -> None:
        """Uninstall the plugin."""
        self._harness_command.run(["plugin", "remove", registration.name])


def _config(locations: Locations) -> dict[str, Any]:
    """Return the Codex configuration, or an empty one when it is missing or cannot be read as TOML.

    Nothing readable means nothing registered; the Codex command reports real damage itself.
    """
    config_path = locations.path_of(_ROOT_KEY, _CONFIG_FILE)
    try:
        return tomllib.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError):
        return {}


def _enabled_plugins(locations: Locations) -> list[str]:
    """Return the "<plugin>@<marketplace>" names Codex has enabled."""
    plugins = _config(locations).get("plugins", {})
    return [selector for selector, plugin in plugins.items() if isinstance(plugin, dict) and plugin.get("enabled")]


def _skill_duplicates(desired_state: DesiredState, locations: Locations) -> list[str]:
    """Return the standalone skills Codex would find in two places."""
    desired_skill_names = {
        relative_path.split("/")[1]
        for root_key, relative_path in desired_state.files
        if (
            root_key == _ROOT_KEY and
            relative_path.startswith(_SKILLS_DIRECTORY + "/") and
            relative_path.endswith("/" + SKILL_FILE_NAME)
        )
    }
    shared_directory = locations.user_home / _SHARED_SKILLS_DIRECTORY
    return [
        f"{shared_directory / skill_name}: Codex would find skill {skill_name} twice; remove one of the two"
        for skill_name in sorted(desired_skill_names)
        if (shared_directory / skill_name / SKILL_FILE_NAME).is_file()
    ]


def _warning_limit(locations: Locations) -> _SizeLimit:
    """Return the size the Codex configuration sets, or the default when it sets none it could use."""
    configured_size = _config(locations).get(_PROJECT_DOC_MAX_BYTES_KEY)
    # A boolean is an int to Python, but not a size to Codex.
    if isinstance(configured_size, int) and not isinstance(configured_size, bool) and configured_size >= 0:
        return _SizeLimit(byte_count=configured_size, source="set in config.toml")

    return _SizeLimit(byte_count=_DEFAULT_PROJECT_DOC_MAX_BYTES, source="Codex's default")


def _role_document(pack: Pack, role: Role, dialect: Dialect) -> bytes:
    """Generate a Codex custom agent definition (TOML) from a neutral role."""
    role_fields = role.role_document.fields
    expanded_body = expand_document(role.role_document.body, dialect).strip("\n")

    # A TOML basic string accepts the same escapes as a JSON string.
    lines = [
        f"# Generated by the ADF deploy tool from plugins/{pack.name}/roles/{role.name}.md. Do not edit.",
        f"name = {json.dumps(f'{pack.name}-{role.name}', ensure_ascii=False)}",
        f"description = {json.dumps(str(role_fields.get('description', '')), ensure_ascii=False)}",
    ]
    if role_fields.get("access") == "read-only":
        lines.append('sandbox_mode = "read-only"')

    # In a multi-line basic string only backslashes and runs of three quotes need escaping.
    escaped_body = expanded_body.replace("\\", "\\\\").replace('"""', '""\\"')
    lines.append(f'developer_instructions = """\n{escaped_body}\n"""')
    return encode_text("\n".join(lines) + "\n")


def _hook_item(pack: Pack, hook: HookDefinition, locations: Locations, python_command: str) -> JsonListItem:
    """Return the user-level Codex hook group for one neutral hook.

    Codex ties its trust of a hook to the command text, the timeout, the
    matcher and the position in the list. Everything but the position is
    fixed here, and the script itself is reached through the launcher, so
    updating a pack never asks the user to approve the hook again.
    """
    timeout_seconds = (_SESSION_END_TIMEOUT_SECONDS if hook.event == "session-end" else _HOOK_TIMEOUT_SECONDS)
    handler = {
        "type": "command",
        "command": launcher_command(locations, pack.name, hook.script, python_command),
        "timeout": timeout_seconds,
    }
    return JsonListItem(
        root_key=_ROOT_KEY,
        file_path=_HOOKS_FILE,
        list_path=("hooks", HOOK_EVENTS[hook.event]),
        item=hook_group_of(_DIALECT.harness, hook, handler),
    )


# The adapter the deploy core loads.
ADAPTER: Final = CodexAdapter()
