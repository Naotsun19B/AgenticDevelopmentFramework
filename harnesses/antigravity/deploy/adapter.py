"""Deploy to Google Antigravity.

Antigravity finds skills and agents in its personal discovery folders, so they
are written there by name instead of as a plugin. The documents the skills read
keep the marketplace layout the other harnesses use. Antigravity's hooks speak
a protocol of their own, so every hook runs through a bridge script that turns
it into the neutral one before it starts the pack's script.

The deploy core loads this module by its path; the deploy modules are on the
import path then, as they are for every deploy module.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Final

from desired_states import DesiredState, JsonKey
from generators import (
    HOOK_EVENTS,
    GenerationResult,
    encode_text,
    generate_reference_files,
    generate_rule_files,
    generate_skill_files,
    hook_matcher,
    hooks_of,
    left_out_hooks_note,
)
from harness_adapters import HarnessContribution, HarnessRegistrar
from locations import ROOT_ADF, Locations
from packs import HookDefinition, Pack, Repository, RepositoryError, Role, packs_of
from placeholders import Dialect, expand_document
from planners import Plan
from registrars import HarnessCommand

# Root key of the Google Antigravity home directory.
_ROOT_KEY: Final = "antigravity"

# Environment variable that moves the Antigravity home. It is the tool's own and only redirects the
# deployment, for staging and tests.
_ROOT_VARIABLE: Final = "ADF_ANTIGRAVITY_HOME"

# Home directory below the user home when nothing moves it.
_DEFAULT_ROOT_DIRECTORY: Final = ".gemini"

# Antigravity: a pack skill is found in the discovery folder under "<pack>-<skill>", and so is a role.
_DIALECT: Final = Dialect(
    harness="antigravity",
    arguments_text="スキル起動時に渡された引数",
    pack_skill_format="/{pack}-{skill}",
    standalone_skill_format="/{skill}",
    role_format="{pack}-{role}",
    ask_text="ask_question",
    ask_note=(
        "## ユーザーへの質問について\n\n"
        "`ask_question` が使える場合は選択肢を提示する。使えない場合は応答本文に選択肢を示し、"
        "ユーザーの回答を待つ。\n"
    ),
)

# Instruction file every Antigravity session reads, relative to the Antigravity home.
_INSTRUCTION_FILE: Final = "AGENTS.md"

# Neutral hook events Antigravity runs no hook on: when a turn dies on an API error, when a session
# ends, and when a subagent starts.
_MISSING_HOOK_EVENTS: Final = frozenset(("turn-failure", "session-end", "subagent-start"))

# Tool matcher of Antigravity for each neutral kind of tool.
_HOOK_TOOL_MATCHERS: Final = {
    "shell": "^run_command$",
    "edit": "^(edit_file|write_file|apply_patch)$",
    "question": "^ask_question$",
    "subagent": "^invoke_subagent$",
}

# Antigravity model for each neutral model tier.
_MODELS: Final = {"high": "pro", "standard": "inherit", "fast": "flash"}

# Model of a role that names no tier, or a tier Antigravity has no counterpart for.
_DEFAULT_MODEL: Final = "inherit"

# Antigravity CLI has no standalone Glob/Grep tool, and omitting "tools" restricts a custom
# subagent to a small read-only default set. Read-only roles omit file-editing tools while
# keeping sandboxed run_command so directory listing, text search, and read-only queries work.
_READ_ONLY_COMMAND_POLICY: Final = "sandbox"

# Tools a read-only role is granted.
_READ_ONLY_TOOLS: Final = (
    "read_file",
    "run_command",
    "manage_task",
    "search_web",
    "send_message",
)

# Read-write roles declare editing, command execution, and subagent delegation explicitly so
# Antigravity does not fall back to the read-only default tool set.
_READ_WRITE_COMMAND_POLICY: Final = "auto"

# Tools a read-write role is granted.
_READ_WRITE_TOOLS: Final = (
    "read_file",
    "edit_file",
    "write_file",
    "run_command",
    "manage_task",
    "search_web",
    "send_message",
    "invoke_subagent",
)

# Directory of the generated skills, relative to the Antigravity home.
_SKILLS_DIRECTORY: Final = "config/skills"

# Directory of the generated agents, relative to the Antigravity home.
_AGENTS_DIRECTORY: Final = "config/agents"

# Tool matcher for the tools of every MCP server. Antigravity calls them through one tool, or
# under names that do not carry the server's name the way the other harnesses do.
_MCP_TOOL_MATCHER: Final = "^(call_mcp_tool|mcp_.*)$"

# Source of the bridge script that translates the native hook protocol before it invokes the
# shared pack script, beside this file.
_HOOK_BRIDGE_SOURCE: Final = Path(__file__).resolve().parent / "launchers" / "adf_antigravity_hook.py"

# Where the bridge script is installed, relative to the user data area.
_HOOK_BRIDGE_PATH: Final = "bin/adf_antigravity_hook.py"

# Antigravity hook definitions, relative to the Antigravity home.
_HOOKS_FILE: Final = "config/hooks.json"

# Seconds Antigravity waits for a hook.
_HOOK_TIMEOUT_SECONDS: Final = 30

# Name of the Antigravity hook that hands the model, before each call, the context tool hooks added.
_CONTEXT_HOOK: Final = "adf-context-bridge"

# Antigravity event before each model call.
_PRE_INVOCATION_EVENT: Final = "PreInvocation"

# Neutral events of the hooks that run before or after a tool.
_NEUTRAL_TOOL_EVENTS: Final = ("before-tool", "after-tool")

# Antigravity events of the hooks that run before or after a tool.
_TOOL_EVENTS: Final = tuple(HOOK_EVENTS[neutral_event] for neutral_event in _NEUTRAL_TOOL_EVENTS)

# Antigravity event of each neutral event Antigravity names differently. Antigravity has no event for a
# submitted prompt; the hook bridge runs a prompt hook from the event before a model call, once for
# each new input of the person.
_EVENT_NAMES: Final = {"prompt-submit": _PRE_INVOCATION_EVENT}


class AntigravityAdapter:
    """The part of a deploy that only Antigravity needs."""

    # Packs are built for Antigravity.
    has_packs: bool = True

    # The Antigravity home.
    root_key: str = _ROOT_KEY

    # Variable that moves the home directory.
    root_variable: str = _ROOT_VARIABLE

    # Home directory below the user home.
    default_root_directory: str = _DEFAULT_ROOT_DIRECTORY

    # Instruction file every session reads.
    instruction_file: str = _INSTRUCTION_FILE

    # Antigravity reads its instruction file as it is, without importing other files.
    can_import_files: bool = False

    # Whether to reference conditional rules from the instruction file.
    should_index_rules: bool = False

    # How Antigravity writes what a neutral text refers to.
    dialect: Dialect = _DIALECT

    # Neutral hook events Antigravity runs hooks on. It has no event for a submitted prompt; its hook
    # before a model call stands in for one (the hook bridge runs a prompt hook once for each new
    # input of the person).
    hook_events: frozenset[str] = frozenset(HOOK_EVENTS) - _MISSING_HOOK_EVENTS

    # Tool matcher for each neutral kind of tool.
    hook_tool_matchers: dict[str, str] = _HOOK_TOOL_MATCHERS

    # Antigravity loads every rule a deploy writes.
    has_path_scoped_rules: bool = False

    # Antigravity's hooks are written to its own hook file, not bundled with a pack.
    bundles_hook_file: bool = False

    # The common sources are not checked for words of Antigravity.
    specific_words: tuple[str, ...] = ()

    # The deploy does not watch for paths into a project's Antigravity folder.
    project_settings_folder: str | None = None

    def registrars(self, locations: Locations, harness_command: HarnessCommand) -> dict[str, HarnessRegistrar]:
        """Return no registrar: Antigravity finds what a deploy writes by itself."""
        del locations, harness_command
        return {}

    def find_duplicates(self, desired_state: DesiredState, locations: Locations) -> list[str]:
        """Return no duplicate: skills and agents are written to one place by name."""
        del desired_state, locations
        return []

    def plan_notes(self, plan: Plan, desired_state: DesiredState, locations: Locations) -> tuple[str, ...]:
        """Return no note."""
        del plan, desired_state, locations
        return ()

    def build(self, repository: Repository, dialect: Dialect) -> GenerationResult:
        """Generate skills and agents in the Antigravity personal discovery layout."""
        artifacts: dict[str, bytes] = {}
        notes: list[str] = []
        for pack in packs_of(repository, dialect.harness):
            for skill in pack.skills:
                skill_name = dialect.pack_skill_format.format(pack=pack.name, skill=skill.name).removeprefix("/")
                frontmatter = {**skill.skill_document.fields, "name": skill_name}
                skill_artifacts = generate_skill_files(skill, dialect, frontmatter, f"{_SKILLS_DIRECTORY}/{skill_name}")
                if artifacts.keys() & skill_artifacts.keys():
                    raise RepositoryError(f"antigravity: more than one skill generates {skill_name}")

                artifacts.update(skill_artifacts)

            for role in pack.roles:
                role_name = dialect.role_format.format(pack=pack.name, role=role.name)
                role_path = f"{_AGENTS_DIRECTORY}/{role_name}.md"
                if role_path in artifacts:
                    raise RepositoryError(f"antigravity: more than one role generates {role_name}")

                artifacts[role_path] = _role_document(role, role_name, dialect)
                if "max-turns" in role.role_document.fields:
                    notes.append(f"antigravity: role {role_name}: max-turns has no counterpart")

            pack_documents = {
                **generate_reference_files(pack, dialect),
                **generate_rule_files(repository, pack, dialect),
            }
            for relative_path, content in pack_documents.items():
                artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

            left_out_note = left_out_hooks_note(dialect.harness, pack)
            if left_out_note is not None:
                notes.append(left_out_note)

        for skill in repository.standalone_skills:
            frontmatter = dict(skill.skill_document.fields)
            skill_artifacts = generate_skill_files(skill, dialect, frontmatter, f"{_SKILLS_DIRECTORY}/{skill.name}")
            if artifacts.keys() & skill_artifacts.keys():
                raise RepositoryError(f"antigravity: standalone skill {skill.name} conflicts with a pack skill")

            artifacts.update(skill_artifacts)

        return GenerationResult(artifacts=artifacts, notes=tuple(notes))

    def mcp_tool_matcher(self, server: str) -> str:
        """Return the matcher for the MCP tools, which in Antigravity cannot be told apart by server."""
        del server
        return _MCP_TOOL_MATCHER

    def contribute(
        self,
        repository: Repository,
        generation_result: GenerationResult,
        locations: Locations,
        python_command: str,
    ) -> HarnessContribution:
        """Return the hook bridge and the hook definitions Antigravity runs the packs' hooks from.

        Antigravity needs no registration: it discovers the generated skills
        and agents by their folders.
        """
        del generation_result
        harness = _DIALECT.harness
        hook_keys = [
            _hook_key(pack, hook, locations, python_command)
            for pack in packs_of(repository, harness)
            for hook in hooks_of(harness, pack)
        ]
        json_keys = list(hook_keys)
        if any(hook_key.value.get(event) for hook_key in hook_keys for event in _TOOL_EVENTS):
            json_keys.append(_context_key(locations, python_command))

        return HarnessContribution(
            files={(ROOT_ADF, _HOOK_BRIDGE_PATH): _HOOK_BRIDGE_SOURCE.read_bytes()},
            json_keys=tuple(json_keys),
        )


def _role_document(role: Role, role_name: str, dialect: Dialect) -> bytes:
    """Render an Antigravity markdown agent with explicit tools and command execution policy."""
    role_fields = role.role_document.fields
    is_read_only = (role_fields.get("access") == "read-only")
    command_policy = (_READ_ONLY_COMMAND_POLICY if is_read_only else _READ_WRITE_COMMAND_POLICY)
    allowed_tools = (_READ_ONLY_TOOLS if is_read_only else _READ_WRITE_TOOLS)
    model_name = _MODELS.get(str(role_fields.get("model-tier")), _DEFAULT_MODEL)
    lines = [
        "---",
        f"name: {role_name}",
        f"description: {json.dumps(role_fields.get('description', ''), ensure_ascii=False)}",
        "mainAgent: false",
        "subagent: true",
        f"model: {model_name}",
        f"commandExecutionPolicy: {command_policy}",
        f"tools: [{', '.join(allowed_tools)}]",
        "---",
        "",
        expand_document(role.role_document.body, dialect).strip("\n"),
    ]
    return encode_text("\n".join(lines) + "\n")


def _hook_key(pack: Pack, hook: HookDefinition, locations: Locations, python_command: str) -> JsonKey:
    """Own one Antigravity hook group so independent user groups can coexist."""
    bridge_path = locations.adf_path(_HOOK_BRIDGE_PATH).as_posix()
    command = f'{python_command} "{bridge_path}" {pack.name} {hook.script}'
    if hook.server:
        command += f" {hook.server}"

    event = _EVENT_NAMES.get(hook.event, HOOK_EVENTS[hook.event])
    handler = {"type": "command", "command": command, "timeout": _HOOK_TIMEOUT_SECONDS}
    handlers = (
        [{"matcher": hook_matcher(_DIALECT.harness, hook), "hooks": [handler]}]
        if hook.event in _NEUTRAL_TOOL_EVENTS
        else [handler]
    )
    return JsonKey(
        root_key=_ROOT_KEY,
        file_path=_HOOKS_FILE,
        key_path=(f"adf-{pack.name}-{hook.name}",),
        value={"enabled": True, event: handlers},
    )


def _context_key(locations: Locations, python_command: str) -> JsonKey:
    """Own the Antigravity hook that delivers what tool hooks added before the next model call.

    Antigravity's tool hooks cannot add text the model reads, so the bridge keeps
    their added context and this hook hands it over before each model call.
    """
    bridge_path = locations.adf_path(_HOOK_BRIDGE_PATH).as_posix()
    handler = {
        "type": "command",
        "command": f'{python_command} "{bridge_path}" --deliver-context',
        "timeout": _HOOK_TIMEOUT_SECONDS,
    }
    return JsonKey(
        root_key=_ROOT_KEY,
        file_path=_HOOKS_FILE,
        key_path=(_CONTEXT_HOOK,),
        value={"enabled": True, _PRE_INVOCATION_EVENT: [handler]},
    )


# The adapter the deploy core loads.
ADAPTER: Final = AntigravityAdapter()
