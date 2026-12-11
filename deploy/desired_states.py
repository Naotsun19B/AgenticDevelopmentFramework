"""Describe everything a deploy should leave on the machine.

The desired state is built in memory from the sources and the selection. It
names five kinds of things, because they are owned and undone differently:

- files the tool writes as a whole,
- single keys in JSON settings files it shares with the user,
- single items it appends to lists in such files,
- single marked blocks in text files it shares with the user,
- registrations made through the command line of a harness or of a
  development environment.

Nothing here touches the disk. Comparing the desired state with the machine,
and changing the machine, are separate steps.
"""

from __future__ import annotations

import dataclasses
import json
import shlex
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from environments import MusePanel, PaseoPlugin, content_identity, muse_panel_files, paseo_plugin_files
from generators import (
    HOOK_EVENTS,
    MARKETPLACE_NAME,
    build_artifacts,
    build_runtime_artifacts,
    USAGE_ANALYTICS_PACK,
    hook_group_of,
    hooks_of,
    hook_matcher,
)
from imports import PluginImport, missing_local_imports
from knowledge_files import KnowledgeFile
from locations import (
    ASSETS_DIRECTORY,
    DIST_DIRECTORY,
    HARNESS_FACTS_PATH,
    LAUNCHER_PATH,
    MUSE_PANELS_DIRECTORY,
    PASEO_PLUGINS_DIRECTORY,
    RUNTIME_FACTS_PATH,
    ROOT_ADF,
    ROOT_ANTIGRAVITY,
    ROOT_CLAUDE,
    ROOT_CODEX,
    ROOT_COPILOT,
    ROOT_MUSE,
    ROOT_VSCODE,
    RUNTIME_PACKS_DIRECTORY,
    VSCODE_EXTENSIONS_DIRECTORY,
    Locations,
)
from packs import (
    FACTS_MEMORY,
    FACTS_MEMORY_DIRECTORIES,
    FACTS_RECORDS_DIRECTORY,
    FACTS_SESSION,
    RULES_DIRECTORY,
    HookDefinition,
    Pack,
    Repository,
    packs_of,
)
from placeholders import ANTIGRAVITY_DIALECT, CLAUDE_DIALECT, CODEX_DIALECT, DIALECTS, MUSE_DIALECT
from python_commands import DEFAULT_PYTHON_COMMAND
from vscode_sources import VscodeProfile, vscode_extension_files

# Name of the GitHub Copilot CLI as a harness.
COPILOT_HARNESS: Final = "copilot"

# Harnesses that get only the user's knowledge. No pack is built for them, so neither the rules of the
# packs nor their skills, roles and hooks reach them.
KNOWLEDGE_ONLY_HARNESSES: Final = (COPILOT_HARNESS,)

# Every harness a selection may name: those that get packs, then those that get only the user's knowledge.
SELECTABLE_HARNESSES: Final = (*DIALECTS, *KNOWLEDGE_ONLY_HARNESSES)

# Registration of the generated marketplace with Claude Code.
REGISTRATION_CLAUDE_MARKETPLACE: Final = "claude-marketplace"

# Registration of the generated marketplace with Codex.
REGISTRATION_CODEX_MARKETPLACE: Final = "codex-marketplace"

# Installation of one generated plugin into Codex.
REGISTRATION_CODEX_PLUGIN: Final = "codex-plugin"

# A generated Paseo plugin that the Paseo daemon runs. The detail is the hash of its content.
REGISTRATION_PASEO_PLUGIN: Final = "paseo-plugin"

# A generated VS Code extension that is installed into a profile. The name is the extension ID and the
# profile, the detail is the hash of the extension's content.
REGISTRATION_VSCODE_EXTENSION: Final = "vscode-extension"

# An extension from the VS Code marketplace that a profile needs. It is installed when it is missing
# and never removed, because the tool cannot know who else wants it.
REGISTRATION_VSCODE_MARKETPLACE_EXTENSION: Final = "vscode-marketplace-extension"

# Character between the extension ID and the profile in the name of a VS Code registration.
_PROFILE_SEPARATOR: Final = "@"

# VS Code settings file of a profile, relative to the profile's directory.
_VSCODE_SETTINGS_FILE: Final = "settings.json"

# VS Code keybindings file of a profile, relative to the profile's directory. Its top level is the list of rules.
_VSCODE_KEYBINDINGS_FILE: Final = "keybindings.json"

