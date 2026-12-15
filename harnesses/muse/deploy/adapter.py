"""Deploy to Muse as a harness.

Muse lists the custom skills it finds in its workspace, so the skills are
written there by name and nothing is registered. Everything a skill refers to
by path keeps the marketplace layout the other harnesses use. The panels Muse
shows are a development environment's part and are deployed elsewhere.

The deploy core loads this module by its path; the deploy modules are on the
import path then, as they are for every deploy module.
"""

from __future__ import annotations

import json
from typing import Final

from generators import (
    GenerationResult,
    encode_json,
    encode_text,
    generate_reference_files,
    generate_rule_files,
    harness_files,
    harness_manifest,
    hashed_version,
    left_out_hooks_note,
    one_line,
    overlay_frontmatter,
    support_files,
)
from desired_states import DesiredState
from harness_adapters import HarnessContribution, HarnessRegistrar
from locations import Locations
from packs import (
    SKILL_FILE_NAME,
    STANDALONE_OVERLAY_NAME,
    Pack,
    Repository,
    RepositoryError,
    Role,
    Skill,
    overlay_manifest,
    packs_of,
)
from placeholders import Dialect, expand_document, expand_placeholders
from planners import Plan
from registrars import HarnessCommand

# Root key of the home directory a Muse agent works in. Its workspace, custom skills and instruction file
# all hang below this one directory.
_ROOT_KEY: Final = "muse"

# Environment variable that moves the Muse home. It is the tool's own: Muse does not read it, it only
# redirects a test deploy.
_ROOT_VARIABLE: Final = "ADF_MUSE_HOME"

# Muse keeps its workspace and instruction file directly below the home directory, so the root is the
# home directory itself.
_DEFAULT_ROOT_DIRECTORY: Final = "."

# Words that tie a text to Muse: its options widget and the folder of its custom skills.
_SPECIFIC_WORDS: Final = ("muse.create_options", "custom-skills")

# Muse: a custom skill is a folder under "~/workspace/custom-skills" whose name is
# snake_case, so a pack skill is generated as "adf_<pack>_<skill>". There is no
# registry of named subagents, so a role is named by the file that holds its
# instructions; the parent agent reads it and hands the text to a subagent it
# spawns. Asking the user goes through the options widget of the chat.
_DIALECT: Final = Dialect(
    harness="muse",
    arguments_text="スキル起動時に渡された引数",
    pack_skill_format="adf_{pack}_{skill}",
    standalone_skill_format="adf_{skill}",
    role_format="{distribution_root}/muse/marketplace/plugins/{pack}/agents/{role}.md",
    ask_text="選択肢UI（muse.create_options）",
    ask_note=(
        "## ユーザーへの質問について\n\n"
        "この文書の「選択肢UI（muse.create_options）」は、`muse.create_options` で選択肢を作り、"
        "返ってきた embed_token を質問文と一緒に返信へ入れて、ユーザーの回答を待つことを指す。"
        "選択肢はユーザーがそのまま送れる短い返信文にする。回答が得られるまで、質問の先の手順には進まない。\n"
    ),
    snake_case_skill_names=True,
)

# Instruction file Muse injects into every conversation, relative to its home directory.
_INSTRUCTION_FILE: Final = "AGENTS.md"

# Directory of the Muse custom skills, relative to the Muse home directory. Muse
# lists the skills it finds there; a skill is one folder holding SKILL.md and skill.yaml.
_CUSTOM_SKILLS_DIRECTORY: Final = "workspace/custom-skills"

# File that describes a Muse custom skill to the listing, beside its SKILL.md.
_SKILL_DESCRIPTOR_FILE: Final = "skill.yaml"

# Category a generated Muse skill is listed under when its overlay names none.
_DEFAULT_CATEGORY: Final = "Work and knowledge"

# Tool matcher for the tools of the MCP servers whose names start with a given text. Muse runs no
# hook, so it is never written anywhere; it only keeps the matcher defined for every harness.
_MCP_TOOL_MATCHER_FORMAT: Final = "mcp__{server}.*"


