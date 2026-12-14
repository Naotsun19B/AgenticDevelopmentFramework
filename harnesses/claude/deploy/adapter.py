"""Deploy to Claude Code.

The packs become the plugins of a marketplace that Claude Code registers, and
each plugin is turned on in the user settings. A plugin carries its hooks, so
nothing is registered at user level for them. A rule limited to some files
becomes a Claude Code rule outside the plugin, which loads only with those files.

The deploy core loads this module by its path; the deploy modules are on the
import path then, as they are for every deploy module.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Final

from desired_states import (
    REGISTRATION_CLAUDE_MARKETPLACE,
    JsonKey,
    Registration,
    marketplace_directory,
    plugin_selector,
)
from frontmatters import FrontmatterValue, render_document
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
    one_line,
    overlay_frontmatter,
    support_files,
)
from harness_adapters import HarnessContribution
from locations import ROOT_CLAUDE, Locations
from packs import (
    HOOKS_FILE_PATH,
    RULES_DIRECTORY,
    STANDALONE_OVERLAY_NAME,
    Pack,
    Repository,
    Role,
    overlay_manifest,
    overlay_rule_paths,
    packs_of,
)
from placeholders import Dialect, expand_document, expand_placeholders
from python_commands import DEFAULT_PYTHON_COMMAND

# Claude Code: skills are namespaced by plugin and receive their arguments through a variable.
_DIALECT: Final = Dialect(
    harness="claude",
    arguments_text="$ARGUMENTS",
    pack_skill_format="/{pack}:{skill}",
    standalone_skill_format="/{skill}",
    role_format="{pack}:{role}",
    ask_text="AskUserQuestion",
)

# Instruction file every Claude Code session reads, relative to its configuration directory.
_INSTRUCTION_FILE: Final = "CLAUDE.md"

# Tool matcher of Claude Code for each neutral kind of tool.
_HOOK_TOOL_MATCHERS: Final = {
    "shell": "Bash",
    "edit": "Edit|Write|NotebookEdit",
    "question": "AskUserQuestion",
    "subagent": "Agent",
}

# Claude Code model for each neutral model tier.
_MODELS: Final = {"high": "opus", "standard": "sonnet", "fast": "haiku"}

# Claude Code tools granted to a role whose access is read-only.
_READ_ONLY_TOOLS: Final = "Read, Grep, Glob"

# Tool matcher for the tools of the MCP servers whose names start with a given text.
_MCP_TOOL_MATCHER_FORMAT: Final = "mcp__{server}.*"

# Description of the generated marketplace.
_MARKETPLACE_DESCRIPTION: Final = "Feature packs generated from the Agentic Development Framework sources."

# Catalog of the skills only the user can start, relative to the harness output directory. Such
# skills are left out of the skill listing a session carries, so a session reads this file when a
# request matches none of the listed skills, and recommends the matching command to the user.
_USER_INVOKED_CATALOG_PATH: Final = "marketplace/user-invoked-skills.md"

# Frontmatter field with which Claude Code keeps a skill out of the listing and away from the model.
_DISABLE_MODEL_INVOCATION_FIELD: Final = "disable-model-invocation"

# Value of that field that turns it on, compared without regard to case.
_DISABLE_MODEL_INVOCATION_VALUE: Final = "true"

# Heading and opening sentence of that catalog. They are in Japanese, as the rules a session reads are.
_USER_INVOKED_CATALOG_HEADER: Final = (
    "# 人が呼ぶスキルのカタログ\n"
    "\n"
    "次のスキルはスキルの一覧に出ず、セッションからは起動できない。"
    "頼まれた作業に当たるものがあれば、コマンドとして人に示す。\n"
)

# Directory of the rules limited to some files, relative to the Claude Code home. Claude Code loads a
# rule there only once a session reads a file that matches its paths, so such a rule stays out of the
# instruction file. Each pack gets its own folder, apart from the rules the user keeps there.
_SCOPED_RULES_DIRECTORY: Final = f"{RULES_DIRECTORY}/{MARKETPLACE_NAME}"

# Line below the frontmatter of a scoped rule, which tells a reader where the content comes from.
_SCOPED_RULE_NOTICE_FORMAT: Final = (
    "<!-- Rule of the {pack} pack, written by the deploy tool. Change the pack, not this file. -->"
)

# Claude Code settings file, relative to its configuration directory.
_SETTINGS_FILE: Final = "settings.json"

# Key of the Claude Code settings that enables plugins.
_ENABLED_PLUGINS_KEY: Final = "enabledPlugins"


class ClaudeAdapter:
    """The part of a deploy that only Claude Code needs."""

    # Packs are built for Claude Code.
    has_packs: bool = True

    # Claude Code's configuration directory.
    root_key: str = ROOT_CLAUDE

    # Instruction file every session reads.
    instruction_file: str = _INSTRUCTION_FILE

    # Claude Code imports a file named on a line of its own that starts with "@".
    can_import_files: bool = True

    # How Claude Code writes what a neutral text refers to.
    dialect: Dialect = _DIALECT

    # Claude Code runs hooks on every neutral event.
    hook_events: frozenset[str] = frozenset(HOOK_EVENTS)

    # Tool matcher for each neutral kind of tool.
    hook_tool_matchers: dict[str, str] = _HOOK_TOOL_MATCHERS

    # Claude Code registers the generated marketplace through its command line.
    registration_kinds: tuple[str, ...] = (REGISTRATION_CLAUDE_MARKETPLACE,)

    def build(self, repository: Repository, dialect: Dialect) -> GenerationResult:
        """Generate a Claude Code marketplace and the standalone skills."""
        harness = dialect.harness
        harness_packs = packs_of(repository, harness)
        artifacts: dict[str, bytes] = {}
        # Command and description of every skill only the user can start, in generation order.
        user_invoked_skills: list[tuple[str, str]] = []
        for pack in harness_packs:
            pack_artifacts: dict[str, bytes] = {}
            for skill in pack.skills:
                frontmatter = dict(skill.skill_document.fields)
                frontmatter.update(overlay_frontmatter(repository, harness, pack.name, "skills", skill.name))
                pack_artifacts.update(generate_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))
                if _is_user_invoked(frontmatter):
                    user_invoked_skills.append((f"{pack.name}:{skill.name}", one_line(frontmatter.get("description"))))

            for role in pack.roles:
                pack_artifacts[f"agents/{role.name}.md"] = _role_document(repository, pack, role, dialect)

            pack_artifacts.update(generate_reference_files(pack, dialect))
            for rule_path, rule_content in generate_rule_files(repository, pack, dialect).items():
                rule_name = Path(rule_path).stem
                scoped_paths = overlay_rule_paths(repository, harness, pack.name, rule_name)
                if scoped_paths:
                    scoped_rule_path = f"{_SCOPED_RULES_DIRECTORY}/{pack.name}/{rule_name}.md"
                    artifacts[scoped_rule_path] = _scoped_rule(pack.name, scoped_paths, rule_content)
                else:
                    pack_artifacts[rule_path] = rule_content

            pack_artifacts.update(support_files(pack, bundled_hooks_dialect=dialect))
            extension_files = harness_files(repository, harness, pack.name)
            if HOOKS_FILE_PATH in extension_files:
                extension_files[HOOKS_FILE_PATH] = _with_python_command(
                    extension_files[HOOKS_FILE_PATH],
                    dialect.python_command,
                )

            if HOOKS_FILE_PATH in pack_artifacts and HOOKS_FILE_PATH in extension_files:
                extension_files[HOOKS_FILE_PATH] = _merged_hooks_file(
                    pack_artifacts[HOOKS_FILE_PATH],
                    extension_files[HOOKS_FILE_PATH],
                )

            pack_artifacts.update(extension_files)
            added_manifest_fields = overlay_manifest(repository, harness, pack.name)
            version = hashed_version(pack, pack_artifacts, added_manifest_fields)
            manifest = harness_manifest(pack, version, added_manifest_fields)
            pack_artifacts[".claude-plugin/plugin.json"] = encode_json(manifest)
            for relative_path, content in pack_artifacts.items():
                artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

        artifacts["marketplace/.claude-plugin/marketplace.json"] = encode_json(
            {
                "name": MARKETPLACE_NAME,
                "description": _MARKETPLACE_DESCRIPTION,
                "owner": {"name": MARKETPLACE_NAME},
                "plugins": [{"name": pack.name, "source": f"./plugins/{pack.name}"} for pack in harness_packs],
            }
        )
        for skill in repository.standalone_skills:
            frontmatter = dict(skill.skill_document.fields)
            frontmatter.update(
                overlay_frontmatter(repository, harness, STANDALONE_OVERLAY_NAME, "skills", skill.name)
            )
            artifacts.update(generate_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))
            if _is_user_invoked(frontmatter):
                user_invoked_skills.append((skill.name, one_line(frontmatter.get("description"))))

        if user_invoked_skills:
            artifacts[_USER_INVOKED_CATALOG_PATH] = _user_invoked_catalog(user_invoked_skills, dialect)

        return GenerationResult(artifacts=artifacts, notes=())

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
        """Return the registration of the marketplace and the settings keys that turn each plugin on.

        The hooks travel inside the plugins, so nothing else is registered.
        """
        del generation_result, python_command
        harness = _DIALECT.harness
        registration = Registration(
            REGISTRATION_CLAUDE_MARKETPLACE,
            MARKETPLACE_NAME,
            str(marketplace_directory(locations, harness)),
        )
        return HarnessContribution(
            files={},
            json_keys=tuple(_plugin_key(pack) for pack in packs_of(repository, harness)),
            registrations=(registration,),
        )


def _is_user_invoked(frontmatter: dict[str, FrontmatterValue]) -> bool:
    """Return whether a skill's frontmatter keeps Claude Code sessions from starting it."""
    return str(frontmatter.get(_DISABLE_MODEL_INVOCATION_FIELD, "")).lower() == _DISABLE_MODEL_INVOCATION_VALUE