# Directory of the generated artifacts that form a marketplace.
_MARKETPLACE_DIRECTORY: Final = "marketplace"

# Prefix of the generated artifacts that form a marketplace.
_MARKETPLACE_PREFIX: Final = _MARKETPLACE_DIRECTORY + "/"

# Root that receives the artifacts of each harness that are not part of its marketplace.
_HARNESS_ROOTS: Final = {
    CLAUDE_DIALECT.harness: ROOT_CLAUDE,
    CODEX_DIALECT.harness: ROOT_CODEX,
    ANTIGRAVITY_DIALECT.harness: ROOT_ANTIGRAVITY,
    COPILOT_HARNESS: ROOT_COPILOT,
    MUSE_DIALECT.harness: ROOT_MUSE,
}

# Claude Code settings file, relative to its configuration directory.
_CLAUDE_SETTINGS_FILE: Final = "settings.json"

# Key of the Claude Code settings that enables plugins.
_CLAUDE_ENABLED_PLUGINS_KEY: Final = "enabledPlugins"

# Codex user-level hook definitions, relative to its home directory.
_CODEX_HOOKS_FILE: Final = "hooks.json"

# The adapter translates the native hook protocol before invoking the shared pack script.
_ANTIGRAVITY_HOOK_ADAPTER: Final = "bin/adf_antigravity_hook.py"
_ANTIGRAVITY_HOOKS_FILE: Final = "config/hooks.json"

# Name of the Antigravity hook that hands the model, before each call, the context tool hooks added.
_ANTIGRAVITY_CONTEXT_HOOK: Final = "adf-context-bridge"

# Antigravity events of the hooks that run before or after a tool.
_TOOL_EVENTS: Final = (HOOK_EVENTS["before-tool"], HOOK_EVENTS["after-tool"])

# Antigravity event of each neutral event Antigravity names differently. Antigravity has no event for a
# submitted prompt; the hook adapter runs a prompt hook from the event before a model call, once for
# each new input of the person.
_ANTIGRAVITY_EVENT_NAMES: Final = {"prompt-submit": "PreInvocation"}

# Seconds Codex waits for a hook. The value is part of what Codex asks the user to trust, so it is fixed.
_CODEX_HOOK_TIMEOUT_SECONDS: Final = 30
_CODEX_SESSION_END_TIMEOUT_SECONDS: Final = 3

# Key of the runtime facts file that names the command that starts Python on this machine.
RUNTIME_PYTHON_KEY: Final = "python"

# Instruction file every session of a harness reads, relative to the harness's own directory.
_INSTRUCTION_FILES: Final = {
    CLAUDE_DIALECT.harness: "CLAUDE.md",
    CODEX_DIALECT.harness: "AGENTS.md",
    ANTIGRAVITY_DIALECT.harness: "AGENTS.md",
    COPILOT_HARNESS: "copilot-instructions.md",
    # Muse injects the AGENTS.md of its home directory into every conversation.
    MUSE_DIALECT.harness: "AGENTS.md",
}

# Name of the block the tool owns in an instruction file.
_RULES_BLOCK_NAME: Final = "RULES"

# First line of that block, which tells a reader where the content comes from.
_RULES_BLOCK_NOTICE: Final = (
    "<!-- Rules of the installed packs, written by the deploy tool. Change the packs, not this block. -->"
)

# Name of the block that carries the user's own knowledge. It is apart from the rules of the packs,
# so that a reader sees whose text each block holds.
_KNOWLEDGE_BLOCK_NAME: Final = "KNOWLEDGE"

# First line of that block, which tells a reader where the content comes from.
_KNOWLEDGE_BLOCK_NOTICE: Final = (
    "<!-- Knowledge the user keeps in the user data area, written by the deploy tool. "
    "Change the files there, not this block. -->"
)

# Start of a line with which the Claude Code instruction file imports another file.
_CLAUDE_IMPORT_PREFIX: Final = "@"

# What a harness that gets the text of the knowledge gets in place of the index of lessons, the one
# knowledge file a session reads on demand. It is in Japanese, as the knowledge itself is written.
_ON_DEMAND_KNOWLEDGE_FORMAT: Final = (
    "教訓の索引は `{path}` にある。作業を始める前にこの索引を読み、"
    "これからする作業に当たる行があれば、その行が示すファイルだけを読む。"
    "それがカテゴリの目次なら、同じようにその中の当たる行の教訓だけを読む。"
)

