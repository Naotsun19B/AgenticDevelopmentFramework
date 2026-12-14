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
from imports import extension_imported_files
from packs import (
    COPIED_MANIFEST_FIELDS,
    EXTENSION_NAMESPACE,
    HOOK_TOOL_MCP,
    HOOKS_FILE_PATH,
    REFERENCES_DIRECTORY,
    RULES_DIRECTORY,
    SCRIPTS_DIRECTORY,
    SKILL_FILE_NAME,
    STANDALONE_OVERLAY_NAME,
    HookDefinition,
    Pack,
    Repository,
    RepositoryError,
    Role,
    Skill,
    extension_files,
    extension_rule_paths,
    overlay_manifest,
    overlay_rule_paths,
    has_hook_event,
    packs_of,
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

# Description of the generated marketplace.
_MARKETPLACE_DESCRIPTION: Final = "Feature packs generated from the Agentic Development Framework sources."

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

# Claude Code model for each neutral model tier.
_CLAUDE_MODELS: Final = {"high": "opus", "standard": "sonnet", "fast": "haiku"}

# Claude Code tools granted to a role whose access is read-only.
_CLAUDE_READ_ONLY_TOOLS: Final = "Read, Grep, Glob"

# Antigravity model for each neutral model tier.
_ANTIGRAVITY_MODELS: Final = {"high": "pro", "standard": "inherit", "fast": "flash"}

# Antigravity CLI has no standalone Glob/Grep tool, and omitting "tools" restricts a custom
# subagent to a small read-only default set. Read-only roles omit file-editing tools while
# keeping sandboxed run_command so directory listing, text search, and read-only queries work.
_ANTIGRAVITY_READ_ONLY_COMMAND_POLICY: Final = "sandbox"
_ANTIGRAVITY_READ_ONLY_TOOLS: Final = (
    "read_file",
    "run_command",
    "manage_task",
    "search_web",
    "send_message",
)

# Read-write roles declare editing, command execution, and subagent delegation explicitly so
# Antigravity does not fall back to the read-only default tool set.
_ANTIGRAVITY_READ_WRITE_COMMAND_POLICY: Final = "auto"
_ANTIGRAVITY_READ_WRITE_TOOLS: Final = (
    "read_file",
    "edit_file",
    "write_file",
    "run_command",
    "manage_task",
    "search_web",
    "send_message",
    "invoke_subagent",
)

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

# Tool matcher for the tools of the MCP servers whose names start with a given text (the same in
# Claude Code and Codex).
_MCP_TOOL_MATCHER: Final = "mcp__{server}.*"

# Suffix of the directory a new generation is written to before it replaces the old one.
_STAGING_SUFFIX: Final = ".staging"

# Suffix of the directory that keeps the previous generation.
_PREVIOUS_SUFFIX: Final = ".previous"

# Length of the content hash appended to a pack version.
_HASH_LENGTH: Final = 12

# Catalog of the Claude Code skills only the user can start, relative to the harness output directory.
# Such skills are left out of the skill listing a session carries, so a session reads this file when
# a request matches none of the listed skills, and recommends the matching command to the user.
USER_INVOKED_CATALOG_PATH: Final = "marketplace/user-invoked-skills.md"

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

# Directory of the Claude Code rules limited to some files, relative to the Claude Code home. Claude Code
# loads a rule there only once a session reads a file that matches its paths, so such a rule stays out
# of the instruction file. Each pack gets its own folder, apart from the rules the user keeps there.
SCOPED_RULES_DIRECTORY: Final = f"{RULES_DIRECTORY}/{MARKETPLACE_NAME}"

# Line below the frontmatter of a scoped rule, which tells a reader where the content comes from.
_SCOPED_RULE_NOTICE_FORMAT: Final = (
    "<!-- Rule of the {pack} pack, written by the deploy tool. Change the pack, not this file. -->"
)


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
    if harness == CLAUDE_DIALECT.harness:
        return _build_claude(repository, dialect)

    if harness == CODEX_DIALECT.harness:
        return _build_codex(repository, dialect)

    if harness == ANTIGRAVITY_DIALECT.harness:
        return _build_antigravity(repository, dialect)
    if harness == MUSE_DIALECT.harness:
        return _build_muse(repository, dialect)

    raise ValueError(f"unsupported harness: {harness}")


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
        for relative_path, content in _support_files(pack, bundled_hooks_dialect=None).items():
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


def _encode_text(text: str) -> bytes:
    """Encode generated text as UTF-8 with LF line endings."""
    return text.replace("\r\n", "\n").encode("utf-8")


def _encode_json(content: dict[str, Any]) -> bytes:
    """Encode a generated JSON document."""
    return _encode_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n")


def _hashed_version(pack: Pack, pack_artifacts: dict[str, bytes], added_manifest_fields: dict[str, Any]) -> str:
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


def _overlay_frontmatter(
    repository: Repository,
    harness: str,
    owner_name: str,
    section_name: str,
    member_name: str,
) -> dict[str, str]:
    """Return the frontmatter fields a harness overlay adds to a skill or role."""
    overlay = repository.overlays.get(harness, {}).get(owner_name, {})
    return dict(overlay.get(section_name, {}).get(member_name, {}).get("frontmatter", {}))


def _skill_files(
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
            skill_files[output_path] = _encode_text(render_document(frontmatter, expanded_body))
        elif file_path.suffix == ".md":
            skill_files[output_path] = _encode_text(expand_placeholders(file_path.read_text(encoding="utf-8"), dialect))
        else:
            skill_files[output_path] = file_path.read_bytes()

    return skill_files


def _reference_files(pack: Pack, dialect: Dialect) -> dict[str, bytes]:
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
            reference_files[output_path] = _encode_text(expand_document(document_text, dialect))
        else:
            reference_files[output_path] = file_path.read_bytes()

    return reference_files


def _rule_files(repository: Repository, pack: Pack, dialect: Dialect) -> dict[str, bytes]:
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
        f"{RULES_DIRECTORY}/{rule_path.name}": _encode_text(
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


def _left_out_hooks_note(harness: str, pack: Pack) -> str | None:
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
        if harness == ANTIGRAVITY_DIALECT.harness:
            return "^(call_mcp_tool|mcp_.*)$"

        return _MCP_TOOL_MATCHER.format(server=hook.server)

    return (HOOK_TOOL_MATCHERS[harness][hook.tool] if hook.tool else "")


def hook_group_of(harness: str, hook: HookDefinition, handler: dict[str, Any]) -> dict[str, Any]:
    """Return the entry a harness lists under a hook event: the handler and, if any, its tool matcher."""
    matcher = hook_matcher(harness, hook)
    return ({"matcher": matcher, "hooks": [handler]} if matcher else {"hooks": [handler]})


def _support_files(pack: Pack, bundled_hooks_dialect: Dialect | None) -> dict[str, bytes]:
    """Generate the files a pack ships besides skills and roles: its scripts and, if asked, its hooks.

    The hook definitions are bundled into the plugin only for a harness where
    that is safe; the dialect of that harness is then given. The scripts are
    always shipped, because skills may run them.

    A bundled hook runs its script through the launcher, like a hook that is
    registered outside a plugin, so that the script is handed the same facts
    about the harnesses whichever harness started it.
    """
    support_files: dict[str, bytes] = {}
    scripts_directory = pack.directory / SCRIPTS_DIRECTORY
    if scripts_directory.is_dir():
        for file_path in sorted(scripts_directory.rglob("*")):
            if file_path.is_file() and "__pycache__" not in file_path.parts:
                support_files[file_path.relative_to(pack.directory).as_posix()] = file_path.read_bytes()

    if not pack.hooks or bundled_hooks_dialect is None:
        return support_files

    hook_groups: dict[str, list[dict[str, Any]]] = {}
    for hook in hooks_of(bundled_hooks_dialect.harness, pack):
        handler = {
            "type": "command",
            "command": f"{bundled_hooks_dialect.launcher_command} {pack.name} {hook.script}",
        }
        hook_group = hook_group_of(bundled_hooks_dialect.harness, hook, handler)
        hook_groups.setdefault(HOOK_EVENTS[hook.event], []).append(hook_group)

    support_files[HOOKS_FILE_PATH] = _encode_json({"hooks": hook_groups})
    return support_files


def _harness_files(repository: Repository, harness: str, pack_name: str) -> dict[str, bytes]:
    """Return what one harness adds to a pack: the extension's own files, then what it takes from elsewhere."""
    harness_files = extension_files(repository, harness, pack_name)
    harness_files.update(extension_imported_files(repository, harness, pack_name))
    return harness_files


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

    return _encode_json(hooks_document)


def _merged_hooks_file(generated_content: bytes, extension_content: bytes) -> bytes:
    """Return the bundled hook file with what a harness extension adds beside the hook definitions.

    The hook definitions always come from the neutral sources. The extension's
    file contributes its other top-level keys, which is how a harness loads
    code of its own from the same file.
    """
    merged_document: dict[str, Any] = json.loads(extension_content)
    merged_document["hooks"] = json.loads(generated_content)["hooks"]
    return _encode_json(merged_document)


def _harness_manifest(pack: Pack, version: str, added_manifest_fields: dict[str, Any]) -> dict[str, Any]:
    """Return the manifest of a pack for one harness: the shared fields, then what its overlay adds."""
    manifest: dict[str, Any] = {"name": pack.name, "version": version}
    for field_name in COPIED_MANIFEST_FIELDS:
        if field_name in pack.manifest:
            manifest[field_name] = pack.manifest[field_name]

    manifest.update(added_manifest_fields)
    return manifest


def _build_claude(repository: Repository, dialect: Dialect) -> GenerationResult:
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
            frontmatter.update(_overlay_frontmatter(repository, harness, pack.name, "skills", skill.name))
            pack_artifacts.update(_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))
            if _is_user_invoked(frontmatter):
                user_invoked_skills.append((f"{pack.name}:{skill.name}", _one_line(frontmatter.get("description"))))

        for role in pack.roles:
            pack_artifacts[f"agents/{role.name}.md"] = _claude_role(repository, pack, role, dialect)

        pack_artifacts.update(_reference_files(pack, dialect))
        for rule_path, rule_content in _rule_files(repository, pack, dialect).items():
            rule_name = Path(rule_path).stem
            scoped_paths = overlay_rule_paths(repository, harness, pack.name, rule_name)
            if scoped_paths:
                scoped_rule_path = f"{SCOPED_RULES_DIRECTORY}/{pack.name}/{rule_name}.md"
                artifacts[scoped_rule_path] = _scoped_rule(pack.name, scoped_paths, rule_content)
            else:
                pack_artifacts[rule_path] = rule_content

        pack_artifacts.update(_support_files(pack, bundled_hooks_dialect=dialect))
        harness_files = _harness_files(repository, harness, pack.name)
        if HOOKS_FILE_PATH in harness_files:
            harness_files[HOOKS_FILE_PATH] = _with_python_command(
                harness_files[HOOKS_FILE_PATH],
                dialect.python_command,
            )

        if HOOKS_FILE_PATH in pack_artifacts and HOOKS_FILE_PATH in harness_files:
            harness_files[HOOKS_FILE_PATH] = _merged_hooks_file(
                pack_artifacts[HOOKS_FILE_PATH],
                harness_files[HOOKS_FILE_PATH],
            )

        pack_artifacts.update(harness_files)
        added_manifest_fields = overlay_manifest(repository, harness, pack.name)
        version = _hashed_version(pack, pack_artifacts, added_manifest_fields)
        manifest = _harness_manifest(pack, version, added_manifest_fields)
        pack_artifacts[".claude-plugin/plugin.json"] = _encode_json(manifest)
        for relative_path, content in pack_artifacts.items():
            artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

    artifacts["marketplace/.claude-plugin/marketplace.json"] = _encode_json(
        {
            "name": MARKETPLACE_NAME,
            "description": _MARKETPLACE_DESCRIPTION,
            "owner": {"name": MARKETPLACE_NAME},
            "plugins": [{"name": pack.name, "source": f"./plugins/{pack.name}"} for pack in harness_packs],
        }
    )
    for skill in repository.standalone_skills:
        frontmatter = dict(skill.skill_document.fields)
        frontmatter.update(_overlay_frontmatter(repository, harness, STANDALONE_OVERLAY_NAME, "skills", skill.name))
        artifacts.update(_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))
        if _is_user_invoked(frontmatter):
            user_invoked_skills.append((skill.name, _one_line(frontmatter.get("description"))))

    if user_invoked_skills:
        artifacts[USER_INVOKED_CATALOG_PATH] = _user_invoked_catalog(user_invoked_skills, dialect)

    return GenerationResult(artifacts=artifacts, notes=())


def _is_user_invoked(frontmatter: dict[str, FrontmatterValue]) -> bool:
    """Return whether a skill's frontmatter keeps Claude Code sessions from starting it."""
    return str(frontmatter.get(_DISABLE_MODEL_INVOCATION_FIELD, "")).lower() == _DISABLE_MODEL_INVOCATION_VALUE


def _one_line(value: FrontmatterValue | None) -> str:
    """Return a frontmatter value as one line, with its runs of white space joined by single spaces."""
    return " ".join(str(value or "").split())


def _user_invoked_catalog(user_invoked_skills: list[tuple[str, str]], dialect: Dialect) -> bytes:
    """Return the catalog of the skills only the user can start, one line each with its command.

    The command is written as the harness names the skill, the way a rule
    that recommends it would name it.
    """
    catalog_lines = [_USER_INVOKED_CATALOG_HEADER]
    for skill_reference, description in user_invoked_skills:
        command = expand_placeholders(f"{{{{adf:skill {skill_reference}}}}}", dialect)
        catalog_lines.append(f"- `{command}`: {description}")

    return _encode_text("\n".join(catalog_lines) + "\n")


def _scoped_rule(pack_name: str, scoped_paths: tuple[str, ...], rule_content: bytes) -> bytes:
    """Return a generated rule as a Claude Code rule that loads only with the files its paths match.

    Each pattern is written as a JSON string, which YAML reads as a quoted
    string, so that the braces and stars of a glob keep their meaning.
    """
    frontmatter_lines = ["---", "paths:", *(f"  - {json.dumps(path)}" for path in scoped_paths), "---"]
    rule_text = rule_content.decode("utf-8").strip("\n")
    notice = _SCOPED_RULE_NOTICE_FORMAT.format(pack=pack_name)
    return _encode_text("\n".join(frontmatter_lines) + f"\n\n{notice}\n\n{rule_text}\n")


def _claude_role(repository: Repository, pack: Pack, role: Role, dialect: Dialect) -> bytes:
    """Generate a Claude Code subagent definition from a neutral role."""
    role_fields = role.role_document.fields
    frontmatter: dict[str, FrontmatterValue] = {
        "name": role.name,
        "description": role_fields.get("description", ""),
    }
    if role_fields.get("access") == "read-only":
        frontmatter["tools"] = _CLAUDE_READ_ONLY_TOOLS

    model_tier = role_fields.get("model-tier")
    if isinstance(model_tier, str) and model_tier in _CLAUDE_MODELS:
        frontmatter["model"] = _CLAUDE_MODELS[model_tier]

    if "max-turns" in role_fields:
        frontmatter["maxTurns"] = role_fields["max-turns"]

    frontmatter.update(_overlay_frontmatter(repository, dialect.harness, pack.name, "roles", role.name))
    expanded_body = expand_document(role.role_document.body, dialect)
    return _encode_text(render_document(frontmatter, expanded_body))


def _build_codex(repository: Repository, dialect: Dialect) -> GenerationResult:
    """Generate a Codex marketplace, the custom agents and the standalone skills."""
    harness_packs = packs_of(repository, dialect.harness)
    artifacts: dict[str, bytes] = {}
    notes: list[str] = []
    for pack in harness_packs:
        pack_artifacts: dict[str, bytes] = {}
        for skill in pack.skills:
            # Codex namespaces a plugin's skills as "<plugin>:<skill>" by itself, so the name stays as it is.
            frontmatter = dict(skill.skill_document.fields)
            pack_artifacts.update(_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))

        for role in pack.roles:
            artifacts[f"agents/{pack.name}-{role.name}.toml"] = _codex_role(pack, role, dialect)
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
        pack_artifacts.update(_reference_files(pack, dialect))
        pack_artifacts.update(_rule_files(repository, pack, dialect))
        pack_artifacts.update(_support_files(pack, bundled_hooks_dialect=None))
        pack_artifacts.update(_harness_files(repository, dialect.harness, pack.name))
        added_manifest_fields = overlay_manifest(repository, dialect.harness, pack.name)
        version = _hashed_version(pack, pack_artifacts, added_manifest_fields)
        manifest = _harness_manifest(pack, version, added_manifest_fields)
        if pack.skills:
            manifest["skills"] = "./skills/"

        registered_hooks = hooks_of(dialect.harness, pack)
        if registered_hooks:
            hook_names = [hook.name for hook in registered_hooks]
            notes.append(
                f"codex: pack {pack.name}: hooks {hook_names} are registered at user level, not bundled; "
                "Codex asks to trust each of them once"
            )

        left_out_note = _left_out_hooks_note(dialect.harness, pack)
        if left_out_note is not None:
            notes.append(left_out_note)

        pack_artifacts[".codex-plugin/plugin.json"] = _encode_json(manifest)
        for relative_path, content in pack_artifacts.items():
            artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

        if pack.manifest.get("extensions", {}).get(EXTENSION_NAMESPACE, {}).get("roles"):
            notes.append(f"codex: pack {pack.name}: roles are installed as custom agents outside the plugin")

    artifacts["marketplace/.agents/plugins/marketplace.json"] = _encode_json(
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
        artifacts.update(_skill_files(skill, dialect, frontmatter, f"skills/{skill.name}"))

    return GenerationResult(artifacts=artifacts, notes=tuple(notes))


def _codex_role(pack: Pack, role: Role, dialect: Dialect) -> bytes:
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
    return _encode_text("\n".join(lines) + "\n")


def _build_antigravity(repository: Repository, dialect: Dialect) -> GenerationResult:
    """Generate skills and agents in the Antigravity personal discovery layout."""
    artifacts: dict[str, bytes] = {}
    notes: list[str] = []
    for pack in packs_of(repository, dialect.harness):
        for skill in pack.skills:
            skill_name = dialect.pack_skill_format.format(pack=pack.name, skill=skill.name).removeprefix("/")
            frontmatter = {**skill.skill_document.fields, "name": skill_name}
            skill_artifacts = _skill_files(skill, dialect, frontmatter, f"config/skills/{skill_name}")
            if artifacts.keys() & skill_artifacts.keys():
                raise RepositoryError(f"antigravity: more than one skill generates {skill_name}")

            artifacts.update(skill_artifacts)

        for role in pack.roles:
            role_name = dialect.role_format.format(pack=pack.name, role=role.name)
            role_path = f"config/agents/{role_name}.md"
            if role_path in artifacts:
                raise RepositoryError(f"antigravity: more than one role generates {role_name}")

            artifacts[role_path] = _antigravity_role(role, role_name, dialect)
            if "max-turns" in role.role_document.fields:
                notes.append(f"antigravity: role {role_name}: max-turns has no counterpart")

        pack_documents = {**_reference_files(pack, dialect), **_rule_files(repository, pack, dialect)}
        for relative_path, content in pack_documents.items():
            artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

        left_out_note = _left_out_hooks_note(dialect.harness, pack)
        if left_out_note is not None:
            notes.append(left_out_note)

    for skill in repository.standalone_skills:
        frontmatter = dict(skill.skill_document.fields)
        skill_artifacts = _skill_files(skill, dialect, frontmatter, f"config/skills/{skill.name}")
        if artifacts.keys() & skill_artifacts.keys():
            raise RepositoryError(f"antigravity: standalone skill {skill.name} conflicts with a pack skill")

        artifacts.update(skill_artifacts)

    return GenerationResult(artifacts=artifacts, notes=tuple(notes))


def _antigravity_role(role: Role, role_name: str, dialect: Dialect) -> bytes:
    """Render an Antigravity markdown agent with explicit tools and command execution policy."""
    role_fields = role.role_document.fields
    is_read_only = (role_fields.get("access") == "read-only")
    command_policy = (
        _ANTIGRAVITY_READ_ONLY_COMMAND_POLICY
        if is_read_only
        else _ANTIGRAVITY_READ_WRITE_COMMAND_POLICY
    )
    allowed_tools = (
        _ANTIGRAVITY_READ_ONLY_TOOLS
        if is_read_only
        else _ANTIGRAVITY_READ_WRITE_TOOLS
    )
    model_name = _ANTIGRAVITY_MODELS.get(str(role_fields.get("model-tier")), "inherit")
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
    return _encode_text("\n".join(lines) + "\n")


# Directory of the Muse custom skills, relative to the Muse home directory. Muse
# lists the skills it finds there; a skill is one folder holding SKILL.md and skill.yaml.
_MUSE_CUSTOM_SKILLS_DIRECTORY: Final = "workspace/custom-skills"

# File that describes a Muse custom skill to the listing, beside its SKILL.md.
_MUSE_SKILL_DESCRIPTOR_FILE: Final = "skill.yaml"

# Category a generated Muse skill is listed under when its overlay names none.
_MUSE_DEFAULT_CATEGORY: Final = "Work and knowledge"


def _muse_skill_name(pack_name: str, skill_name: str) -> str:
    """Return the folder name of a generated Muse custom skill."""
    parts = [part.replace("-", "_").replace(".", "_") for part in (pack_name, skill_name) if part]
    return "adf_" + "_".join(parts)


def _muse_skill_files(
    repository: Repository,
    owner_name: str,
    pack_name: str,
    skill: Skill,
    dialect: Dialect,
) -> dict[str, bytes]:
    """Generate one Muse custom skill: SKILL.md without frontmatter, plus skill.yaml.

    Muse reads the instructions from SKILL.md as they are and the listing entry
    from skill.yaml, so the neutral frontmatter is split between the two: the
    description goes to the descriptor, and an overlay may set the title, the
    category and whether the skill is listed in every conversation.
    """
    overlay = _overlay_frontmatter(repository, dialect.harness, owner_name, "skills", skill.name)
    skill_name = _muse_skill_name(pack_name, skill.name)
    output_prefix = f"{_MUSE_CUSTOM_SKILLS_DIRECTORY}/{skill_name}"
    skill_files: dict[str, bytes] = {}
    for file_path in sorted(skill.directory.rglob("*")):
        if not file_path.is_file() or "__pycache__" in file_path.parts:
            continue

        relative_path = file_path.relative_to(skill.directory).as_posix()
        if relative_path == SKILL_FILE_NAME:
            continue

        if relative_path.split("/", 1)[0].casefold() == _MUSE_SKILL_DESCRIPTOR_FILE:
            origin = (
                f"pack '{pack_name}' skill '{skill.name}'"
                if pack_name
                else f"standalone skill '{skill.name}'"
            )
            raise RepositoryError(
                f"muse: {origin} carries a '{relative_path}' file, but "
                f"'{_MUSE_SKILL_DESCRIPTOR_FILE}' is generated from the skill frontmatter and the "
                "overlay; rename the bundled file so it is not overwritten"
            )

        if file_path.suffix == ".md":
            skill_files[f"{output_prefix}/{relative_path}"] = _encode_text(
                expand_placeholders(file_path.read_text(encoding="utf-8"), dialect)
            )
        else:
            skill_files[f"{output_prefix}/{relative_path}"] = file_path.read_bytes()

    notice = (
        f"<!-- Generated by the ADF deploy tool from "
        f"{'plugins/' + pack_name if pack_name else 'skills'}/skills/{skill.name}/SKILL.md. "
        f"Change the pack, not this file. -->\n\n"
    )
    skill_files[f"{output_prefix}/{SKILL_FILE_NAME}"] = _encode_text(
        notice + expand_document(skill.skill_document.body, dialect)
    )
    description = _one_line(skill.skill_document.fields.get("description"))
    title = str(overlay.get("title") or (f"{pack_name}: {skill.name}" if pack_name else skill.name))
    category = str(overlay.get("category") or _MUSE_DEFAULT_CATEGORY)
    should_include_in_prompt = str(overlay.get("include_in_prompt", "false")).lower() == "true"
    descriptor_lines = [
        f"name: {json.dumps(skill_name, ensure_ascii=False)}",
        f"title: {json.dumps(title, ensure_ascii=False)}",
        f"description: {json.dumps(description, ensure_ascii=False)}",
        f"category: {json.dumps(category, ensure_ascii=False)}",
        f"include_in_prompt: {'true' if should_include_in_prompt else 'false'}",
    ]
    skill_files[f"{output_prefix}/{_MUSE_SKILL_DESCRIPTOR_FILE}"] = _encode_text(
        "\n".join(descriptor_lines) + "\n"
    )
    return skill_files


def _muse_role(pack: Pack, role: Role, dialect: Dialect) -> bytes:
    """Generate the instruction text a Muse parent agent hands to a spawned subagent.

    Muse has no registry of named subagents, so the role is a file: the skill
    that needs it reads the file and passes its text as the subagent's task,
    together with the inputs the role names. The neutral attributes are kept
    at the top as guidance for that hand-off; read-only access is an
    instruction to the subagent, not a sandbox.
    """
    role_fields = role.role_document.fields
    header_lines = [
        f"<!-- Generated by the ADF deploy tool from plugins/{pack.name}/roles/{role.name}.md. "
        "Change the pack, not this file. -->",
        "",
        f"# Role: {pack.name}:{role.name}",
        "",
        str(role_fields.get("description", "")),
        "",
        "この役割は、親エージェントがサブエージェントを起動するときに、"
        "この文書の本文をそのままタスクとして渡して使う。",
    ]
    if role_fields.get("access") == "read-only":
        header_lines.append("アクセスは読み取り専用。ファイルを作成・編集・削除しないこと。")

    if role_fields.get("model-tier"):
        header_lines.append(f"モデル階層の目安: {role_fields['model-tier']}（起動側が選ぶ）。")

    if role_fields.get("max-turns"):
        header_lines.append(f"ターン数の目安: 最大 {role_fields['max-turns']}。")

    header_lines.append("")
    expanded_body = expand_document(role.role_document.body, dialect)
    return _encode_text("\n".join(header_lines) + "\n" + expanded_body)


def _build_muse(repository: Repository, dialect: Dialect) -> GenerationResult:
    """Generate Muse custom skills and the pack files they refer to.

    The skills land in the custom-skills directory Muse lists. Everything a
    skill refers to by path (references, rules, role texts, scripts) keeps
    the marketplace layout the other harnesses use, below dist/muse, so the
    neutral reference placeholder resolves the same way. There is no
    registration step: Muse picks the skills up from the directory, and
    nothing here can add a panel to the app.
    """
    harness = dialect.harness
    artifacts: dict[str, bytes] = {}
    notes: list[str] = [
        "muse: skills are installed as custom skills and picked up from the directory; "
        "there is no registration step and no way to add a panel to the app"
    ]
    # The folder name folds "-" and "." to "_", so different skills can land
    # in one folder (pack "a-b" skill "c" and pack "a" skill "b-c" both
    # become "adf_a_b_c"). Refuse instead of letting one overwrite the other.
    skill_origins: dict[str, str] = {}

    def add_skill(owner_name: str, pack_name: str, skill: Skill) -> None:
        """Generate one custom skill, refusing a folder another skill already took."""
        folder_name = _muse_skill_name(pack_name, skill.name)
        origin = (
            f"pack '{pack_name}' skill '{skill.name}'"
            if pack_name
            else f"standalone skill '{skill.name}'"
        )
        if folder_name in skill_origins:
            raise RepositoryError(
                f"muse: {skill_origins[folder_name]} and {origin} both generate the custom skill "
                f"'{folder_name}'; rename one of them"
            )

        skill_origins[folder_name] = origin
        artifacts.update(_muse_skill_files(repository, owner_name, pack_name, skill, dialect))

    for pack in packs_of(repository, harness):
        pack_artifacts: dict[str, bytes] = {}
        for skill in pack.skills:
            add_skill(pack.name, pack.name, skill)

        for role in pack.roles:
            pack_artifacts[f"agents/{role.name}.md"] = _muse_role(pack, role, dialect)
            if role.role_document.fields.get("access") == "read-only":
                notes.append(
                    f"muse: role {pack.name}/{role.name}: read-only access is an instruction "
                    "to the subagent, not a sandbox"
                )

        pack_artifacts.update(_reference_files(pack, dialect))
        pack_artifacts.update(_rule_files(repository, pack, dialect))
        pack_artifacts.update(_support_files(pack, bundled_hooks_dialect=None))
        pack_artifacts.update(_harness_files(repository, harness, pack.name))
        left_out_note = _left_out_hooks_note(harness, pack)
        if left_out_note is not None:
            notes.append(left_out_note)

        added_manifest_fields = overlay_manifest(repository, harness, pack.name)
        version = _hashed_version(pack, pack_artifacts, added_manifest_fields)
        pack_artifacts["pack.json"] = _encode_json(_harness_manifest(pack, version, added_manifest_fields))
        for relative_path, content in pack_artifacts.items():
            artifacts[f"marketplace/plugins/{pack.name}/{relative_path}"] = content

    for skill in repository.standalone_skills:
        add_skill(STANDALONE_OVERLAY_NAME, "", skill)

    # A pack that holds only hooks (and their scripts) is not generated for
    # Muse at all. Its hooks are still left out, so they are named here
    # instead of disappearing with the pack.
    generated_pack_names = {pack.name for pack in packs_of(repository, harness)}
    for pack in repository.packs:
        if pack.name in generated_pack_names:
            continue

        left_out_note = _left_out_hooks_note(harness, pack)
        if left_out_note is not None:
            notes.append(left_out_note)

    return GenerationResult(artifacts=artifacts, notes=tuple(notes))
