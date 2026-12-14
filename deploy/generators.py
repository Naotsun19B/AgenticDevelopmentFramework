"""Generate the artifacts each harness reads from the neutral sources.

Generation is a pure function of the sources: the result is a mapping from
relative path to file content, built in memory. Writing it, or comparing it
with what is already on disk, is a separate step, so a dry run never touches
the file system and the same input always yields the same output.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from frontmatters import FrontmatterValue, render_document
from harness_adapters import adapter_of
from imports import extension_imported_files
from packs import (
    COPIED_MANIFEST_FIELDS,
    HOOK_TOOL_MCP,
    HOOKS_FILE_PATH,
    REFERENCES_DIRECTORY,
    RULES_DIRECTORY,
    SCRIPTS_DIRECTORY,
    SKILL_FILE_NAME,
    HookDefinition,
    Pack,
    Repository,
    Skill,
    extension_files,
    extension_rule_paths,
    has_hook_event,
)
from placeholders import (
    ANTIGRAVITY_DIALECT,
    CLAUDE_DIALECT,
    CODEX_DIALECT,
    MUSE_DIALECT,
    DEFAULT_DISTRIBUTION_ROOT,
    DEFAULT_LAUNCHER_COMMAND,
    DIALECTS,
    Dialect,
    expand_document,
    expand_placeholders,
)
from python_commands import DEFAULT_PYTHON_COMMAND

# Name of the generated marketplace, in every harness.
MARKETPLACE_NAME: Final = "adf"

# The local analytics runtime can be installed without a harness or an ADE.
USAGE_ANALYTICS_PACK: Final = "usage-analytics"

# Shared modules, relative to the packs folder, that a pack's script hooks import from "../core/". A plugin
# carries only a pack's scripts, so the runtime copy of the pack puts these files in its "core" folder. A
# module of another pack is copied too, so that the pack works when it is installed alone.
_RUNTIME_CORE_MODULES: Final = {
    "code-style": (
        "code-style/core/path-globs.ts",
        "code-style/core/rule-files.ts",
        "code-style/core/rule-parts.ts",
        "code-style/core/style-findings.ts",
        "code-style/core/patch-files.ts",
    ),
    "lightweight-router": (
        "lightweight-router/core/turn-ending.ts",
        "lightweight-router/core/session-status.ts",
        "lightweight-router/core/guard-settings.ts",
        "lightweight-router/core/closing-classifier.ts",
        "lightweight-router/core/closing-prompt.ts",
        "lightweight-router/core/local-classifier.ts",
        "command-buttons/core/command-lines.ts",
    ),
    "question-assist": ("question-assist/core/question-lint.ts",),
}

# Harnesses the tool can generate for.
SUPPORTED_HARNESSES: Final = tuple(DIALECTS)

# Harness event name for each neutral hook event (the same in every harness that has the event).
HOOK_EVENTS: Final = {
    "before-tool": "PreToolUse",
    "after-tool": "PostToolUse",
    "session-start": "SessionStart",
    "session-end": "SessionEnd",
    "prompt-submit": "UserPromptSubmit",
    "stop": "Stop",
    "turn-failure": "StopFailure",
    "subagent-start": "SubagentStart",
}

# Tool matcher of each harness for each neutral kind of tool that names fixed tools. A harness that
# lacks a kind runs no hook before or after such a tool, so a hook limited to that kind is left out
# for it. Codex has a question tool only in its planning mode, and no hook was seen to run for it.
# The subagent kind is the tool that brings a subagent's report back to the agent that started it:
# Codex returns reports from waiting for subagents, under a name that may carry the tool's namespace
# in front ("multi_agent_v1wait_agent"), so its matcher only anchors the end.
HOOK_TOOL_MATCHERS: Final = {
    CLAUDE_DIALECT.harness: {
        "shell": "Bash",
        "edit": "Edit|Write|NotebookEdit",
        "question": "AskUserQuestion",
        "subagent": "Agent",
    },
    CODEX_DIALECT.harness: {"shell": "Bash", "edit": "apply_patch", "subagent": "wait_agent$"},
    ANTIGRAVITY_DIALECT.harness: {
        "shell": "^run_command$",
        "edit": "^(edit_file|write_file|apply_patch)$",
        "question": "^ask_question$",
        "subagent": "^invoke_subagent$",
    },
    # Muse has no hook registration a deploy can write, so no hook runs there.
    MUSE_DIALECT.harness: {},
}

# Suffix of the directory a new generation is written to before it replaces the old one.
_STAGING_SUFFIX: Final = ".staging"

# Suffix of the directory that keeps the previous generation.
_PREVIOUS_SUFFIX: Final = ".previous"

# Length of the content hash appended to a pack version.
_HASH_LENGTH: Final = 12


@dataclass(frozen=True)
class GenerationResult:
    """The artifacts for one harness and what was lost on the way."""

    # File contents keyed by path relative to the harness output directory, with forward slashes.
    artifacts: dict[str, bytes]

    # Neutral attributes the harness has no counterpart for, one sentence each.
    notes: tuple[str, ...]


@dataclass(frozen=True)
class Difference:
    """How generated artifacts differ from a directory on disk."""

    # Paths that exist only in the generated artifacts.
    added: tuple[str, ...]

    # Paths whose content differs.
    changed: tuple[str, ...]

    # Paths that exist only on disk.
    removed: tuple[str, ...]


def build_artifacts(
    repository: Repository,
    harness: str,
    launcher_command: str = DEFAULT_LAUNCHER_COMMAND,
    distribution_root: str = DEFAULT_DISTRIBUTION_ROOT,
    python_command: str = DEFAULT_PYTHON_COMMAND,
) -> GenerationResult:
    """Generate every artifact for one harness in memory.

    The launcher command is what texts use to run a pack script, and the
    distribution root is where they find a reference document. Both only
    differ from the default when the user data area is not at its usual place.
    The Python command starts the scripts a harness extension's own hooks name;
    it differs from the default on a machine where Python is not "python".
    """
    if harness not in DIALECTS:
        raise ValueError(f"unsupported harness: {harness}")

    dialect = dataclasses.replace(
        DIALECTS[harness],
        launcher_command=launcher_command,
        distribution_root=distribution_root,
        python_command=python_command,
    )
    return adapter_of(harness).build(repository, dialect)


def build_runtime_artifacts(
    repository: Repository, only_pack: str | None = None,
) -> dict[str, bytes]:
    """Generate the harness-independent copy of every pack's scripts, keyed by "<pack>/<path>".

    This copy is what the launcher runs. It belongs to no harness, so a hook
    registered outside a plugin keeps working whatever a harness does with its
    own copy of the plugin.
    """
    runtime_artifacts: dict[str, bytes] = {}
    for pack in repository.packs:
        if only_pack is not None and pack.name != only_pack:
            continue
        for relative_path, content in support_files(pack, bundled_hooks_dialect=None).items():
            runtime_artifacts[f"{pack.name}/{relative_path}"] = content

        for module_path in _RUNTIME_CORE_MODULES.get(pack.name, ()):
            source = repository.root / "plugins" / module_path
            if source.is_file():
                runtime_artifacts[f"{pack.name}/core/{source.name}"] = source.read_bytes()

        if pack.name == USAGE_ANALYTICS_PACK:
            for harness in SUPPORTED_HARNESSES:
                adapter = repository.root / "harnesses" / harness / "core" / pack.name / "usage_adapter.py"
                if adapter.is_file():
                    destination = f"{pack.name}/scripts/adapters/{harness}.py"
                    runtime_artifacts[destination] = adapter.read_bytes()

    return runtime_artifacts


def compare_with_directory(artifacts: dict[str, bytes], directory: Path) -> Difference:
    """Compare generated artifacts with the files under a directory."""
    existing_paths: set[str] = set()
    if directory.is_dir():
        existing_paths = {
            file_path.relative_to(directory).as_posix()
            for file_path in directory.rglob("*")
            if file_path.is_file()
        }

    changed_paths = tuple(
        sorted(
            relative_path
            for relative_path in existing_paths & set(artifacts)
            if (directory / relative_path).read_bytes() != artifacts[relative_path]
        )
    )
    return Difference(
        added=tuple(sorted(set(artifacts) - existing_paths)),
        changed=changed_paths,
        removed=tuple(sorted(existing_paths - set(artifacts))),
    )


def write_artifacts(artifacts: dict[str, bytes], directory: Path) -> None:
    """Replace a directory with the generated artifacts, keeping one previous generation.

    The new generation is written beside the target first and swapped in only
    when it is complete, so a failure while writing leaves the current one intact.
    """
    staging_directory = directory.with_name(directory.name + _STAGING_SUFFIX)
    previous_directory = directory.with_name(directory.name + _PREVIOUS_SUFFIX)
    if staging_directory.exists():
        shutil.rmtree(staging_directory)

    for relative_path, content in artifacts.items():
        file_path = staging_directory / relative_path
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_path.write_bytes(content)

    staging_directory.mkdir(parents=True, exist_ok=True)
    if directory.exists():
        if previous_directory.exists():
            shutil.rmtree(previous_directory)

        directory.rename(previous_directory)

    staging_directory.rename(directory)


def encode_text(text: str) -> bytes:
    """Encode generated text as UTF-8 with LF line endings."""
    return text.replace("\r\n", "\n").encode("utf-8")


def encode_json(content: dict[str, Any]) -> bytes:
    """Encode a generated JSON document."""
    return encode_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n")


def hashed_version(pack: Pack, pack_artifacts: dict[str, bytes], added_manifest_fields: dict[str, Any]) -> str:
    """Return the pack version with a hash of the generated content appended.

    Harnesses cache a plugin by its version, so the version must change
    whenever the content does, without anyone having to remember to raise it.
    The manifest fields an overlay adds are content too.
    """
    content_hash = hashlib.sha256()
    for relative_path in sorted(pack_artifacts):
        content_hash.update(relative_path.encode("utf-8"))
        content_hash.update(b"\0")
        content_hash.update(pack_artifacts[relative_path])
        content_hash.update(b"\0")

    # Hashed only when present, so a pack without such fields keeps the version it had.
    if added_manifest_fields:
        content_hash.update(json.dumps(added_manifest_fields, ensure_ascii=False, sort_keys=True).encode("utf-8"))

    base_version = str(pack.manifest.get("version", "0.0.0"))
    return f"{base_version}+{MARKETPLACE_NAME}.{content_hash.hexdigest()[:_HASH_LENGTH]}"


def overlay_frontmatter(
    repository: Repository,
    harness: str,
    owner_name: str,
    section_name: str,
    member_name: str,
) -> dict[str, str]:
    """Return the frontmatter fields a harness overlay adds to a skill or role."""
    overlay = repository.overlays.get(harness, {}).get(owner_name, {})
    return dict(overlay.get(section_name, {}).get(member_name, {}).get("frontmatter", {}))


def generate_skill_files(
    skill: Skill,
    dialect: Dialect,
    frontmatter: dict[str, FrontmatterValue],
    output_prefix: str,
) -> dict[str, bytes]:
    """Generate the files of one skill under an output prefix.

    SKILL.md gets the given frontmatter. Placeholders are expanded in every
    Markdown file; all other files are copied byte for byte.
    """
    skill_files: dict[str, bytes] = {}
    for file_path in sorted(skill.directory.rglob("*")):
        if not file_path.is_file() or "__pycache__" in file_path.parts:
            continue

        relative_path = file_path.relative_to(skill.directory).as_posix()
        output_path = f"{output_prefix}/{relative_path}"
        if relative_path == SKILL_FILE_NAME:
            expanded_body = expand_document(skill.skill_document.body, dialect)
            skill_files[output_path] = encode_text(render_document(frontmatter, expanded_body))
        elif file_path.suffix == ".md":
            skill_files[output_path] = encode_text(expand_placeholders(file_path.read_text(encoding="utf-8"), dialect))
        else:
            skill_files[output_path] = file_path.read_bytes()

    return skill_files


def generate_reference_files(pack: Pack, dialect: Dialect) -> dict[str, bytes]:
    """Generate the documents several skills and roles of a pack read.

    They are written for one harness like a skill is: placeholders are
    expanded in every Markdown file, and all other files are copied byte for byte.
    """
    reference_files: dict[str, bytes] = {}
    references_directory = pack.directory / REFERENCES_DIRECTORY
    if not references_directory.is_dir():
        return reference_files

    for file_path in sorted(references_directory.rglob("*")):
        if not file_path.is_file():
            continue

        output_path = file_path.relative_to(pack.directory).as_posix()
        if file_path.suffix == ".md":
            document_text = file_path.read_text(encoding="utf-8")
            reference_files[output_path] = encode_text(expand_document(document_text, dialect))
        else:
            reference_files[output_path] = file_path.read_bytes()

    return reference_files


def generate_rule_files(repository: Repository, pack: Pack, dialect: Dialect) -> dict[str, bytes]:
    """Generate the rules a pack wants every session to read, written for one harness.

    The files are what an instruction file of the harness imports or quotes. Only the
    Markdown files directly below the rules directory count. The rules the harness's
    extension adds for the pack are generated beside the pack's own and expanded the
    same way, so that they name skills as that harness does; the validators keep
    their names apart from the pack's.
    """
    rule_paths = [
        *sorted((pack.directory / RULES_DIRECTORY).glob("*.md")),
        *extension_rule_paths(repository, dialect.harness, pack.name),
    ]
    return {
        f"{RULES_DIRECTORY}/{rule_path.name}": encode_text(
            expand_document(rule_path.read_text(encoding="utf-8"), dialect)
        )
        for rule_path in rule_paths
    }


def hooks_of(harness: str, pack: Pack) -> tuple[HookDefinition, ...]:
    """Return the hooks of a pack that a harness can run, in file order.

    A hook on an event the harness lacks, or limited to a kind of tool the
    harness has no matcher for, is left out.
    """
    return tuple(hook for hook in pack.hooks if has_hook_event(harness, hook) and _has_matcher(harness, hook))


def _has_matcher(harness: str, hook: HookDefinition) -> bool:
    """Return whether a harness can limit a hook to the kind of tool the hook names."""
    return (not hook.tool) or hook.tool == HOOK_TOOL_MCP or hook.tool in HOOK_TOOL_MATCHERS[harness]


def left_out_hooks_note(harness: str, pack: Pack) -> str | None:
    """Return the note about the hooks of a pack that a harness cannot run, or None when it runs them all."""
    # A hook written for other harnesses only is left out on purpose, so it is not worth a note.
    without_event = [
        hook.name
        for hook in pack.hooks
        if (not hook.harnesses or harness in hook.harnesses) and not has_hook_event(harness, hook)
    ]
    without_matcher = [
        hook.name for hook in pack.hooks if has_hook_event(harness, hook) and not _has_matcher(harness, hook)
    ]
    reasons = []
    if without_event:
        reasons.append(f"hooks {without_event} are left out; the harness has no such event")

    if without_matcher:
        reasons.append(f"hooks {without_matcher} are left out; the harness has no such kind of tool")

    return (f"{harness}: pack {pack.name}: {'; '.join(reasons)}" if reasons else None)


def hook_matcher(harness: str, hook: HookDefinition) -> str:
    """Return the tool matcher of a harness for a neutral hook, or an empty string for every tool."""
    if hook.tool == HOOK_TOOL_MCP:
        return adapter_of(harness).mcp_tool_matcher(hook.server)

    return (HOOK_TOOL_MATCHERS[harness][hook.tool] if hook.tool else "")


def hook_group_of(harness: str, hook: HookDefinition, handler: dict[str, Any]) -> dict[str, Any]:
    """Return the entry a harness lists under a hook event: the handler and, if any, its tool matcher."""
    matcher = hook_matcher(harness, hook)
    return ({"matcher": matcher, "hooks": [handler]} if matcher else {"hooks": [handler]})


def support_files(pack: Pack, bundled_hooks_dialect: Dialect | None) -> dict[str, bytes]:
    """Generate the files a pack ships besides skills and roles: its scripts and, if asked, its hooks.

    The hook definitions are bundled into the plugin only for a harness where
    that is safe; the dialect of that harness is then given. The scripts are
    always shipped, because skills may run them.

    A bundled hook runs its script through the launcher, like a hook that is
    registered outside a plugin, so that the script is handed the same facts
    about the harnesses whichever harness started it.
    """
    pack_support_files: dict[str, bytes] = {}
    scripts_directory = pack.directory / SCRIPTS_DIRECTORY
    if scripts_directory.is_dir():
        for file_path in sorted(scripts_directory.rglob("*")):
            if file_path.is_file() and "__pycache__" not in file_path.parts:
                pack_support_files[file_path.relative_to(pack.directory).as_posix()] = file_path.read_bytes()

    if not pack.hooks or bundled_hooks_dialect is None:
        return pack_support_files

    hook_groups: dict[str, list[dict[str, Any]]] = {}
    for hook in hooks_of(bundled_hooks_dialect.harness, pack):
        handler = {
            "type": "command",
            "command": f"{bundled_hooks_dialect.launcher_command} {pack.name} {hook.script}",
        }
        hook_group = hook_group_of(bundled_hooks_dialect.harness, hook, handler)
        hook_groups.setdefault(HOOK_EVENTS[hook.event], []).append(hook_group)

    pack_support_files[HOOKS_FILE_PATH] = encode_json({"hooks": hook_groups})
    return pack_support_files


def harness_files(repository: Repository, harness: str, pack_name: str) -> dict[str, bytes]:
    """Return what one harness adds to a pack: the extension's own files, then what it takes from elsewhere."""
    pack_harness_files = extension_files(repository, harness, pack_name)
    pack_harness_files.update(extension_imported_files(repository, harness, pack_name))
    return pack_harness_files


def one_line(value: FrontmatterValue | None) -> str:
    """Return a frontmatter value as one line, with its runs of white space joined by single spaces."""
    return " ".join(str(value or "").split())


def harness_manifest(pack: Pack, version: str, added_manifest_fields: dict[str, Any]) -> dict[str, Any]:
    """Return the manifest of a pack for one harness: the shared fields, then what its overlay adds."""
    manifest: dict[str, Any] = {"name": pack.name, "version": version}
    for field_name in COPIED_MANIFEST_FIELDS:
        if field_name in pack.manifest:
            manifest[field_name] = pack.manifest[field_name]

    manifest.update(added_manifest_fields)
    return manifest