# Number of path parts of a generated rule file: marketplace/plugins/<pack>/rules/<rule>.md.
_RULE_PATH_PART_COUNT: Final = 5


@dataclass(frozen=True)
class JsonKey:
    """One key the tool owns inside a JSON file it shares with the user."""

    # Root the file belongs to.
    root_key: str

    # Path of the file relative to the root.
    file_path: str

    # Keys from the top level down to the owned key.
    key_path: tuple[str, ...]

    # Value the key must have.
    value: Any


@dataclass(frozen=True)
class JsonListItem:
    """One item the tool owns inside a list of a JSON file it shares with the user."""

    # Root the file belongs to.
    root_key: str

    # Path of the file relative to the root.
    file_path: str

    # Keys from the top level down to the list.
    list_path: tuple[str, ...]

    # The item, compared by value.
    item: Any


@dataclass(frozen=True)
class TextBlock:
    """One marked block the tool owns inside a text file it shares with the user."""

    # Root the file belongs to.
    root_key: str

    # Path of the file relative to the root.
    file_path: str

    # Name of the block, written into its two marker lines.
    name: str

    # Lines between the markers, joined with line feeds.
    content: str


@dataclass(frozen=True)
class Registration:
    """Something registered through the command line of a harness or of an environment."""

    # Kind of registration, one of the REGISTRATION_ constants.
    kind: str

    # Marketplace name, "<plugin>@<marketplace>" for a harness plugin, the ID of a Paseo plugin,
    # or "<extension>@<profile>" for a VS Code extension.
    name: str

    # What must match for the registration to be current: the marketplace
    # directory, the plugin version, or the content hash of a Paseo plugin or a VS Code extension.
    detail: str


@dataclass(frozen=True)
class VscodeTarget:
    """What is put into which VS Code profile."""

    # Name VS Code shows for the profile. Empty for the default profile.
    profile_name: str

    # Directory of the profile relative to the VS Code user directory. Empty for the default profile.
    profile_directory: str

    # The settings, keybinding rules and extensions the profile gets.
    profile: VscodeProfile


@dataclass(frozen=True)
class DesiredState:
    """Everything a deploy should leave on the machine."""

    # Content of every file the tool owns, keyed by root key and path relative to that root.
    files: dict[tuple[str, str], bytes]

    # Keys the tool owns in shared JSON files.
    json_keys: tuple[JsonKey, ...]

    # List items the tool owns in shared JSON files.
    json_list_items: tuple[JsonListItem, ...]

    # Registrations with the harnesses, in the order they must be made.
    registrations: tuple[Registration, ...]

    # What was lost or needs the user's attention, one sentence each.
    notes: tuple[str, ...]

    # Blocks the tool owns in shared text files.
    text_blocks: tuple[TextBlock, ...] = ()


# State that leaves nothing of the tool on the machine.
EMPTY_STATE: Final = DesiredState(files={}, json_keys=(), json_list_items=(), registrations=(), notes=())


def _muse_launcher_argument(locations: Locations) -> str:
    """Quote the launcher path for the Bash commands in Muse panel materials."""
    if locations.is_default_root(ROOT_ADF):
        return f'"$HOME/.adf/{LAUNCHER_PATH}"'

    # Resolve relative ADF_HOME before a panel command changes working directory.
    launcher_path = locations.adf_path(LAUNCHER_PATH).absolute()
    return shlex.quote(launcher_path.as_posix())