def _user_invoked_catalog(user_invoked_skills: list[tuple[str, str]], dialect: Dialect) -> bytes:
    """Return the catalog of the skills only the user can start, one line each with its command.

    The command is written as the harness names the skill, the way a rule
    that recommends it would name it.
    """
    catalog_lines = [_USER_INVOKED_CATALOG_HEADER]
    for skill_reference, description in user_invoked_skills:
        command = expand_placeholders(f"{{{{adf:skill {skill_reference}}}}}", dialect)
        catalog_lines.append(f"- `{command}`: {description}")

    return encode_text("\n".join(catalog_lines) + "\n")


def _scoped_rule(pack_name: str, scoped_paths: tuple[str, ...], rule_content: bytes) -> bytes:
    """Return a generated rule as a Claude Code rule that loads only with the files its paths match.

    Each pattern is written as a JSON string, which YAML reads as a quoted
    string, so that the braces and stars of a glob keep their meaning.
    """
    frontmatter_lines = ["---", "paths:", *(f"  - {json.dumps(path)}" for path in scoped_paths), "---"]
    rule_text = rule_content.decode("utf-8").strip("\n")
    notice = _SCOPED_RULE_NOTICE_FORMAT.format(pack=pack_name)
    return encode_text("\n".join(frontmatter_lines) + f"\n\n{notice}\n\n{rule_text}\n")


