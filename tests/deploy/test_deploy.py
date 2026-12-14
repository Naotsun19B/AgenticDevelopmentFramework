"""Tests of the deploy tool. They need no harness and no network.

Run from the repository root:

    python -m unittest discover -s tests/deploy
"""

from __future__ import annotations

import dataclasses
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# Repository root, two levels above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent.parent

# The deploy modules import each other as top-level modules, as they do when run as a script.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy"))

from frontmatters import FrontmatterError, parse_document, render_document  # noqa: E402
from generators import (  # noqa: E402
    HOOK_EVENTS,
    build_artifacts,
    compare_with_directory,
    hook_matcher,
    hooks_of,
    write_artifacts,
)
from packs import RepositoryError, load_repository  # noqa: E402
from harness_adapters import adapter_of  # noqa: E402
from placeholders import expand_document, expand_placeholders  # noqa: E402
from validators import has_errors, validate_repository  # noqa: E402

# How Claude Code writes what a neutral text refers to.
CLAUDE_DIALECT: Final = adapter_of("claude").dialect

# How Codex writes what a neutral text refers to.
CODEX_DIALECT: Final = adapter_of("codex").dialect

# Catalog of the Claude Code skills only the user can start, relative to the harness output directory.
# The rules a session reads name this path, so the test pins it.
USER_INVOKED_CATALOG_PATH: Final = "marketplace/user-invoked-skills.md"

# Manifest of the pack the temporary repositories contain.
_MANIFEST: Final = {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    "name": "sample",
    "version": "1.0.0",
    "extensions": {"io.github.naotsun19b.adf": {"roles": ["checker"]}},
}

# A valid neutral skill that uses every placeholder kind.
_SKILL_TEXT: Final = (
    "---\n"
    "name: inspect\n"
    "description: Inspect a target.\n"
    "---\n"
    "\n"
    "Read {{adf:arguments}}, launch `{{adf:role sample:checker}}`, then suggest `{{adf:skill sample:inspect}}`.\n"
)

# A valid neutral role.
_ROLE_TEXT: Final = (
    "---\n"
    "name: checker\n"
    "description: Checks a target.\n"
    "access: read-only\n"
    "model-tier: high\n"
    "max-turns: 20\n"
    "---\n"
    "\n"
    'Check the target. Never write """ three quotes """ or a back\\slash wrongly.\n'
)


def _write_repository(root: Path, skill_text: str = _SKILL_TEXT, role_text: str = _ROLE_TEXT) -> None:
    """Create a minimal repository with one pack, one skill and one role."""
    pack_directory = root / "plugins" / "sample"
    (pack_directory / "skills" / "inspect").mkdir(parents=True)
    (pack_directory / "roles").mkdir()
    (pack_directory / "plugin.json").write_text(json.dumps(_MANIFEST), encoding="utf-8")
    (pack_directory / "skills" / "inspect" / "SKILL.md").write_text(skill_text, encoding="utf-8")
    (pack_directory / "roles" / "checker.md").write_text(role_text, encoding="utf-8")


def _hook_entry(script: str) -> dict[str, str]:
    """Return a neutral before-tool hook for shell commands that runs the given script."""
    return {"name": "guard", "event": "before-tool", "tool": "shell", "runtime": "python", "script": script}


class FrontmatterTests(unittest.TestCase):
    """Parsing and rendering of the supported frontmatter subset."""

    def test_round_trip_keeps_the_text(self) -> None:
        """Parsing and rendering a canonical frontmatter yields the same text."""
        text = (
            "---\n"
            "name: sample\n"
            "description: |\n"
            "  First line.\n"
            '  Trigger: "review"\n'
            "metadata:\n"
            "  source: sample/one\n"
            "---\n"
            "\n"
            "# Body\n"
        )
        parsed_document = parse_document(text)
        self.assertEqual(parsed_document.fields["description"], 'First line.\nTrigger: "review"\n')
        self.assertEqual(parsed_document.fields["metadata"], {"source": "sample/one"})
        self.assertEqual(render_document(parsed_document.fields, parsed_document.body), text)

    def test_quoted_scalars_are_unquoted(self) -> None:
        """Double-quoted and single-quoted scalars lose their quotes."""
        parsed_document = parse_document("---\nhint: \"[a: b]\"\nother: 'it''s'\n---\n")
        self.assertEqual(parsed_document.fields, {"hint": "[a: b]", "other": "it's"})

    def test_unsafe_scalars_are_quoted_when_rendered(self) -> None:
        """A scalar that YAML could misread is written in quotes."""
        rendered_text = render_document({"hint": "[a: b]"}, "")
        self.assertEqual(parse_document(rendered_text).fields, {"hint": "[a: b]"})
        self.assertIn('"[a: b]"', rendered_text)

    def test_sequences_are_rejected(self) -> None:
        """Block and inline sequences raise instead of being misread."""
        with self.assertRaises(FrontmatterError):
            parse_document("---\ntools:\n  - Read\n---\n")

        with self.assertRaises(FrontmatterError):
            parse_document("---\ntools: [Read, Grep]\n---\n")

    def test_text_without_frontmatter_is_all_body(self) -> None:
        """A text that has no frontmatter block is returned as body."""
        parsed_document = parse_document("# Title\n")
        self.assertEqual(parsed_document.fields, {})
        self.assertEqual(parsed_document.body, "# Title\n")


class PlaceholderTests(unittest.TestCase):
    """Expansion of neutral placeholders per harness."""

    def test_each_harness_gets_its_own_notation(self) -> None:
        """Every placeholder kind expands to the notation of the harness."""
        text = "{{adf:arguments}} {{adf:role sample:checker}} {{adf:skill sample:inspect}} {{adf:skill lone}}"
        self.assertEqual(
            expand_placeholders(text, CLAUDE_DIALECT),
            "$ARGUMENTS sample:checker /sample:inspect /lone",
        )
        self.assertEqual(
            expand_placeholders(text, CODEX_DIALECT),
            f"{CODEX_DIALECT.arguments_text} sample-checker $sample:inspect $lone",
        )

    def test_asking_the_user_is_named_per_harness_and_explained_where_it_differs(self) -> None:
        """A text that asks the user gets the harness's word for it, and a note where asking works differently."""
        text = "Confirm with {{adf:ask}}.\n"
        self.assertEqual(expand_document(text, CLAUDE_DIALECT), "Confirm with AskUserQuestion.\n")

        codex_text = expand_document(text, CODEX_DIALECT)
        self.assertTrue(codex_text.startswith(f"Confirm with {CODEX_DIALECT.ask_text}.\n\n"))
        self.assertTrue(codex_text.endswith(CODEX_DIALECT.ask_note))
        self.assertEqual(codex_text.count(CODEX_DIALECT.ask_note), 1)

        plain_text = "Nothing to confirm.\n"
        self.assertEqual(expand_document(plain_text, CODEX_DIALECT), plain_text)

    def test_script_runs_through_the_launcher_in_every_harness(self) -> None:
        """A pack script is run by the same launcher command everywhere; only the harness name differs."""
        text = "{{adf:run sample:scripts/tool.py}} --host {{adf:harness}}"
        self.assertEqual(
            expand_placeholders(text, CLAUDE_DIALECT),
            'python "$HOME/.adf/bin/adf_launch.py" sample scripts/tool.py --host claude',
        )
        moved_dialect = dataclasses.replace(CODEX_DIALECT, launcher_command='python "/data/bin/adf_launch.py"')
        self.assertEqual(
            expand_placeholders(text, moved_dialect),
            'python "/data/bin/adf_launch.py" sample scripts/tool.py --host codex',
        )