def build_desired_state(
    repository: Repository,
    harnesses: tuple[str, ...],
    locations: Locations,
    launcher_source: bytes,
    paseo_plugins: tuple[PaseoPlugin, ...] = (),
    vscode_target: VscodeTarget | None = None,
    muse_panels: tuple[MusePanel, ...] = (),
    knowledge_files: tuple[KnowledgeFile, ...] = (),
    python_command: str = DEFAULT_PYTHON_COMMAND,
) -> DesiredState:
    """Build the desired state for the given packs and skills on the given harnesses.

    The Paseo plugins and what VS Code gets are deployed whether or not a
    harness is selected. The analytics CLI and its adapters also run
    independently. The user's knowledge goes to the harnesses that get
    packs or skills, and to every selected harness that gets only the
    knowledge.

    The Python command is what every generated command starts Python with,
    and it is recorded for the code that starts Python later on its own.
    """
    pack_harnesses = tuple(harness for harness in harnesses if harness in DIALECTS)
    has_harness_content = bool(pack_harnesses) and bool(repository.packs or repository.standalone_skills)
    has_usage_runtime = any(pack.name == USAGE_ANALYTICS_PACK for pack in repository.packs)
    knowledge_only_blocks = _knowledge_only_blocks(harnesses, knowledge_files, locations)
    if (
        not has_harness_content and
        not knowledge_only_blocks and
        not has_usage_runtime and
        not paseo_plugins and
        not muse_panels and
        vscode_target is None
    ):
        return EMPTY_STATE

    pack_harness_state = (
        _harness_state(repository, pack_harnesses, locations, launcher_source, knowledge_files, python_command)
        if has_harness_content
        else EMPTY_STATE
    )
    harness_state = dataclasses.replace(
        pack_harness_state,
        text_blocks=pack_harness_state.text_blocks + knowledge_only_blocks,
    )
    assets_directory = locations.adf_path(ASSETS_DIRECTORY)
    files = dict(harness_state.files)

    # Knowledge alone starts no Python; anything else may. A Muse panel runs
    # the scripts of the packs it names through the launcher, so the launcher
    # and those scripts are deployed with the panel even when no harness
    # content carries them.
    panel_pack_names = tuple(
        dict.fromkeys(pack_name for panel in muse_panels for pack_name in panel.required_packs)
    )
    if has_harness_content or has_usage_runtime or paseo_plugins or muse_panels or vscode_target is not None:
        files[(ROOT_ADF, RUNTIME_FACTS_PATH)] = _runtime_facts_file(python_command)

    if panel_pack_names:
        files.setdefault((ROOT_ADF, LAUNCHER_PATH), launcher_source)
        for pack_name in panel_pack_names:
            for relative_path, content in build_runtime_artifacts(repository, pack_name).items():
                files.setdefault((ROOT_ADF, f"{RUNTIME_PACKS_DIRECTORY}/{relative_path}"), content)
    if has_usage_runtime and not has_harness_content:
        files[(ROOT_ADF, LAUNCHER_PATH)] = launcher_source
        for relative_path, content in build_runtime_artifacts(repository, USAGE_ANALYTICS_PACK).items():
            files[(ROOT_ADF, f"{RUNTIME_PACKS_DIRECTORY}/{relative_path}")] = content

    registrations = list(harness_state.registrations)
    notes = list(harness_state.notes)
    for paseo_plugin in paseo_plugins:
        notes.extend(_missing_asset_notes(f"Paseo plugin '{paseo_plugin.plugin_id}'", paseo_plugin.imports, locations))
        plugin_files = paseo_plugin_files(repository.root, paseo_plugin, assets_directory)
        for relative_path, content in plugin_files.items():
            files[(ROOT_ADF, f"{PASEO_PLUGINS_DIRECTORY}/{paseo_plugin.plugin_id}/{relative_path}")] = content

        registrations.append(
            Registration(REGISTRATION_PASEO_PLUGIN, paseo_plugin.plugin_id, content_identity(plugin_files))
        )

    for muse_panel in muse_panels:
        notes.extend(_missing_asset_notes(f"Muse panel '{muse_panel.panel_id}'", muse_panel.imports, locations))
        panel_files = muse_panel_files(
            repository.root,
            muse_panel,
            assets_directory,
            python_command=python_command,
            launcher_argument=_muse_launcher_argument(locations),
        )
        for relative_path, content in panel_files.items():
            files[(ROOT_ADF, f"{MUSE_PANELS_DIRECTORY}/{muse_panel.panel_id}/{relative_path}")] = content

        # Nothing registers a panel with the Muse app: the agent builds a space,
        # a widget or a schedule from these materials when the user asks.
        notes.append(
            f"muse: panel '{muse_panel.panel_id}' is deployed as materials only; "
            "the app has no plugin registration, so nothing appears until the agent builds from them"
        )

    if vscode_target is None:
        return dataclasses.replace(
            harness_state,
            files=files,
            registrations=tuple(registrations),
            notes=tuple(notes),
        )

    profile = vscode_target.profile
    registrations.extend(
        Registration(
            REGISTRATION_VSCODE_MARKETPLACE_EXTENSION,
            vscode_registration_name(marketplace_id, vscode_target.profile_name),
            "",
        )
        for marketplace_id in profile.marketplace_ids
    )
    for extension in profile.extensions:
        notes.extend(_missing_asset_notes(f"VS Code extension '{extension.name}'", extension.imports, locations))
        extension_files = vscode_extension_files(repository.root, extension, assets_directory)
        for relative_path, content in extension_files.items():
            files[(ROOT_ADF, f"{VSCODE_EXTENSIONS_DIRECTORY}/{extension.name}/{relative_path}")] = content

        registrations.append(
            Registration(
                REGISTRATION_VSCODE_EXTENSION,
                vscode_registration_name(extension.extension_id, vscode_target.profile_name),
                content_identity(extension_files),
            )
        )

    settings_file = _profile_file(vscode_target, _VSCODE_SETTINGS_FILE)
    keybindings_file = _profile_file(vscode_target, _VSCODE_KEYBINDINGS_FILE)
    return dataclasses.replace(
        harness_state,
        files=files,
        registrations=tuple(registrations),
        notes=tuple(notes),
        json_keys=harness_state.json_keys + tuple(
            JsonKey(ROOT_VSCODE, settings_file, (setting_name,), value)
            for setting_name, value in profile.settings.items()
        ),
        json_list_items=harness_state.json_list_items + tuple(
            JsonListItem(ROOT_VSCODE, keybindings_file, (), keybinding) for keybinding in profile.keybindings
        ),
    )