def _role_document(repository: Repository, pack: Pack, role: Role, dialect: Dialect) -> bytes:
    """Generate a Claude Code subagent definition from a neutral role."""
    role_fields = role.role_document.fields
    frontmatter: dict[str, FrontmatterValue] = {
        "name": role.name,
        "description": role_fields.get("description", ""),
    }
    if role_fields.get("access") == "read-only":
        frontmatter["tools"] = _READ_ONLY_TOOLS

    model_tier = role_fields.get("model-tier")
    if isinstance(model_tier, str) and model_tier in _MODELS:
        frontmatter["model"] = _MODELS[model_tier]

    if "max-turns" in role_fields:
        frontmatter["maxTurns"] = role_fields["max-turns"]

    frontmatter.update(overlay_frontmatter(repository, dialect.harness, pack.name, "roles", role.name))
    expanded_body = expand_document(role.role_document.body, dialect)
    return encode_text(render_document(frontmatter, expanded_body))


def _with_python_command(hooks_content: bytes, python_command: str) -> bytes:
    """Return a harness extension's hook file with its Python hooks started by this machine's Python command.

    An extension writes such a hook as "python <script>", the way the packs' sources name Python
    everywhere. A machine that only has "python3" would fail to start it, so the first word is
    replaced. Any other hook, and a file without hooks, is left exactly as it is.
    """
    if python_command == DEFAULT_PYTHON_COMMAND:
        return hooks_content

    hooks_document: dict[str, Any] = json.loads(hooks_content)
    hook_groups_by_event = hooks_document.get("hooks")
    if not isinstance(hook_groups_by_event, dict):
        return hooks_content

    python_prefix = DEFAULT_PYTHON_COMMAND + " "
    for hook_groups in hook_groups_by_event.values():
        for hook_group in (hook_groups if isinstance(hook_groups, list) else []):
            handlers = (hook_group.get("hooks") if isinstance(hook_group, dict) else None)
            for handler in (handlers if isinstance(handlers, list) else []):
                command = (handler.get("command") if isinstance(handler, dict) else None)
                if isinstance(command, str) and command.startswith(python_prefix):
                    handler["command"] = python_command + " " + command[len(python_prefix):]

    return encode_json(hooks_document)


def _merged_hooks_file(generated_content: bytes, extension_content: bytes) -> bytes:
    """Return the bundled hook file with what a harness extension adds beside the hook definitions.

    The hook definitions always come from the neutral sources. The extension's
    file contributes its other top-level keys, which is how a harness loads
    code of its own from the same file.
    """
    merged_document: dict[str, Any] = json.loads(extension_content)
    merged_document["hooks"] = json.loads(generated_content)["hooks"]
    return encode_json(merged_document)


def _plugin_key(pack: Pack) -> JsonKey:
    """Return the settings key that enables a generated plugin in Claude Code."""
    return JsonKey(
        root_key=ROOT_CLAUDE,
        file_path=_SETTINGS_FILE,
        key_path=(_ENABLED_PLUGINS_KEY, plugin_selector(pack.name)),
        value=True,
    )


# The adapter the deploy core loads.
ADAPTER: Final = ClaudeAdapter()