class MuseAdapter:
    """The part of a deploy that only Muse as a harness needs."""

    # Packs are built for Muse.
    has_packs: bool = True

    # The Muse home directory.
    root_key: str = _ROOT_KEY

    # Variable that moves the home directory.
    root_variable: str = _ROOT_VARIABLE

    # Home directory below the user home.
    default_root_directory: str = _DEFAULT_ROOT_DIRECTORY

    # Instruction file every conversation gets.
    instruction_file: str = _INSTRUCTION_FILE

    # Muse injects its instruction file as it is, without importing other files.
    can_import_files: bool = False

    # Whether to reference conditional rules from the instruction file.
    should_index_rules: bool = False

    # How Muse writes what a neutral text refers to.
    dialect: Dialect = _DIALECT

    # Muse has no hook registration a deploy can write, so no hook runs there, whatever its event.
    hook_events: frozenset[str] = frozenset()

    # Muse runs no hook, so it limits none to a kind of tool.
    hook_tool_matchers: dict[str, str] = {}

    # Muse lists every skill it finds; rules reach it through the skills.
    has_path_scoped_rules: bool = False

    # Muse runs no hook, so no hook file is bundled.
    bundles_hook_file: bool = False

    # Words that tie a text to Muse.
    specific_words: tuple[str, ...] = _SPECIFIC_WORDS

    # The deploy does not watch for paths into a project's Muse folder.
    project_settings_folder: str | None = None

    def registrars(self, locations: Locations, harness_command: HarnessCommand) -> dict[str, HarnessRegistrar]:
        """Return no registrar: Muse picks the generated skills up from its folder."""
        del locations, harness_command
        return {}

    def find_duplicates(self, desired_state: DesiredState, locations: Locations) -> list[str]:
        """Return no duplicate: the skills are written to one folder by name."""
        del desired_state, locations
        return []

    def plan_notes(self, plan: Plan, desired_state: DesiredState, locations: Locations) -> tuple[str, ...]:
        """Return no note."""
        del plan, desired_state, locations
        return ()

    def build(self, repository: Repository, dialect: Dialect) -> GenerationResult:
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
            folder_name = _skill_name(pack_name, skill.name)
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
            artifacts.update(_skill_files(repository, owner_name, pack_name, skill, dialect))

        for pack in packs_of(repository, harness):
            pack_artifacts: dict[str, bytes] = {}
            for skill in pack.skills:
                add_skill(pack.name, pack.name, skill)

            for role in pack.roles:
                pack_artifacts[f"agents/{role.name}.md"] = _role_document(pack, role, dialect)
                if role.role_document.fields.get("access") == "read-only":
                    notes.append(
                        f"muse: role {pack.name}/{role.name}: read-only access is an instruction "
                        "to the subagent, not a sandbox"
                    )

            pack_artifacts.update(generate_reference_files(pack, dialect))
            pack_artifacts.update(generate_rule_files(repository, pack, dialect))
            pack_artifacts.update(support_files(pack, bundled_hooks_dialect=None))
            pack_artifacts.update(harness_files(repository, harness, pack.name))
            left_out_note = left_out_hooks_note(harness, pack)
            if left_out_note is not None:
                notes.append(left_out_note)

            added_manifest_fields = overlay_manifest(repository, harness, pack.name)
            version = hashed_version(pack, pack_artifacts, added_manifest_fields)
            pack_artifacts["pack.json"] = encode_json(harness_manifest(pack, version, added_manifest_fields))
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

            left_out_note = left_out_hooks_note(harness, pack)
            if left_out_note is not None:
                notes.append(left_out_note)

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
        """Return nothing: Muse picks the generated skills up from its folder and runs no hook."""
        del repository, generation_result, locations, python_command
        return HarnessContribution(files={})


def _skill_name(pack_name: str, skill_name: str) -> str:
    """Return the folder name of a generated Muse custom skill."""
    parts = [part.replace("-", "_").replace(".", "_") for part in (pack_name, skill_name) if part]
    return "adf_" + "_".join(parts)


def _skill_files(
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
    overlay = overlay_frontmatter(repository, dialect.harness, owner_name, "skills", skill.name)
    skill_name = _skill_name(pack_name, skill.name)
    output_prefix = f"{_CUSTOM_SKILLS_DIRECTORY}/{skill_name}"
    skill_files: dict[str, bytes] = {}
    for file_path in sorted(skill.directory.rglob("*")):
        if not file_path.is_file() or "__pycache__" in file_path.parts:
            continue

        relative_path = file_path.relative_to(skill.directory).as_posix()
        if relative_path == SKILL_FILE_NAME:
            continue

        if relative_path.split("/", 1)[0].casefold() == _SKILL_DESCRIPTOR_FILE:
            origin = (
                f"pack '{pack_name}' skill '{skill.name}'"
                if pack_name
                else f"standalone skill '{skill.name}'"
            )
            raise RepositoryError(
                f"muse: {origin} carries a '{relative_path}' file, but "
                f"'{_SKILL_DESCRIPTOR_FILE}' is generated from the skill frontmatter and the "
                "overlay; rename the bundled file so it is not overwritten"
            )

        if file_path.suffix == ".md":
            skill_files[f"{output_prefix}/{relative_path}"] = encode_text(
                expand_placeholders(file_path.read_text(encoding="utf-8"), dialect)
            )
        else:
            skill_files[f"{output_prefix}/{relative_path}"] = file_path.read_bytes()

    notice = (
        f"<!-- Generated by the ADF deploy tool from "
        f"{'plugins/' + pack_name if pack_name else 'skills'}/skills/{skill.name}/SKILL.md. "
        f"Change the pack, not this file. -->\n\n"
    )
    skill_files[f"{output_prefix}/{SKILL_FILE_NAME}"] = encode_text(
        notice + expand_document(skill.skill_document.body, dialect)
    )
    description = one_line(skill.skill_document.fields.get("description"))
    title = str(overlay.get("title") or (f"{pack_name}: {skill.name}" if pack_name else skill.name))
    category = str(overlay.get("category") or _DEFAULT_CATEGORY)
    should_include_in_prompt = str(overlay.get("include_in_prompt", "false")).lower() == "true"
    descriptor_lines = [
        f"name: {json.dumps(skill_name, ensure_ascii=False)}",
        f"title: {json.dumps(title, ensure_ascii=False)}",
        f"description: {json.dumps(description, ensure_ascii=False)}",
        f"category: {json.dumps(category, ensure_ascii=False)}",
        f"include_in_prompt: {'true' if should_include_in_prompt else 'false'}",
    ]
    skill_files[f"{output_prefix}/{_SKILL_DESCRIPTOR_FILE}"] = encode_text("\n".join(descriptor_lines) + "\n")
    return skill_files


def _role_document(pack: Pack, role: Role, dialect: Dialect) -> bytes:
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
    return encode_text("\n".join(header_lines) + "\n" + expanded_body)


# The adapter the deploy core loads.
ADAPTER: Final = MuseAdapter()