def vscode_registration_name(extension_id: str, profile_name: str) -> str:
    """Return the name under which an extension of a VS Code profile is registered."""
    return f"{extension_id}{_PROFILE_SEPARATOR}{profile_name}"


def split_vscode_registration_name(registration_name: str) -> tuple[str, str]:
    """Return the extension ID and the profile a VS Code registration names."""
    extension_id, _separator, profile_name = registration_name.partition(_PROFILE_SEPARATOR)
    return (extension_id, profile_name)


def _profile_file(vscode_target: VscodeTarget, file_name: str) -> str:
    """Return the path of a file of the targeted profile, relative to the VS Code user directory."""
    if not vscode_target.profile_directory:
        return file_name

    return f"{vscode_target.profile_directory}/{file_name}"


def _missing_asset_notes(label: str, plugin_imports: tuple[PluginImport, ...], locations: Locations) -> list[str]:
    """Return a note for every local asset something asks for that is not on this machine."""
    return [
        f"{label}: the local asset {asset_path} is not there, so it is built without it"
        for asset_path in missing_local_imports(plugin_imports, locations.adf_path(ASSETS_DIRECTORY))
    ]


def _harness_state(
    repository: Repository,
    harnesses: tuple[str, ...],
    locations: Locations,
    launcher_source: bytes,
    knowledge_files: tuple[KnowledgeFile, ...],
    python_command: str,
) -> DesiredState:
    """Build what the packs, the standalone skills and the user's knowledge leave for the given harnesses."""
    files: dict[tuple[str, str], bytes] = {(ROOT_ADF, LAUNCHER_PATH): launcher_source}
    for relative_path, content in build_runtime_artifacts(repository).items():
        files[(ROOT_ADF, f"{RUNTIME_PACKS_DIRECTORY}/{relative_path}")] = content

    files[(ROOT_ADF, HARNESS_FACTS_PATH)] = _harness_facts_file(repository, harnesses, locations)

    json_keys: list[JsonKey] = []
    json_list_items: list[JsonListItem] = []
    registrations: list[Registration] = []
    text_blocks: list[TextBlock] = []
    notes: list[str] = []
    for harness in harnesses:
        generation_result = build_artifacts(
            repository,
            harness,
            launcher_prefix(locations, python_command),
            distribution_root(locations),
            python_command,
        )
        notes.extend(generation_result.notes)
        root_key = _HARNESS_ROOTS[harness]
        for relative_path, content in generation_result.artifacts.items():
            if not relative_path.startswith(_MARKETPLACE_PREFIX):
                files[(root_key, relative_path)] = content
            elif repository.packs:
                files[(ROOT_ADF, f"{DIST_DIRECTORY}/{harness}/{relative_path}")] = content

        harness_blocks = [
            text_block
            for text_block in (
                (_rules_block(harness, generation_result.artifacts, locations) if repository.packs else None),
                _knowledge_block(harness, knowledge_files, locations),
            )
            if text_block is not None
        ]
        text_blocks.extend(harness_blocks)
        if not repository.packs:
            continue

        marketplace_directory = locations.adf_path(f"{DIST_DIRECTORY}/{harness}/{_MARKETPLACE_DIRECTORY}")
        if harness == CLAUDE_DIALECT.harness:
            registrations.append(
                Registration(REGISTRATION_CLAUDE_MARKETPLACE, MARKETPLACE_NAME, str(marketplace_directory))
            )
            json_keys.extend(_claude_plugin_key(pack) for pack in packs_of(repository, harness))
        elif harness == CODEX_DIALECT.harness:
            registrations.append(
                Registration(REGISTRATION_CODEX_MARKETPLACE, MARKETPLACE_NAME, str(marketplace_directory))
            )
            for pack in packs_of(repository, harness):
                manifest_path = f"{_MARKETPLACE_PREFIX}plugins/{pack.name}/.codex-plugin/plugin.json"
                version = json.loads(generation_result.artifacts[manifest_path])["version"]
                registrations.append(Registration(REGISTRATION_CODEX_PLUGIN, plugin_selector(pack.name), version))
                json_list_items.extend(
                    _codex_hook_item(pack, hook, locations, python_command) for hook in hooks_of(harness, pack)
                )
        elif harness == ANTIGRAVITY_DIALECT.harness:
            adapter_source = Path(__file__).with_name("launchers") / "adf_antigravity_hook.py"
            files[(ROOT_ADF, _ANTIGRAVITY_HOOK_ADAPTER)] = adapter_source.read_bytes()
            antigravity_hook_keys = [
                _antigravity_hook_key(pack, hook, locations, python_command)
                for pack in packs_of(repository, harness)
                for hook in hooks_of(harness, pack)
            ]
            json_keys.extend(antigravity_hook_keys)
            if any(hook_key.value.get(event) for hook_key in antigravity_hook_keys for event in _TOOL_EVENTS):
                json_keys.append(_antigravity_context_key(locations, python_command))

    return DesiredState(
        files=files,
        json_keys=tuple(json_keys),
        json_list_items=tuple(json_list_items),
        registrations=tuple(registrations),
        notes=tuple(notes),
        text_blocks=tuple(text_blocks),
    )


