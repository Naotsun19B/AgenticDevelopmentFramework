"""Deploy to Codex.

The packs become the plugins of a marketplace that Codex registers, and each
plugin is installed into Codex by its version. Roles become custom agents
outside the plugins. Codex ties the trust of a plugin's hooks to a hash of the
whole plugin, so the hooks are registered at user level instead of bundled.

The deploy core loads this module by its path; the deploy modules are on the
import path then, as they are for every deploy module.
"""

from __future__ import annotations

import json
from typing import Final

from desired_states import (
    REGISTRATION_CODEX_MARKETPLACE,
    REGISTRATION_CODEX_PLUGIN,
    JsonListItem,
    Registration,
    launcher_command,
    marketplace_directory,
    plugin_selector,
)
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
from harness_adapters import HarnessContribution
from locations import ROOT_CODEX, Locations
from packs import EXTENSION_NAMESPACE, HookDefinition, Pack, Repository, Role, overlay_manifest, packs_of
from placeholders import Dialect, expand_document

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
    root_key: str = ROOT_CODEX

    # Instruction file every session reads.
    instruction_file: str = _INSTRUCTION_FILE

    # Codex reads its instruction file as it is, without importing other files.
    can_import_files: bool = False

    # How Codex writes what a neutral text refers to.
    dialect: Dialect = _DIALECT

    # Neutral hook events Codex runs hooks on.
    hook_events: frozenset[str] = frozenset(HOOK_EVENTS) - _MISSING_HOOK_EVENTS

    # Tool matcher for each neutral kind of tool.
    hook_tool_matchers: dict[str, str] = _HOOK_TOOL_MATCHERS

    # Codex registers the generated marketplace and installs each plugin through its command line.
    registration_kinds: tuple[str, ...] = (REGISTRATION_CODEX_MARKETPLACE, REGISTRATION_CODEX_PLUGIN)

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
                REGISTRATION_CODEX_MARKETPLACE,
                MARKETPLACE_NAME,
                str(marketplace_directory(locations, harness)),
            ),
        ]
        json_list_items: list[JsonListItem] = []
        for pack in packs_of(repository, harness):
            manifest_path = f"marketplace/plugins/{pack.name}/{_PLUGIN_MANIFEST_PATH}"
            version = json.loads(generation_result.artifacts[manifest_path])["version"]
            registrations.append(Registration(REGISTRATION_CODEX_PLUGIN, plugin_selector(pack.name), version))
            json_list_items.extend(
                _hook_item(pack, hook, locations, python_command)
                for hook in hooks_of(harness, pack)
            )

        return HarnessContribution(
            files={},
            json_list_items=tuple(json_list_items),
            registrations=tuple(registrations),
        )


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
        root_key=ROOT_CODEX,
        file_path=_HOOKS_FILE,
        list_path=("hooks", HOOK_EVENTS[hook.event]),
        item=hook_group_of(_DIALECT.harness, hook, handler),
    )


# The adapter the deploy core loads.
ADAPTER: Final = CodexAdapter()