class AntigravityGenerationTests(unittest.TestCase):
    """Verify that Antigravity's skill and custom agent names match expanded references."""

    def test_native_skill_and_role_names(self) -> None:
        """Generate an invocable skill and a read-only custom agent with sandboxed search tools."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            repository_root = Path(temporary_directory)
            _write_repository(repository_root)
            result = build_artifacts(load_repository(repository_root), "antigravity")

        skill = parse_document(result.artifacts["config/skills/sample-inspect/SKILL.md"].decode("utf-8"))
        self.assertEqual(skill.fields["name"], "sample-inspect")
        self.assertIn("`/sample-inspect`", skill.body)
        self.assertIn("`sample-checker`", skill.body)
        role_text = result.artifacts["config/agents/sample-checker.md"].decode("utf-8")
        self.assertIn("model: pro\n", role_text)
        self.assertIn("commandExecutionPolicy: sandbox\n", role_text)
        self.assertIn("tools: [read_file, run_command, manage_task, search_web, send_message]\n", role_text)
        self.assertNotIn("edit_file", role_text)
        self.assertNotIn("write_file", role_text)
        self.assertIn("sample-checker: max-turns has no counterpart", result.notes[0])

    def test_read_write_role_declares_explicit_tools_and_auto_policy(self) -> None:
        """Read-write custom agents declare edit and command tools explicitly so Antigravity does not limit them."""
        read_write_role_text = _ROLE_TEXT.replace("access: read-only", "access: read-write")
        with tempfile.TemporaryDirectory() as temporary_directory:
            repository_root = Path(temporary_directory)
            _write_repository(repository_root, role_text=read_write_role_text)
            result = build_artifacts(load_repository(repository_root), "antigravity")

        role_text = result.artifacts["config/agents/sample-checker.md"].decode("utf-8")
        self.assertIn("commandExecutionPolicy: auto\n", role_text)
        self.assertIn(
            "tools: [read_file, edit_file, write_file, run_command, manage_task, search_web, send_message, "
            "invoke_subagent]\n",
            role_text,
        )

    def test_repository_roles_declare_explicit_antigravity_tools_and_policies(self) -> None:
        """Every role in this repository renders explicit Antigravity tools and commandExecutionPolicy."""
        repository = load_repository(REPOSITORY_ROOT)
        result = build_artifacts(repository, "antigravity")
        generated_roles = {
            path: content.decode("utf-8")
            for path, content in result.artifacts.items()
            if path.startswith("config/agents/") and path.endswith(".md")
        }
        self.assertGreater(len(generated_roles), 0)

        for pack in repository.packs:
            for role in pack.roles:
                role_path = f"config/agents/{pack.name}-{role.name}.md"
                with self.subTest(role_path=role_path):
                    self.assertIn(role_path, generated_roles)
                    role_text = generated_roles[role_path]
                    is_read_only = (role.role_document.fields.get("access") == "read-only")
                    expected_policy = ("sandbox" if is_read_only else "auto")
                    self.assertIn(f"commandExecutionPolicy: {expected_policy}\n", role_text)
                    self.assertIn("tools: [", role_text)
                    self.assertIn("run_command", role_text)
                    if is_read_only:
                        self.assertNotIn("edit_file", role_text)
                        self.assertNotIn("write_file", role_text)
                    else:
                        self.assertIn("edit_file", role_text)
                        self.assertIn("write_file", role_text)


class ValidationTests(unittest.TestCase):
    """Checks that block generation."""

    def _messages(self, skill_text: str = _SKILL_TEXT, role_text: str = _ROLE_TEXT) -> list[str]:
        """Validate a temporary repository and return the finding messages."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            _write_repository(root, skill_text, role_text)
            return [finding.message for finding in validate_repository(load_repository(root))]

    def test_this_repository_is_valid(self) -> None:
        """The sources of this repository pass every check."""
        findings = validate_repository(load_repository(REPOSITORY_ROOT))
        self.assertEqual(findings, [])

    def test_minimal_repository_is_valid(self) -> None:
        """The sample repository used by these tests has no finding."""
        self.assertEqual(self._messages(), [])

    def test_malformed_harness_facts_are_rejected(self) -> None:
        """Harness facts must have the known keys and names that can sit in a comma-separated list."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            _write_repository(root)
            (root / "harnesses" / "claude").mkdir(parents=True)
            session_facts = {
                "processNames": ["agent one"],
                "shellPidVariable": "A,B",
                "shellSessionIdVariable": "C D",
                "recordsDirectory": "../elsewhere",
            }
            memory_facts = {"directories": ["notes/*/kept", "notes/kept*", "/rooted"], "other": 1}
            facts = {"session": session_facts, "memory": memory_facts, "extra": 1}
            (root / "harnesses" / "claude" / "harness.json").write_text(json.dumps(facts), encoding="utf-8")
            messages = [finding.message for finding in validate_repository(load_repository(root))]

        self.assertEqual(
            messages,
            [
                "'directories' must be a list of directories relative to the harness's own directory, "
                "in which a whole path part may be '*'",
                "'processNames' must be a list of names without commas or spaces",
                "'recordsDirectory' must be a directory relative to the harness's own directory",
                "'shellPidVariable' must be a name without commas or spaces",
                "'shellSessionIdVariable' must be a name without commas or spaces",
                "unknown keys ['extra']",
                "unknown keys ['other'] in 'memory'",
            ],
        )

    def test_harness_frontmatter_field_is_rejected(self) -> None:
        """A frontmatter field outside the Agent Skills standard is an error."""
        skill_text = _SKILL_TEXT.replace("name: inspect\n", 'name: inspect\nargument-hint: "[path]"\n')
        self.assertTrue(any("argument-hint" in message for message in self._messages(skill_text=skill_text)))

    def test_name_must_match_the_folder(self) -> None:
        """A skill whose declared name differs from its folder is an error."""
        skill_text = _SKILL_TEXT.replace("name: inspect", "name: other")
        self.assertTrue(any("must equal 'inspect'" in message for message in self._messages(skill_text=skill_text)))

    def test_missing_name_is_rejected(self) -> None:
        """A skill that declares no name is an error."""
        skill_text = _SKILL_TEXT.replace("name: inspect\n", "")
        self.assertTrue(any("must declare 'name'" in message for message in self._messages(skill_text=skill_text)))

    def test_harness_specific_word_is_rejected(self) -> None:
        """A harness-specific tool name in a common source is an error."""
        skill_text = _SKILL_TEXT + "Ask with AskUserQuestion.\n"
        self.assertTrue(any("AskUserQuestion" in message for message in self._messages(skill_text=skill_text)))

    def test_user_path_is_rejected(self) -> None:
        """A path inside a home directory in a common source is an error."""
        skill_text = _SKILL_TEXT + "See C:\\Users\\someone\\notes.md.\n"
        self.assertTrue(any("home directory" in message for message in self._messages(skill_text=skill_text)))

    def _script_messages(self, script_text: str) -> list[str]:
        """Validate the sample repository with one shell script in its pack and return the finding messages."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            _write_repository(root)
            scripts_directory = root / "plugins" / "sample" / "scripts"
            scripts_directory.mkdir()
            (scripts_directory / "run.sh").write_text(script_text, encoding="utf-8")
            return [finding.message for finding in validate_repository(load_repository(root))]

    def test_script_that_runs_a_sibling_directly_is_rejected(self) -> None:
        """A shell script that runs another script without naming its interpreter is an error, line by line."""
        script_text = (
            "#!/usr/bin/env bash\n"
            '"$SCRIPT_DIR/first.sh" .\n'
            'OUT="$("$SCRIPT_DIR/second.py")" || EXIT=$?\n'
            "./third.sh\n"
        )
        self.assertEqual(
            self._script_messages(script_text),
            [
                f"line {line_number} runs a script directly; name its interpreter (bash, python, ...)"
                for line_number in (2, 3, 4)
            ],
        )

    def test_script_that_names_the_interpreter_is_accepted(self) -> None:
        """Calls through an interpreter, sourced libraries, assignments and comments are not direct calls."""
        script_text = (
            "#!/usr/bin/env bash\n"
            "# Usage: ./run.sh <path>\n"
            '. "$SCRIPT_DIR/library.sh"\n'
            'bash "$SCRIPT_DIR/first.sh" .\n'
            'OUT="$(bash "$SCRIPT_DIR/first.sh" .)"\n'
            'exec "$PY" -I "$SCRIPT_DIR/second.py"\n'
            'awk -f "$SCRIPT_DIR/parse.awk"\n'
            'CHECKER="$SCRIPT_DIR/second.py"\n'
            'echo "run ./third.sh by hand"\n'
        )
        self.assertEqual(self._script_messages(script_text), [])

    def test_path_into_the_project_harness_folder_is_rejected(self) -> None:
        """A common source may not name a path into a project's '.claude' folder unless the line marks it legacy."""
        written_paths = (
            "Write `.claude/sample/cache.json`.\n",
            "Write `<project>/.claude/sample/cache.json`.\n",
            'Run `os.path.join(".claude", "sample")`.\n',
            "Run `Path('.claude') / 'sample'`.\n",
        )
        for written_path in written_paths:
            with self.subTest(written_path=written_path):
                messages = self._messages(skill_text=_SKILL_TEXT + written_path)
                self.assertTrue(any("'.claude' folder" in message for message in messages), messages)

    def test_legacy_or_whole_folder_mention_of_the_project_harness_folder_is_accepted(self) -> None:
        """A line marked legacy, the folder named on its own and a file beside it pass."""
        accepted_texts = (
            "Read the legacy `.claude/sample/cache.json` when the new one is missing.\n",
            "無ければ旧い場所の `.claude/sample/cache.json` を読む。\n",
            "Leave `.claude` and `.claude/` out of the export.\n",
            "See `.claude.json`.\n",
        )
        for accepted_text in accepted_texts:
            with self.subTest(accepted_text=accepted_text):
                self.assertEqual(self._messages(skill_text=_SKILL_TEXT + accepted_text), [])

    def test_tests_of_a_pack_may_build_the_legacy_layout(self) -> None:
        """Files under a pack's tests folder are not checked for paths into the project's harness folder."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            _write_repository(root)
            tests_directory = root / "plugins" / "sample" / "tests"
            tests_directory.mkdir()
            (tests_directory / "test_sample.py").write_text('CACHE = ".claude/sample/cache.json"\n', encoding="utf-8")
            messages = [finding.message for finding in validate_repository(load_repository(root))]

        self.assertEqual(messages, [])

    def test_pack_names_the_harnesses_read_in_the_agents_folder_are_rejected(self) -> None:
        """A pack may not be named 'skills' or 'plugins', the folders harnesses read under '.agents/'."""
        for reserved_name in ("skills", "plugins"):
            with self.subTest(reserved_name=reserved_name), tempfile.TemporaryDirectory() as temporary_directory:
                root = Path(temporary_directory)
                _write_repository(root)
                pack_directory = root / "plugins" / reserved_name
                pack_directory.mkdir()
                manifest = {**_MANIFEST, "name": reserved_name, "extensions": {}}
                (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
                messages = [finding.message for finding in validate_repository(load_repository(root))]

            self.assertEqual(
                messages,
                [f"'{reserved_name}' is reserved: harnesses read '.agents/{reserved_name}/' in a project"],
            )

    def test_reference_to_a_missing_role_is_rejected(self) -> None:
        """A role placeholder must point at an existing role."""
        skill_text = _SKILL_TEXT.replace("sample:checker", "sample:absent")
        messages = self._messages(skill_text=skill_text)
        self.assertTrue(any("'sample:absent' does not exist" in message for message in messages))

    def test_reference_to_a_missing_script_is_rejected(self) -> None:
        """A run placeholder must point at a script the pack ships."""
        skill_text = _SKILL_TEXT + "Run {{adf:run sample:scripts/absent.py}}.\n"
        messages = self._messages(skill_text=skill_text)
        self.assertTrue(any("'sample:scripts/absent.py' does not exist" in message for message in messages))

    def test_reference_into_an_absent_pack_needs_that_pack_to_be_optional(self) -> None:
        """A pack may refer to a pack outside the repository only when it lists that pack as optional."""
        skill_text = _SKILL_TEXT + "Then {{adf:run other:scripts/tool.py}} and `{{adf:skill other:start}}`.\n"
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            _write_repository(root, skill_text=skill_text)
            undeclared_messages = [finding.message for finding in validate_repository(load_repository(root))]

            manifest = {
                **_MANIFEST,
                "extensions": {"io.github.naotsun19b.adf": {"roles": ["checker"], "optionalPacks": ["other"]}},
            }
            (root / "plugins" / "sample" / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
            declared_messages = [finding.message for finding in validate_repository(load_repository(root))]

        self.assertEqual(
            undeclared_messages,
            ["the script 'other:scripts/tool.py' does not exist", "the skill 'other:start' does not exist"],
        )
        self.assertEqual(declared_messages, [])

    def test_reference_into_an_optional_pack_is_checked_once_the_pack_is_present(self) -> None:
        """Listing a pack as optional does not excuse a wrong reference into a pack that is there."""
        skill_text = _SKILL_TEXT + "Then `{{adf:skill sample:absent}}`.\n"
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            _write_repository(root, skill_text=skill_text)
            second_directory = root / "plugins" / "second"
            (second_directory / "skills" / "start").mkdir(parents=True)
            second_manifest = {
                **_MANIFEST,
                "name": "second",
                "extensions": {"io.github.naotsun19b.adf": {"optionalPacks": ["sample"]}},
            }
            (second_directory / "plugin.json").write_text(json.dumps(second_manifest), encoding="utf-8")
            (second_directory / "skills" / "start" / "SKILL.md").write_text(
                "---\nname: start\ndescription: Start.\n---\n\nUse `{{adf:skill sample:missing}}`.\n",
                encoding="utf-8",
            )
            messages = [finding.message for finding in validate_repository(load_repository(root))]

        self.assertEqual(
            messages,
            ["the skill 'sample:absent' does not exist", "the skill 'sample:missing' does not exist"],
        )

    def test_harness_placeholder_takes_no_argument(self) -> None:
        """The harness placeholder stands alone."""
        skill_text = _SKILL_TEXT + "Host {{adf:harness now}}.\n"
        messages = self._messages(skill_text=skill_text)
        self.assertTrue(any("'harness' placeholder takes no argument" in message for message in messages))

    def test_role_access_is_required(self) -> None:
        """A role that does not declare its access is an error."""
        role_text = _ROLE_TEXT.replace("access: read-only\n", "")
        messages = self._messages(role_text=role_text)
        self.assertTrue(any("'access' must be one of" in message for message in messages))


class GenerationTests(unittest.TestCase):
    """Generation, comparison and writing of artifacts."""

    def setUp(self) -> None:
        """Create a sample repository and an empty output location."""
        # Temporary directory that holds the sample repository and the output.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the sample repository.
        self._root = Path(self._temporary_directory.name) / "repository"

        # Directory the artifacts are written to.
        self._output = Path(self._temporary_directory.name) / "output" / "claude"

        _write_repository(self._root)

    def test_generation_is_deterministic(self) -> None:
        """Generating twice from the same sources yields identical artifacts."""
        first_result = build_artifacts(load_repository(self._root), "claude")
        second_result = build_artifacts(load_repository(self._root), "claude")
        self.assertEqual(first_result.artifacts, second_result.artifacts)

    def test_claude_layout_and_role_mapping(self) -> None:
        """Claude Code gets a marketplace, and neutral role attributes are mapped."""
        artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        self.assertIn("marketplace/.claude-plugin/marketplace.json", artifacts)
        self.assertIn("marketplace/plugins/sample/skills/inspect/SKILL.md", artifacts)
        role_fields = parse_document(artifacts["marketplace/plugins/sample/agents/checker.md"].decode("utf-8")).fields
        self.assertEqual(role_fields["tools"], "Read, Grep, Glob")
        self.assertEqual(role_fields["model"], "opus")
        self.assertEqual(role_fields["maxTurns"], "20")

    def test_codex_layout_and_role_mapping(self) -> None:
        """Codex keeps skill names, refers to skills as plugin:skill, and gets a TOML agent with notes."""
        generation_result = build_artifacts(load_repository(self._root), "codex")
        skill_path = "marketplace/plugins/sample/skills/inspect/SKILL.md"
        skill_text = generation_result.artifacts[skill_path].decode("utf-8")
        self.assertEqual(parse_document(skill_text).fields["name"], "inspect")
        self.assertIn("`sample-checker`", skill_text)
        self.assertIn("`$sample:inspect`", skill_text)
        role_text = generation_result.artifacts["agents/sample-checker.toml"].decode("utf-8")
        self.assertIn('sandbox_mode = "read-only"', role_text)
        self.assertIn('""\\" three quotes ""\\"', role_text)
        self.assertIn("back\\\\slash", role_text)
        self.assertTrue(any("max-turns" in note for note in generation_result.notes))

    def test_hooks_and_scripts_are_generated(self) -> None:
        """Claude Code gets the hook file in the plugin; Codex gets the scripts and a note instead."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        hooks_file_text = json.dumps({"hooks": [_hook_entry("scripts/guard.py")]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        self.assertIn("marketplace/plugins/sample/scripts/guard.py", claude_artifacts)
        hooks_file = json.loads(claude_artifacts["marketplace/plugins/sample/hooks/hooks.json"])
        hook_group = hooks_file["hooks"]["PreToolUse"][0]
        self.assertEqual(hook_group["matcher"], "Bash")

        # The script runs through the launcher, which hands it the facts about the harnesses.
        self.assertEqual(
            hook_group["hooks"][0]["command"],
            'python "$HOME/.adf/bin/adf_launch.py" sample scripts/guard.py',
        )

        # A Codex plugin's hooks lose their trust whenever the plugin content changes, so none is bundled.
        codex_result = build_artifacts(repository, "codex")
        self.assertIn("marketplace/plugins/sample/scripts/guard.py", codex_result.artifacts)
        self.assertNotIn("marketplace/plugins/sample/hooks/hooks.json", codex_result.artifacts)
        self.assertTrue(any("hooks ['guard'] are registered at user level" in note for note in codex_result.notes))

    def test_hook_matchers_follow_the_harness(self) -> None:
        """Each neutral kind of tool becomes the matcher of the harness the hook is generated for."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        edit_hook = {**_hook_entry("scripts/guard.py"), "name": "edits", "event": "after-tool", "tool": "edit"}
        server_hook = {**_hook_entry("scripts/guard.py"), "name": "server", "tool": "mcp", "server": "editor"}
        every_tool_hook = {**_hook_entry("scripts/guard.py"), "name": "every", "tool": ""}
        hooks_file_text = json.dumps({"hooks": [edit_hook, server_hook, every_tool_hook]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        hook_groups = json.loads(claude_artifacts["marketplace/plugins/sample/hooks/hooks.json"])["hooks"]
        self.assertEqual(hook_groups["PostToolUse"][0]["matcher"], "Edit|Write|NotebookEdit")
        self.assertEqual(hook_groups["PreToolUse"][0]["matcher"], "mcp__editor.*")
        self.assertNotIn("matcher", hook_groups["PreToolUse"][1])
        self.assertEqual(hook_matcher("codex", repository.packs[0].hooks[0]), "apply_patch")
        self.assertEqual(hook_matcher("codex", repository.packs[0].hooks[1]), "mcp__editor.*")

    def test_hook_on_a_kind_of_tool_a_harness_lacks_is_left_out_for_it(self) -> None:
        """A hook before a question runs where the harness has such a tool; the stop hook runs everywhere."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        question_hook = {**_hook_entry("scripts/guard.py"), "name": "questions", "tool": "question"}
        stop_hook = {"name": "ending", "event": "stop", "runtime": "python", "script": "scripts/guard.py"}
        hooks_file_text = json.dumps({"hooks": [question_hook, stop_hook]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        hook_groups = json.loads(claude_artifacts["marketplace/plugins/sample/hooks/hooks.json"])["hooks"]
        self.assertEqual(hook_groups["PreToolUse"][0]["matcher"], "AskUserQuestion")
        self.assertNotIn("matcher", hook_groups["Stop"][0])

        self.assertEqual([hook.name for hook in hooks_of("codex", repository.packs[0])], ["ending"])
        codex_notes = build_artifacts(repository, "codex").notes
        self.assertTrue(any("hooks ['ending'] are registered at user level" in note for note in codex_notes))
        self.assertTrue(any("hooks ['questions'] are left out" in note for note in codex_notes))

    def test_hook_on_an_event_a_harness_lacks_is_left_out_for_it(self) -> None:
        """A hook on a failed turn runs where the harness reports one, and is named where it does not."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "report.py").write_text("print('report')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        failure_hook = {"name": "failures", "event": "turn-failure", "runtime": "python", "script": "scripts/report.py"}
        hooks_file_text = json.dumps({"hooks": [failure_hook]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        hook_groups = json.loads(claude_artifacts["marketplace/plugins/sample/hooks/hooks.json"])["hooks"]
        self.assertEqual(list(hook_groups), ["StopFailure"])
        self.assertNotIn("matcher", hook_groups["StopFailure"][0])

        self.assertEqual(hooks_of("codex", repository.packs[0]), ())
        codex_notes = build_artifacts(repository, "codex").notes
        left_out_note = "hooks ['failures'] are left out; the harness has no such event"
        self.assertTrue(any(left_out_note in note for note in codex_notes))
        self.assertFalse(any("are registered at user level" in note for note in codex_notes))

    def test_reference_documents_are_generated_for_each_harness(self) -> None:
        """A shared document is written into every plugin in that harness's notation, and texts name its path."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "references").mkdir()
        (pack_directory / "references" / "guide.md").write_text(
            "Start `{{adf:skill sample:inspect}}`.\n",
            encoding="utf-8",
        )
        (pack_directory / "references" / "table.csv").write_bytes(b"{{adf:harness}},1\n")
        skill_text = _SKILL_TEXT + "Read `{{adf:reference sample:guide.md}}` first.\n"
        (pack_directory / "skills" / "inspect" / "SKILL.md").write_text(skill_text, encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        codex_artifacts = build_artifacts(repository, "codex", distribution_root="/data/dist").artifacts
        self.assertEqual(
            claude_artifacts["marketplace/plugins/sample/references/guide.md"],
            b"Start `/sample:inspect`.\n",
        )
        self.assertEqual(
            codex_artifacts["marketplace/plugins/sample/references/guide.md"],
            b"Start `$sample:inspect`.\n",
        )
        self.assertEqual(claude_artifacts["marketplace/plugins/sample/references/table.csv"], b"{{adf:harness}},1\n")
        self.assertIn(
            b"Read `$HOME/.adf/dist/claude/marketplace/plugins/sample/references/guide.md` first.",
            claude_artifacts["marketplace/plugins/sample/skills/inspect/SKILL.md"],
        )
        self.assertIn(
            b"Read `/data/dist/codex/marketplace/plugins/sample/references/guide.md` first.",
            codex_artifacts["marketplace/plugins/sample/skills/inspect/SKILL.md"],
        )

    def test_reference_document_must_exist_and_be_valid(self) -> None:
        """A text may only name a document the pack has, and a document's own placeholders are checked."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "references").mkdir()
        (pack_directory / "references" / "guide.md").write_text("Start `{{adf:skill sample:absent}}`.\n", encoding="utf-8")
        skill_text = _SKILL_TEXT + "Read `{{adf:reference sample:missing.md}}` first.\n"
        (pack_directory / "skills" / "inspect" / "SKILL.md").write_text(skill_text, encoding="utf-8")

        messages = [finding.message for finding in validate_repository(load_repository(self._root))]
        self.assertEqual(
            messages,
            ["the skill 'sample:absent' does not exist", "the reference document 'sample:missing.md' does not exist"],
        )

    def test_reference_may_name_a_folder_of_files(self) -> None:
        """A text may name a folder below the references, whose files are copied with their dot names."""
        pack_directory = self._root / "plugins" / "sample"
        template_directory = pack_directory / "references" / "templates" / ".notes"
        template_directory.mkdir(parents=True)
        (template_directory / "Overview.md.template").write_bytes(b"{{PROJECT_NAME}}\n")
        skill_text = _SKILL_TEXT + "Copy `{{adf:reference sample:templates}}` into the project.\n"
        (pack_directory / "skills" / "inspect" / "SKILL.md").write_text(skill_text, encoding="utf-8")
        repository = load_repository(self._root)

        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        self.assertEqual(
            claude_artifacts["marketplace/plugins/sample/references/templates/.notes/Overview.md.template"],
            b"{{PROJECT_NAME}}\n",
        )
        self.assertIn(
            b"Copy `$HOME/.adf/dist/claude/marketplace/plugins/sample/references/templates` into the project.",
            claude_artifacts["marketplace/plugins/sample/skills/inspect/SKILL.md"],
        )

    def test_rules_are_generated_for_each_harness(self) -> None:
        """A rule is written into every plugin in that harness's notation, and its placeholders are checked."""
        pack_directory = self._root / "plugins" / "sample"
        rule_path = pack_directory / "rules" / "conduct.md"
        rule_path.parent.mkdir()
        rule_path.write_text("Run {{adf:skill sample:inspect}} first.\n", encoding="utf-8")
        repository = load_repository(self._root)

        self.assertEqual(validate_repository(repository), [])
        self.assertEqual(
            build_artifacts(repository, "claude").artifacts["marketplace/plugins/sample/rules/conduct.md"],
            b"Run /sample:inspect first.\n",
        )
        self.assertEqual(
            build_artifacts(repository, "codex").artifacts["marketplace/plugins/sample/rules/conduct.md"],
            b"Run $sample:inspect first.\n",
        )

        rule_path.write_text("Run {{adf:skill sample:absent}} first.\n", encoding="utf-8")
        messages = [finding.message for finding in validate_repository(load_repository(self._root))]
        self.assertEqual(messages, ["the skill 'sample:absent' does not exist"])

    def test_hooks_outside_a_tool_call_are_generated_without_a_matcher(self) -> None:
        """A hook on the start of a session or on a submitted prompt is listed under the harness's event."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        start_hook = {"name": "start", "event": "session-start", "runtime": "python", "script": "scripts/guard.py"}
        prompt_hook = {"name": "prompt", "event": "prompt-submit", "runtime": "python", "script": "scripts/guard.py"}
        hooks_file_text = json.dumps({"hooks": [start_hook, prompt_hook]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        hook_groups = json.loads(claude_artifacts["marketplace/plugins/sample/hooks/hooks.json"])["hooks"]
        self.assertEqual(sorted(hook_groups), ["SessionStart", "UserPromptSubmit"])
        self.assertNotIn("matcher", hook_groups["SessionStart"][0])
        self.assertTrue(hook_groups["UserPromptSubmit"][0]["hooks"][0]["command"].endswith("sample scripts/guard.py"))

    def test_hook_on_the_end_of_a_session_is_generated_for_every_harness(self) -> None:
        """A hook on the end of a session becomes the end-of-session event of both harnesses, with no matcher."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "cleanup.py").write_text("print('cleanup')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        end_hook = {"name": "cleanup", "event": "session-end", "runtime": "python", "script": "scripts/cleanup.py"}
        (pack_directory / "hooks" / "hooks.json").write_text(json.dumps({"hooks": [end_hook]}), encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        repository = load_repository(self._root)
        self.assertEqual(validate_repository(repository), [])
        claude_artifacts = build_artifacts(repository, "claude").artifacts
        hook_groups = json.loads(claude_artifacts["marketplace/plugins/sample/hooks/hooks.json"])["hooks"]
        self.assertEqual(list(hook_groups), ["SessionEnd"])
        self.assertNotIn("matcher", hook_groups["SessionEnd"][0])
        self.assertTrue(hook_groups["SessionEnd"][0]["hooks"][0]["command"].endswith("sample scripts/cleanup.py"))

        # Codex lists user-level hooks under the same event name, so the hook is registered there, not left out.
        self.assertEqual(HOOK_EVENTS["session-end"], "SessionEnd")
        self.assertEqual([hook.name for hook in hooks_of("codex", repository.packs[0])], ["cleanup"])
        codex_notes = build_artifacts(repository, "codex").notes
        self.assertTrue(any("hooks ['cleanup'] are registered at user level" in note for note in codex_notes))
        self.assertFalse(any("are left out" in note for note in codex_notes))

    def test_hook_outside_a_tool_call_names_no_tool(self) -> None:
        """Limiting a hook to a kind of tool is refused for an event that belongs to no tool call."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        start_hook = {**_hook_entry("scripts/guard.py"), "name": "start", "event": "session-start"}
        (pack_directory / "hooks" / "hooks.json").write_text(json.dumps({"hooks": [start_hook]}), encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

        messages = [finding.message for finding in validate_repository(load_repository(self._root))]
        self.assertEqual(
            messages,
            ["hook 'start': 'tool' is only for the events ['before-tool', 'after-tool']"],
        )

    def test_hook_server_belongs_to_the_mcp_tool(self) -> None:
        """A server is required for a hook on MCP tools and refused for any other hook."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        unnamed_server_hook = {**_hook_entry("scripts/guard.py"), "name": "first", "tool": "mcp"}
        misplaced_server_hook = {**_hook_entry("scripts/guard.py"), "name": "second", "server": "editor"}
        hooks_file_text = json.dumps({"hooks": [unnamed_server_hook, misplaced_server_hook]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
        messages = [finding.message for finding in validate_repository(load_repository(self._root))]
        self.assertEqual(
            messages,
            [
                "hook 'first': 'server' must be the start of an MCP server name",
                "hook 'second': 'server' is only for the tool 'mcp'",
            ],
        )

    def test_hook_script_must_exist(self) -> None:
        """A hook that points at a missing script is an error."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "hooks").mkdir()
        hooks_file_text = json.dumps({"hooks": [_hook_entry("scripts/absent.py")]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        messages = [finding.message for finding in validate_repository(load_repository(self._root))]
        self.assertTrue(any("must be an existing file" in message for message in messages))
        self.assertTrue(any("must be 'hooks/hooks.json'" in message for message in messages))

    def test_version_follows_the_content(self) -> None:
        """The generated version changes whenever the pack content changes."""
        manifest_path = "marketplace/plugins/sample/.claude-plugin/plugin.json"
        first_manifest = json.loads(build_artifacts(load_repository(self._root), "claude").artifacts[manifest_path])
        skill_path = self._root / "plugins" / "sample" / "skills" / "inspect" / "SKILL.md"
        skill_path.write_text(_SKILL_TEXT + "One more line.\n", encoding="utf-8")
        second_manifest = json.loads(build_artifacts(load_repository(self._root), "claude").artifacts[manifest_path])
        self.assertTrue(first_manifest["version"].startswith("1.0.0+adf."))
        self.assertNotEqual(first_manifest["version"], second_manifest["version"])

    def test_write_keeps_one_previous_generation(self) -> None:
        """Writing swaps the new generation in and keeps the one before it."""
        artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        difference = compare_with_directory(artifacts, self._output)
        self.assertEqual(len(difference.added), len(artifacts))

        write_artifacts(artifacts, self._output)
        unchanged_difference = compare_with_directory(artifacts, self._output)
        self.assertEqual(unchanged_difference.added, ())
        self.assertEqual(unchanged_difference.changed, ())
        self.assertEqual(unchanged_difference.removed, ())

        changed_artifacts = dict(artifacts)
        changed_artifacts["extra.txt"] = b"extra"
        del changed_artifacts["marketplace/.claude-plugin/marketplace.json"]
        changed_difference = compare_with_directory(changed_artifacts, self._output)
        self.assertEqual(changed_difference.added, ("extra.txt",))
        self.assertEqual(changed_difference.removed, ("marketplace/.claude-plugin/marketplace.json",))

        write_artifacts(changed_artifacts, self._output)
        previous_directory = self._output.with_name("claude.previous")
        self.assertTrue((previous_directory / "marketplace" / ".claude-plugin" / "marketplace.json").is_file())
        self.assertTrue((self._output / "extra.txt").is_file())
        self.assertFalse((self._output / "marketplace" / ".claude-plugin" / "marketplace.json").exists())


class HarnessExtensionTests(unittest.TestCase):
    """Files and manifest fields that only one harness gets."""

    def setUp(self) -> None:
        """Create a sample repository whose pack has an extension for Claude Code."""
        # Temporary directory that holds the sample repository.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the sample repository.
        self._root = Path(self._temporary_directory.name)

        # Directory of the files only Claude Code gets for the sample pack.
        self._extension_directory = self._root / "harnesses" / "claude" / "extensions" / "sample"

        # Overlay of the sample pack for Claude Code.
        self._overlay_path = self._root / "harnesses" / "claude" / "overlays" / "sample.json"

        _write_repository(self._root)
        (self._extension_directory / "hooks").mkdir(parents=True)
        (self._extension_directory / "hooks" / "module.ts").write_bytes(b"export const value = 1;\n")
        self._overlay_path.parent.mkdir(parents=True)

    def _write_overlay(self, overlay: dict[str, object]) -> None:
        """Write the overlay of the sample pack."""
        self._overlay_path.write_text(json.dumps(overlay), encoding="utf-8")

    def _messages(self) -> list[str]:
        """Validate the sample repository and return the finding messages."""
        return [finding.message for finding in validate_repository(load_repository(self._root))]

    def _manifest(self, harness: str, manifest_directory: str) -> dict[str, object]:
        """Return the generated manifest of the sample pack for one harness."""
        artifacts = build_artifacts(load_repository(self._root), harness).artifacts
        return json.loads(artifacts[f"marketplace/plugins/sample/{manifest_directory}/plugin.json"])

    def test_extension_files_reach_only_their_harness(self) -> None:
        """An extension file is copied into the plugin of its harness and into no other."""
        self.assertEqual(self._messages(), [])
        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts
        self.assertEqual(
            claude_artifacts["marketplace/plugins/sample/hooks/module.ts"],
            b"export const value = 1;\n",
        )
        self.assertNotIn("marketplace/plugins/sample/hooks/module.ts", codex_artifacts)

    def test_extension_changes_the_version(self) -> None:
        """Changing an extension file changes the version of the generated plugin."""
        first_version = self._manifest("claude", ".claude-plugin")["version"]
        (self._extension_directory / "hooks" / "module.ts").write_bytes(b"export const value = 2;\n")
        self.assertNotEqual(self._manifest("claude", ".claude-plugin")["version"], first_version)

    def test_overlay_adds_manifest_fields(self) -> None:
        """Manifest fields of an overlay reach the manifest of that harness and change the version."""
        first_version = self._manifest("claude", ".claude-plugin")["version"]
        self._write_overlay({"manifest": {"userConfig": {"check": {"type": "boolean"}}}})
        self.assertEqual(self._messages(), [])
        claude_manifest = self._manifest("claude", ".claude-plugin")
        self.assertEqual(claude_manifest["userConfig"], {"check": {"type": "boolean"}})
        self.assertNotEqual(claude_manifest["version"], first_version)
        self.assertNotIn("userConfig", self._manifest("codex", ".codex-plugin"))

    def test_user_invoked_skills_are_cataloged_for_claude(self) -> None:
        """A skill an overlay keeps away from the model is listed, with its command, in a catalog only Claude gets."""
        self._write_overlay({"skills": {"inspect": {"frontmatter": {"disable-model-invocation": "true"}}}})
        self.assertEqual(self._messages(), [])
        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        catalog_text = claude_artifacts[USER_INVOKED_CATALOG_PATH].decode("utf-8")
        self.assertIn("- `/sample:inspect`: ", catalog_text)
        self.assertNotIn(USER_INVOKED_CATALOG_PATH, build_artifacts(load_repository(self._root), "codex").artifacts)

    def test_no_catalog_without_user_invoked_skills(self) -> None:
        """Without a skill kept away from the model, no catalog is generated."""
        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        self.assertNotIn(USER_INVOKED_CATALOG_PATH, claude_artifacts)

    def test_overlay_cannot_replace_neutral_manifest_fields(self) -> None:
        """An overlay may add manifest fields, but not the ones the neutral manifest owns."""
        self._write_overlay({"manifest": {"version": "9.9.9", "userConfig": {}}, "extra": {}})
        self.assertEqual(
            self._messages(),
            ["an overlay may not set the manifest field 'version'", "unknown keys ['extra']"],
        )

    def test_extension_cannot_shadow_neutral_files(self) -> None:
        """An extension may not put files where the neutral sources are generated."""
        (self._extension_directory / "skills" / "inspect").mkdir(parents=True)
        (self._extension_directory / "skills" / "inspect" / "SKILL.md").write_text("shadow\n", encoding="utf-8")
        self.assertEqual(
            self._messages(),
            ["'skills/inspect/SKILL.md' is a place the deploy tool fills from the neutral sources"],
        )

    def _define_neutral_hook(self) -> None:
        """Give the sample pack a hook of its own, so that its hook file is generated."""
        pack_directory = self._root / "plugins" / "sample"
        (pack_directory / "scripts").mkdir()
        (pack_directory / "scripts" / "guard.py").write_text("print('guard')\n", encoding="utf-8")
        (pack_directory / "hooks").mkdir()
        hooks_file_text = json.dumps({"hooks": [_hook_entry("scripts/guard.py")]})
        (pack_directory / "hooks" / "hooks.json").write_text(hooks_file_text, encoding="utf-8")
        manifest = json.loads(json.dumps(_MANIFEST))
        manifest["extensions"]["io.github.naotsun19b.adf"]["hooks"] = "hooks/hooks.json"
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

    def test_extension_adds_to_the_generated_hook_file(self) -> None:
        """Beside neutral hooks, an extension's hook file adds its other keys to the generated one."""
        self._define_neutral_hook()
        (self._extension_directory / "hooks" / "hooks.json").write_bytes(b'{"modules": ["./module.ts"]}')
        self.assertEqual(self._messages(), [])
        artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        hooks_file = json.loads(artifacts["marketplace/plugins/sample/hooks/hooks.json"])
        self.assertEqual(hooks_file["modules"], ["./module.ts"])
        self.assertEqual(hooks_file["hooks"]["PreToolUse"][0]["matcher"], "Bash")

    def test_extension_python_hooks_start_with_the_machine_python(self) -> None:
        """An extension's own "python <script>" hook is started by the Python command of the machine."""
        extension_hooks = {
            "hooks": {
                "UserPromptSubmit": [
                    {
                        "hooks": [
                            {"type": "command", "command": 'python "${CLAUDE_PLUGIN_ROOT}/hooks/title.py"'},
                            {"type": "command", "command": 'node "${CLAUDE_PLUGIN_ROOT}/hooks/title.js"'},
                        ],
                    },
                ],
            },
        }
        (self._extension_directory / "hooks" / "hooks.json").write_text(json.dumps(extension_hooks), encoding="utf-8")
        self.assertEqual(self._messages(), [])

        hooks_path = "marketplace/plugins/sample/hooks/hooks.json"
        python3_artifacts = build_artifacts(load_repository(self._root), "claude", python_command="python3").artifacts
        handlers = json.loads(python3_artifacts[hooks_path])["hooks"]["UserPromptSubmit"][0]["hooks"]
        self.assertEqual(
            [handler["command"] for handler in handlers],
            ['python3 "${CLAUDE_PLUGIN_ROOT}/hooks/title.py"', 'node "${CLAUDE_PLUGIN_ROOT}/hooks/title.js"'],
        )

        default_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        self.assertEqual(json.loads(default_artifacts[hooks_path]), extension_hooks)

    def test_extension_cannot_define_hooks_beside_neutral_ones(self) -> None:
        """An extension's hook file may not define hooks when the pack defines them in the neutral form."""
        self._define_neutral_hook()
        (self._extension_directory / "hooks" / "hooks.json").write_bytes(b'{"hooks": {}}')
        self.assertEqual(
            self._messages(),
            ["'hooks/hooks.json' may not define 'hooks': the pack defines them in the neutral form"],
        )

    def test_extension_needs_its_pack(self) -> None:
        """An extension folder that names no pack is an error."""
        (self._root / "harnesses" / "claude" / "extensions" / "absent").mkdir()
        self.assertEqual(self._messages(), ["no pack is named 'absent'"])

    def _write_harness_pack(self, harness: str, skill_body: str) -> None:
        """Create a pack named 'bound' that belongs to one harness, with one skill and one hook module."""
        pack_directory = self._root / "harnesses" / harness / "packs" / "bound"
        (pack_directory / "skills" / "watch").mkdir(parents=True)
        manifest = {"$schema": _MANIFEST["$schema"], "name": "bound", "version": "1.0.0"}
        (pack_directory / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
        skill_text = f"---\nname: watch\ndescription: Watch a target.\n---\n\n{skill_body}\n"
        (pack_directory / "skills" / "watch" / "SKILL.md").write_text(skill_text, encoding="utf-8")
        bound_extension_directory = self._root / "harnesses" / harness / "extensions" / "bound" / "hooks"
        bound_extension_directory.mkdir(parents=True)
        (bound_extension_directory / "module.ts").write_bytes(b"export const bound = 1;\n")

    def test_pack_bound_to_a_harness_reaches_only_that_harness(self) -> None:
        """A pack under a harness's own folder is generated for that harness and listed in no other marketplace."""
        self._write_harness_pack("claude", "Watch.")
        self.assertEqual(self._messages(), [])

        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts

        self.assertIn("marketplace/plugins/bound/skills/watch/SKILL.md", claude_artifacts)
        self.assertIn("marketplace/plugins/bound/hooks/module.ts", claude_artifacts)
        self.assertFalse(any("/plugins/bound/" in artifact_path for artifact_path in codex_artifacts))
        claude_marketplace = json.loads(claude_artifacts["marketplace/.claude-plugin/marketplace.json"])
        codex_marketplace = json.loads(codex_artifacts["marketplace/.agents/plugins/marketplace.json"])
        self.assertIn("bound", [plugin["name"] for plugin in claude_marketplace["plugins"]])
        self.assertNotIn("bound", [plugin["name"] for plugin in codex_marketplace["plugins"]])

    def test_pack_bound_to_a_harness_may_name_its_tools(self) -> None:
        """Words of one harness are refused in a common pack and accepted in a pack bound to that harness."""
        self._write_harness_pack("claude", "Ask with AskUserQuestion.")
        self.assertEqual(self._messages(), [])

    def test_pack_bound_to_a_harness_holds_no_machine_path(self) -> None:
        """A path inside somebody's home directory is refused in every pack, bound to a harness or not."""
        self._write_harness_pack("claude", "Read /home/someone/notes.md.")
        self.assertEqual(self._messages(), ["a path inside a user's home directory in a common source"])

    def test_pack_names_are_unique_across_the_layers(self) -> None:
        """A pack bound to a harness cannot take the name of a common pack."""
        pack_directory = self._root / "harnesses" / "claude" / "packs" / "sample"
        pack_directory.mkdir(parents=True)
        (pack_directory / "plugin.json").write_text(json.dumps({"name": "sample", "version": "1.0.0"}), encoding="utf-8")
        with self.assertRaises(RepositoryError):
            load_repository(self._root)

    def _write_core_only_pack(self) -> None:
        """Create a common pack named 'shared' that holds nothing but code other parts take in."""
        core_directory = self._root / "plugins" / "shared" / "core"
        core_directory.mkdir(parents=True)
        manifest = {"$schema": _MANIFEST["$schema"], "name": "shared", "version": "1.0.0"}
        (core_directory.parent / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
        (core_directory / "shape.ts").write_bytes(b"export const shape = 1;\n")

    def _marketplace_names(self, harness: str, marketplace_path: str) -> list[str]:
        """Return the names of the plugins the marketplace of a harness lists."""
        artifacts = build_artifacts(load_repository(self._root), harness).artifacts
        return [plugin["name"] for plugin in json.loads(artifacts[marketplace_path])["plugins"]]

    def test_pack_with_nothing_for_an_agent_becomes_no_plugin(self) -> None:
        """A common pack that only holds code for other parts is generated for no harness."""
        self._write_core_only_pack()
        self.assertEqual(self._messages(), [])

        self.assertNotIn("shared", self._marketplace_names("claude", "marketplace/.claude-plugin/marketplace.json"))
        self.assertNotIn("shared", self._marketplace_names("codex", "marketplace/.agents/plugins/marketplace.json"))
        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        self.assertFalse(any("/plugins/shared/" in artifact_path for artifact_path in claude_artifacts))

    def test_pack_extended_for_one_harness_becomes_a_plugin_of_that_harness_only(self) -> None:
        """A common pack whose only agent-facing part is written for one harness reaches that harness alone."""
        self._write_core_only_pack()
        shared_extension_directory = self._root / "harnesses" / "claude" / "extensions" / "shared" / "hooks"
        shared_extension_directory.mkdir(parents=True)
        (shared_extension_directory / "module.ts").write_bytes(b"export const view = 1;\n")
        self.assertEqual(self._messages(), [])

        self.assertIn("shared", self._marketplace_names("claude", "marketplace/.claude-plugin/marketplace.json"))
        self.assertNotIn("shared", self._marketplace_names("codex", "marketplace/.agents/plugins/marketplace.json"))
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts
        self.assertFalse(any("/plugins/shared/" in artifact_path for artifact_path in codex_artifacts))

    def _write_imports(self, *declared_imports: tuple[str, str]) -> None:
        """Declare what the extension takes from elsewhere, as pairs of destination and source."""
        imports_document = {
            "imports": [{"to": destination, "from": source} for destination, source in declared_imports],
        }
        (self._extension_directory / "imports.json").write_text(json.dumps(imports_document), encoding="utf-8")

    def _write_core_module(self, content: bytes) -> None:
        """Give the sample pack a module that displays copy into themselves."""
        core_directory = self._root / "plugins" / "sample" / "core"
        core_directory.mkdir(exist_ok=True)
        (core_directory / "shared.ts").write_bytes(content)

    def test_extension_takes_files_from_a_pack(self) -> None:
        """What an extension imports is copied into the plugin of its harness, and the declaration is not."""
        self._write_core_module(b"export const shared = 1;\n")
        self._write_imports(("hooks/vendored-modules/sample", "pack:sample/core"))
        self.assertEqual(self._messages(), [])

        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts

        self.assertEqual(
            claude_artifacts["marketplace/plugins/sample/hooks/vendored-modules/sample/shared.ts"],
            b"export const shared = 1;\n",
        )
        self.assertNotIn("marketplace/plugins/sample/imports.json", claude_artifacts)
        self.assertFalse(any("vendored-modules" in artifact_path for artifact_path in codex_artifacts))

    def test_imported_file_changes_the_version(self) -> None:
        """A change of an imported source reaches the plugin, so it changes the plugin's version."""
        self._write_core_module(b"export const shared = 1;\n")
        self._write_imports(("hooks/vendored-modules/sample", "pack:sample/core"))
        first_version = self._manifest("claude", ".claude-plugin")["version"]

        self._write_core_module(b"export const shared = 2;\n")

        self.assertNotEqual(self._manifest("claude", ".claude-plugin")["version"], first_version)

    def test_copy_left_in_the_sources_is_not_deployed(self) -> None:
        """A copy somebody left in an extension's sources is never taken for a source."""
        stray_directory = self._extension_directory / "hooks" / "vendored-modules"
        stray_directory.mkdir()
        (stray_directory / "stale.ts").write_bytes(b"export const stale = 1;\n")

        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts

        self.assertFalse(any("stale.ts" in artifact_path for artifact_path in claude_artifacts))

    def test_extension_import_must_be_sound(self) -> None:
        """An extension takes only from packs and harness layers, only what exists, and only into a copies folder."""
        self._write_core_module(b"export const shared = 1;\n")
        self._write_imports(
            ("hooks/vendored-modules/shared", "shared:question-background/server"),
            ("hooks/vendored-modules/absent", "pack:sample/core/absent.ts"),
            ("hooks/helpers/shared.ts", "pack:sample/core/shared.ts"),
            ("scripts/vendored-modules/shared.ts", "pack:sample/core/shared.ts"),
        )
        self.assertCountEqual(
            self._messages(),
            [
                "'shared:question-background/server': the origin must be one of harness, pack",
                "'pack:sample/core/absent.ts': the source does not exist",
                "'hooks/helpers/shared.ts': the destination must lie inside a 'vendored-modules' folder",
                "'scripts/vendored-modules/shared.ts' is a place the deploy tool fills from the neutral sources",
            ],
        )


class HarnessRuleTests(unittest.TestCase):
    """Rules that a harness extension adds to a pack for that harness alone."""

    def setUp(self) -> None:
        """Create a sample repository whose pack has a rule of its own and none for a harness yet."""
        # Temporary directory that holds the sample repository.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the sample repository.
        self._root = Path(self._temporary_directory.name)

        # Directory of the rules only Codex gets for the sample pack.
        self._codex_rules_directory = self._root / "harnesses" / "codex" / "extensions" / "sample" / "rules"

        _write_repository(self._root)
        pack_rules_directory = self._root / "plugins" / "sample" / "rules"
        pack_rules_directory.mkdir()
        (pack_rules_directory / "conduct.md").write_text("# Conduct\n\nBe exact.\n", encoding="utf-8")
        self._codex_rules_directory.mkdir(parents=True)

    def _write_codex_rule(self, file_name: str, text: str) -> None:
        """Write one rule of the Codex extension of the sample pack."""
        (self._codex_rules_directory / file_name).write_text(text, encoding="utf-8")

    def _messages(self) -> list[str]:
        """Validate the sample repository and return the finding messages."""
        return [finding.message for finding in validate_repository(load_repository(self._root))]

    def test_rule_reaches_only_its_harness_in_that_harness_notation(self) -> None:
        """A rule of the Codex extension sits beside the pack's rules for Codex, expanded, and Claude Code lacks it."""
        self._write_codex_rule("sandbox.md", "# Sandbox\n\nRun {{adf:skill sample:inspect}} unsandboxed.\n")
        self.assertEqual(self._messages(), [])

        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts

        self.assertEqual(
            codex_artifacts["marketplace/plugins/sample/rules/sandbox.md"],
            b"# Sandbox\n\nRun $sample:inspect unsandboxed.\n",
        )
        self.assertIn("marketplace/plugins/sample/rules/conduct.md", codex_artifacts)
        self.assertIn("marketplace/plugins/sample/rules/conduct.md", claude_artifacts)
        self.assertNotIn("marketplace/plugins/sample/rules/sandbox.md", claude_artifacts)

    def test_rule_changes_the_version_of_its_harness_only(self) -> None:
        """Adding a rule for Codex changes the Codex plugin's version and leaves Claude Code's as it was."""
        def manifest_version(harness: str, manifest_directory: str) -> str:
            """Return the version of the sample pack's generated manifest for one harness."""
            artifacts = build_artifacts(load_repository(self._root), harness).artifacts
            return json.loads(artifacts[f"marketplace/plugins/sample/{manifest_directory}/plugin.json"])["version"]

        first_claude_version = manifest_version("claude", ".claude-plugin")
        first_codex_version = manifest_version("codex", ".codex-plugin")
        self._write_codex_rule("sandbox.md", "# Sandbox\n\nBuild outside the sandbox.\n")
        self.assertEqual(manifest_version("claude", ".claude-plugin"), first_claude_version)
        self.assertNotEqual(manifest_version("codex", ".codex-plugin"), first_codex_version)

    def test_rule_may_name_the_harness_but_no_machine_path(self) -> None:
        """Words of the harness are accepted in its rule; a path inside somebody's home is not."""
        self._write_codex_rule("sandbox.md", "Never touch `sandbox_workspace_write` in `~/.codex/config.toml`.\n")
        self.assertEqual(self._messages(), [])

        self._write_codex_rule("sandbox.md", "Read C:\\Users\\someone\\notes.md first.\n")
        self.assertEqual(self._messages(), ["a path inside a user's home directory in a rule"])

    def test_rule_placeholders_must_refer_to_something(self) -> None:
        """A placeholder in a rule of an extension is checked like one in a rule of the pack."""
        self._write_codex_rule("sandbox.md", "Run {{adf:skill sample:absent}} first.\n")
        self.assertEqual(self._messages(), ["the skill 'sample:absent' does not exist"])

    def test_rule_cannot_replace_a_rule_of_the_pack(self) -> None:
        """A rule of an extension may not take the name of one of the pack's rules."""
        self._write_codex_rule("conduct.md", "# Conduct\n\nBe vague.\n")
        self.assertEqual(
            self._messages(),
            ["the pack has a rule of the same name; give the codex extension's rule another name"],
        )

    def _write_overlay(self, harness: str, overlay: dict[str, object]) -> None:
        """Write the overlay of the sample pack for one harness."""
        overlay_path = self._root / "harnesses" / harness / "overlays" / "sample.json"
        overlay_path.parent.mkdir(parents=True, exist_ok=True)
        overlay_path.write_text(json.dumps(overlay), encoding="utf-8")

    def test_scoped_rule_leaves_the_instruction_file_for_claude_only(self) -> None:
        """A rule the Claude overlay limits to paths becomes a Claude Code rule with them; Codex still gets it whole."""
        self._write_overlay("claude", {"rules": {"conduct": {"paths": ["**/*.{h,cpp}", "**/*.Build.cs"]}}})
        self.assertEqual(self._messages(), [])

        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts

        self.assertEqual(
            claude_artifacts["rules/adf/sample/conduct.md"],
            (
                b'---\npaths:\n  - "**/*.{h,cpp}"\n  - "**/*.Build.cs"\n---\n\n'
                b"<!-- Rule of the sample pack, written by the deploy tool. Change the pack, not this file. -->\n\n"
                b"# Conduct\n\nBe exact.\n"
            ),
        )
        self.assertNotIn("marketplace/plugins/sample/rules/conduct.md", claude_artifacts)
        self.assertIn("marketplace/plugins/sample/rules/conduct.md", codex_artifacts)
        self.assertNotIn("rules/adf/sample/conduct.md", codex_artifacts)

    def test_overlay_rules_name_a_rule_and_give_paths_for_claude_only(self) -> None:
        """A path limit must name a rule of the pack and list patterns, and only Claude Code's overlay may hold one."""
        self._write_overlay("claude", {"rules": {"absent": {"paths": ["**/*.h"]}, "conduct": {"paths": []}}})
        self.assertEqual(
            self._messages(),
            [
                "'rules.absent' is not a rule of the pack",
                "'rules.conduct.paths' must be a non-empty list of glob patterns",
            ],
        )

        self._write_overlay("claude", {})
        self._write_overlay("codex", {"rules": {"conduct": {"paths": ["**/*.h"]}}})
        self.assertEqual(self._messages(), ["'rules' has no meaning for codex, which loads every rule"])

    def test_other_files_below_rules_are_still_refused(self) -> None:
        """Only Markdown files directly below 'rules/' are rules; anything else there is still refused."""
        (self._codex_rules_directory / "notes.txt").write_text("notes\n", encoding="utf-8")
        (self._codex_rules_directory / "nested").mkdir()
        (self._codex_rules_directory / "nested" / "deep.md").write_text("# Deep\n", encoding="utf-8")
        self.assertCountEqual(
            self._messages(),
            [
                "'rules/nested/deep.md' is a place the deploy tool fills from the neutral sources",
                "'rules/notes.txt' is a place the deploy tool fills from the neutral sources",
            ],
        )

    def test_pack_with_only_a_harness_rule_becomes_a_plugin_of_that_harness_only(self) -> None:
        """A pack whose only agent-facing part is a rule for Codex is generated for Codex alone."""
        core_directory = self._root / "plugins" / "shared" / "core"
        core_directory.mkdir(parents=True)
        manifest = {"$schema": _MANIFEST["$schema"], "name": "shared", "version": "1.0.0"}
        (core_directory.parent / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
        (core_directory / "shape.ts").write_bytes(b"export const shape = 1;\n")
        shared_rules_directory = self._root / "harnesses" / "codex" / "extensions" / "shared" / "rules"
        shared_rules_directory.mkdir(parents=True)
        (shared_rules_directory / "shape.md").write_text("# Shape\n\nKeep the shape.\n", encoding="utf-8")
        self.assertEqual(self._messages(), [])

        claude_artifacts = build_artifacts(load_repository(self._root), "claude").artifacts
        codex_artifacts = build_artifacts(load_repository(self._root), "codex").artifacts

        self.assertIn("marketplace/plugins/shared/rules/shape.md", codex_artifacts)
        self.assertFalse(any("/plugins/shared/" in artifact_path for artifact_path in claude_artifacts))


if __name__ == "__main__":
    unittest.main()