def _rules_block(harness: str, artifacts: dict[str, bytes], locations: Locations) -> TextBlock | None:
    """Return the block that makes every session of a harness read the rules of the installed packs.

    Claude Code imports files from its instruction file, so the block lists the
    generated rule files. Codex and Muse read their instruction file as it is,
    so the block carries the rules themselves. Without rules there is no block.
    """
    rule_paths = sorted(relative_path for relative_path in artifacts if _is_rule_path(relative_path))
    if not rule_paths:
        return None

    block_lines = [_RULES_BLOCK_NOTICE]
    for rule_path in rule_paths:
        if harness == CLAUDE_DIALECT.harness:
            installed_path = locations.adf_path(f"{DIST_DIRECTORY}/{harness}/{rule_path}")
            block_lines.append(_CLAUDE_IMPORT_PREFIX + _home_relative_path(locations, installed_path))
        else:
            block_lines.extend(("", artifacts[rule_path].decode("utf-8").strip("\n")))

    return TextBlock(
        root_key=_HARNESS_ROOTS[harness],
        file_path=_INSTRUCTION_FILES[harness],
        name=_RULES_BLOCK_NAME,
        content="\n".join(block_lines),
    )


def _knowledge_block(
    harness: str,
    knowledge_files: tuple[KnowledgeFile, ...],
    locations: Locations,
) -> TextBlock | None:
    """Return the block that makes every session of a harness read the knowledge the user keeps.

    Claude Code imports the user's files, so what they say can change without
    another deploy. Every other harness gets the text of the files that always
    apply, so a change reaches it with the next deploy, and only a line that
    points to a file a session reads on demand. Without knowledge there is no
    block.

    Codex warns at the start of every session once its instruction file,
    together with the project's, outgrows project_doc_max_bytes, and the
    rules of the packs already take much of that room; the index of lessons
    is the part a session can do without until its work needs it. Claude
    Code keeps importing every file: the limit is Codex's own, and the
    size of Claude Code's instructions is bounded differently.
    """
    if not knowledge_files:
        return None

    block_lines = [_KNOWLEDGE_BLOCK_NOTICE]
    for knowledge_file in knowledge_files:
        knowledge_path = _home_relative_path(locations, locations.adf_path(knowledge_file.relative_path))
        if harness == CLAUDE_DIALECT.harness:
            block_lines.append(_CLAUDE_IMPORT_PREFIX + knowledge_path)
        elif knowledge_file.can_be_read_on_demand:
            block_lines.extend(("", _ON_DEMAND_KNOWLEDGE_FORMAT.format(path=knowledge_path)))
        else:
            block_lines.extend(("", knowledge_file.text))

    return TextBlock(
        root_key=_HARNESS_ROOTS[harness],
        file_path=_INSTRUCTION_FILES[harness],
        name=_KNOWLEDGE_BLOCK_NAME,
        content="\n".join(block_lines),
    )


def _knowledge_only_blocks(
    harnesses: tuple[str, ...],
    knowledge_files: tuple[KnowledgeFile, ...],
    locations: Locations,
) -> tuple[TextBlock, ...]:
    """Return the knowledge block of every selected harness that gets only the user's knowledge.

    Such a harness gets the block whether or not packs are selected, since
    no pack ever reaches it. It gets what Codex gets: the text of the files
    that always apply, and a line that points to the index of lessons.
    """
    knowledge_blocks = (
        _knowledge_block(harness, knowledge_files, locations)
        for harness in harnesses
        if harness in KNOWLEDGE_ONLY_HARNESSES
    )
    return tuple(knowledge_block for knowledge_block in knowledge_blocks if knowledge_block is not None)


def _is_rule_path(relative_path: str) -> bool:
    """Return whether a generated artifact is a rule file of a pack."""
    path_parts = relative_path.split("/")
    return (
        len(path_parts) == _RULE_PATH_PART_COUNT and
        path_parts[0] == _MARKETPLACE_DIRECTORY and
        path_parts[3] == RULES_DIRECTORY and
        path_parts[4].endswith(".md")
    )


def _home_relative_path(locations: Locations, path: Path) -> str:
    """Return a path with a tilde for the user home when it lies below it, as an import line takes it."""
    if locations.user_home in path.parents:
        return "~/" + path.relative_to(locations.user_home).as_posix()

    return path.as_posix()


def _harness_facts_file(repository: Repository, harnesses: tuple[str, ...], locations: Locations) -> bytes:
    """Return the file through which the launcher learns the facts about the installed harnesses.

    A directory that the sources name relative to the harness's own directory
    is written as the absolute path it has on this machine: the launcher has
    no knowledge of where a harness keeps its files. A wildcard in such a
    path is left for the script that reads it.
    """
    installed_facts: dict[str, Any] = {}
    for harness in sorted(harnesses):
        if harness not in repository.harness_facts:
            continue

        harness_facts = json.loads(json.dumps(repository.harness_facts[harness]))
        session_facts = harness_facts.get(FACTS_SESSION)
        if isinstance(session_facts, dict) and session_facts.get(FACTS_RECORDS_DIRECTORY):
            records_directory = locations.path_of(_HARNESS_ROOTS[harness], session_facts[FACTS_RECORDS_DIRECTORY])
            session_facts[FACTS_RECORDS_DIRECTORY] = records_directory.as_posix()

        memory_facts = harness_facts.get(FACTS_MEMORY)
        if isinstance(memory_facts, dict) and memory_facts.get(FACTS_MEMORY_DIRECTORIES):
            memory_facts[FACTS_MEMORY_DIRECTORIES] = [
                locations.path_of(_HARNESS_ROOTS[harness], memory_directory).as_posix()
                for memory_directory in memory_facts[FACTS_MEMORY_DIRECTORIES]
            ]

        installed_facts[harness] = harness_facts

    return (json.dumps({"harnesses": installed_facts}, indent=2) + "\n").encode("utf-8")


def plugin_selector(pack_name: str) -> str:
    """Return the name a harness knows a generated plugin by."""
    return f"{pack_name}@{MARKETPLACE_NAME}"


def launcher_command(
    locations: Locations,
    pack_name: str,
    script_path: str,
    python_command: str = DEFAULT_PYTHON_COMMAND,
) -> str:
    """Return the command line that runs a pack script through the launcher.

    The launcher is addressed through the home variable when it lies below
    the user home, so that the command text is the same on every machine and
    for every user. Both the POSIX shells and the shell Codex uses on Windows
    expand that variable; neither expands a tilde or the Windows-style
    percent variables reliably.
    """
    return f"{launcher_prefix(locations, python_command)} {pack_name} {script_path}"


def launcher_prefix(locations: Locations, python_command: str = DEFAULT_PYTHON_COMMAND) -> str:
    """Return the start of every launcher command line: the interpreter and the launcher."""
    return f'{python_command} "{_portable_path(locations, locations.adf_path(LAUNCHER_PATH))}"'


def _runtime_facts_file(python_command: str) -> bytes:
    """Return the file that tells code outside the launcher how to start Python on this machine."""
    return (json.dumps({RUNTIME_PYTHON_KEY: python_command}, indent=2) + "\n").encode("utf-8")


def distribution_root(locations: Locations) -> str:
    """Return the directory the generated plugins are installed below, as texts name it."""
    return _portable_path(locations, locations.adf_path(DIST_DIRECTORY))


def _portable_path(locations: Locations, path: Path) -> str:
    """Return a path through the home variable when it lies below the user home.

    The text is then the same on every machine and for every user.
    """
    if locations.user_home in path.parents:
        return "$HOME/" + path.relative_to(locations.user_home).as_posix()

    return path.as_posix()


def _claude_plugin_key(pack: Pack) -> JsonKey:
    """Return the settings key that enables a generated plugin in Claude Code."""
    return JsonKey(
        root_key=ROOT_CLAUDE,
        file_path=_CLAUDE_SETTINGS_FILE,
        key_path=(_CLAUDE_ENABLED_PLUGINS_KEY, plugin_selector(pack.name)),
        value=True,
    )


def _codex_hook_item(pack: Pack, hook: HookDefinition, locations: Locations, python_command: str) -> JsonListItem:
    """Return the user-level Codex hook group for one neutral hook.

    Codex ties its trust of a hook to the command text, the timeout, the
    matcher and the position in the list. Everything but the position is
    fixed here, and the script itself is reached through the launcher, so
    updating a pack never asks the user to approve the hook again.
    """
    # Codex clamps SessionEnd to three seconds and emits a warning for larger values.
    timeout_seconds = (
        _CODEX_SESSION_END_TIMEOUT_SECONDS
        if hook.event == "session-end"
        else _CODEX_HOOK_TIMEOUT_SECONDS
    )
    handler = {
        "type": "command",
        "command": launcher_command(locations, pack.name, hook.script, python_command),
        "timeout": timeout_seconds,
    }
    return JsonListItem(
        root_key=ROOT_CODEX,
        file_path=_CODEX_HOOKS_FILE,
        list_path=("hooks", HOOK_EVENTS[hook.event]),
        item=hook_group_of(CODEX_DIALECT.harness, hook, handler),
    )


def _antigravity_hook_key(pack: Pack, hook: HookDefinition, locations: Locations, python_command: str) -> JsonKey:
    """Own one Antigravity hook group so independent user groups can coexist."""
    adapter_path = locations.adf_path(_ANTIGRAVITY_HOOK_ADAPTER).as_posix()
    command = f'{python_command} "{adapter_path}" {pack.name} {hook.script}'
    if hook.server:
        command += f" {hook.server}"

    event = _ANTIGRAVITY_EVENT_NAMES.get(hook.event, HOOK_EVENTS[hook.event])
    handler = {"type": "command", "command": command, "timeout": 30}
    handlers = (
        [{"matcher": hook_matcher(ANTIGRAVITY_DIALECT.harness, hook), "hooks": [handler]}]
        if hook.event in ("before-tool", "after-tool")
        else [handler]
    )
    return JsonKey(
        root_key=ROOT_ANTIGRAVITY,
        file_path=_ANTIGRAVITY_HOOKS_FILE,
        key_path=(f"adf-{pack.name}-{hook.name}",),
        value={"enabled": True, event: handlers},
    )


def _antigravity_context_key(locations: Locations, python_command: str) -> JsonKey:
    """Own the Antigravity hook that delivers what tool hooks added before the next model call.

    Antigravity's tool hooks cannot add text the model reads, so the adapter keeps
    their added context and this hook hands it over before each model call.
    """
    adapter_path = locations.adf_path(_ANTIGRAVITY_HOOK_ADAPTER).as_posix()
    handler = {"type": "command", "command": f'{python_command} "{adapter_path}" --deliver-context', "timeout": 30}
    return JsonKey(
        root_key=ROOT_ANTIGRAVITY,
        file_path=_ANTIGRAVITY_HOOKS_FILE,
        key_path=(_ANTIGRAVITY_CONTEXT_HOOK,),
        value={"enabled": True, "PreInvocation": [handler]},
    )
