"""Tests of planning, applying and rolling back a deploy. They need no harness.

Every test works on throw-away directories that stand in for the user data
area and the harness homes, and on a registrar that only remembers what it
was asked to do.

Run from the repository root:

    python -m unittest discover -s tests/deploy
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final
from unittest import mock

# Repository root, two levels above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent.parent

# The deploy modules import each other as top-level modules, as they do when run as a script.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy"))
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy" / "launchers"))
sys.path.insert(0, str(REPOSITORY_ROOT / "harnesses" / "antigravity" / "deploy" / "launchers"))

import adf_deploy  # noqa: E402
import adf_antigravity_hook  # noqa: E402
import adf_launch  # noqa: E402
import appliers  # noqa: E402
from appliers import ApplyError, apply_plan, previous_state  # noqa: E402
from desired_states import (  # noqa: E402
    EMPTY_STATE,
    DesiredState,
    Registration,
    build_desired_state,
    launcher_command,
)
from duplicates import find_duplicates  # noqa: E402
from json_documents import JsonDocumentError, load_json_document  # noqa: E402
from knowledge_files import KnowledgeError, load_knowledge_files  # noqa: E402
from locations import (  # noqa: E402
    HARNESS_FACTS_PATH,
    KNOWLEDGE_LESSON_INDEX_PATH,
    KNOWLEDGE_RULES_PATH,
    LAUNCHER_PATH,
    PENDING_RECORD_PATH,
    PREVIOUS_DIRECTORY,
    RECORD_PATH,
    RUNTIME_FACTS_PATH,
    Locations,
    resolve_locations,
)
from packs import load_repository  # noqa: E402
from plan_notes import harness_plan_notes  # noqa: E402
from planners import ACTION_ADD, ACTION_REMOVE, ACTION_UPDATE, Plan, build_plan  # noqa: E402
from python_commands import PYTHON_CANDIDATES, find_python_command  # noqa: E402
from records import (  # noqa: E402
    EMPTY_RECORD,
    RecordError,
    load_record,
    merged_record,
    record_of,
    save_record,
)
from registrars import Registrar  # noqa: E402
from selections import Selection, default_selection, problems_of, selected_repository  # noqa: E402

# Stand-in for the launcher source. The tests that run the real launcher import it instead.
_LAUNCHER_SOURCE: Final = b"# launcher\n"

# Every harness the temporary repositories are deployed to.
_BOTH_HARNESSES: Final = ("claude", "codex")

# A hook script that echoes its standard input and exits with a code of its own.
_ECHO_SCRIPT: Final = "import sys\n\nprint('seen:' + sys.stdin.read())\nsys.exit(7)\n"

# What the temporary repository states about the agent process of each harness.
_SESSION_FACTS: Final = {
    "claude": {
        "processNames": ["first-agent.exe", "first-agent"],
        "shellPidVariable": "FIRST_AGENT_PID",
        "shellSessionIdVariable": "FIRST_AGENT_SESSION",
        "recordsDirectory": "live",
    },
    "codex": {"processNames": ["second-agent"]},
}

# Where the agent of each harness of the temporary repository keeps what it remembers.
_MEMORY_FACTS: Final = {"claude": {"directories": ["notes/*/kept", "shared"]}}


def _write_repository(root: Path) -> None:
    """Create a repository with a pack of one skill and one role, and a pack of one hook."""
    review_directory = root / "plugins" / "review"
    (review_directory / "skills" / "inspect").mkdir(parents=True)
    (review_directory / "roles").mkdir()
    review_manifest = {
        "name": "review",
        "version": "1.0.0",
        "extensions": {"io.github.naotsun19b.adf": {"roles": ["checker"]}},
    }
    (review_directory / "plugin.json").write_text(json.dumps(review_manifest), encoding="utf-8")
    (review_directory / "skills" / "inspect" / "SKILL.md").write_text(
        "---\nname: inspect\ndescription: Inspect a target.\n---\n\nInspect it.\n",
        encoding="utf-8",
    )
    (review_directory / "roles" / "checker.md").write_text(
        "---\nname: checker\ndescription: Checks a target.\naccess: read-only\n---\n\nCheck it.\n",
        encoding="utf-8",
    )

    guard_directory = root / "plugins" / "guard"
    (guard_directory / "hooks").mkdir(parents=True)
    (guard_directory / "scripts").mkdir()
    guard_manifest = {
        "name": "guard",
        "version": "0.1.0",
        "extensions": {"io.github.naotsun19b.adf": {"hooks": "hooks/hooks.json"}},
    }
    hook = {"name": "echo", "event": "before-tool", "tool": "shell", "runtime": "python", "script": "scripts/echo.py"}
    (guard_directory / "plugin.json").write_text(json.dumps(guard_manifest), encoding="utf-8")
    (guard_directory / "hooks" / "hooks.json").write_text(json.dumps({"hooks": [hook]}), encoding="utf-8")
    (guard_directory / "scripts" / "echo.py").write_text(_ECHO_SCRIPT, encoding="utf-8")

    for harness, session_facts in _SESSION_FACTS.items():
        (root / "harnesses" / harness).mkdir(parents=True)
        (root / "harnesses" / harness / "harness.json").write_text(
            json.dumps({"session": session_facts, "memory": _MEMORY_FACTS.get(harness, {})}),
            encoding="utf-8",
        )


class FakeRegistrar:
    """A registrar that keeps registrations in memory instead of calling a harness."""

    def __init__(self) -> None:
        # Detail of every current registration, keyed by kind and name.
        self.registered: dict[tuple[str, str], str] = {}

        # Every call that changed something, in order, as "add <name>" or "remove <name>".
        self.calls: list[str] = []

    def is_current(self, registration: Registration) -> bool:
        """Return whether the registration exists exactly as described."""
        return self.registered.get((registration.kind, registration.name)) == registration.detail

    def is_present(self, registration: Registration) -> bool:
        """Return whether something is registered under the registration's name."""
        return (registration.kind, registration.name) in self.registered

    def add(self, registration: Registration) -> None:
        """Remember a registration."""
        self.registered[(registration.kind, registration.name)] = registration.detail
        self.calls.append(f"add {registration.name}")

    def remove(self, registration: Registration) -> None:
        """Forget a registration."""
        del self.registered[(registration.kind, registration.name)]
        self.calls.append(f"remove {registration.name}")


class InstallationTestCase(unittest.TestCase):
    """Base class that provides a temporary repository, temporary homes and a fake registrar."""

    def setUp(self) -> None:
        """Create the repository and the directories a deploy writes into."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that holds everything a test creates.
        self.sandbox = Path(temporary_directory.name).resolve()

        _write_repository(self.sandbox / "repository")

        # The loaded temporary repository.
        self.repository = load_repository(self.sandbox / "repository")

        # Roots below a temporary user home, so that nothing real is touched.
        self.locations: Locations = resolve_locations({}, self.sandbox / "home")

        # Registrar that only remembers what it was asked to do.
        self.registrar = FakeRegistrar()

    def desired(self, pack_names: tuple[str, ...] = ("guard", "review")) -> DesiredState:
        """Return the desired state for the given packs on both harnesses."""
        selection = Selection(harnesses=_BOTH_HARNESSES, pack_names=pack_names, skill_names=(), commands={})
        return build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            _LAUNCHER_SOURCE,
            knowledge_files=load_knowledge_files(self.locations),
        )

    def plan(self, desired_state: DesiredState) -> Plan:
        """Plan towards a desired state from what the records say is owned."""
        owned_record = merged_record(
            load_record(self.locations.adf_path(RECORD_PATH)),
            load_record(self.locations.adf_path(PENDING_RECORD_PATH)),
        )
        return build_plan(desired_state, owned_record, self.locations, self.registrar)

    def deploy(self, desired_state: DesiredState) -> Plan:
        """Plan and apply a desired state, and return the plan that was applied."""
        plan = self.plan(desired_state)
        committed_record = load_record(self.locations.adf_path(RECORD_PATH))
        apply_plan(plan, desired_state, committed_record, self.locations, self.registrar)
        return plan

    def managed_files(self) -> set[str]:
        """Return every file below the temporary home except the deploy state, as POSIX paths."""
        home_directory = self.sandbox / "home"
        return {
            file_path.relative_to(home_directory).as_posix()
            for file_path in home_directory.rglob("*")
            if file_path.is_file() and "/state/" not in file_path.as_posix()
        }

    def managed_content(self) -> dict[str, object]:
        """Return the content of every managed file, with JSON files parsed.

        A settings key that is removed and set again may end up in another
        position of its object, which changes the bytes but not the meaning.
        """
        managed_content: dict[str, object] = {}
        for file_path in self.managed_files():
            content = (self.sandbox / "home" / file_path).read_bytes()
            managed_content[file_path] = (json.loads(content) if file_path.endswith(".json") else content)

        return managed_content


class AntigravityTests(InstallationTestCase):
    """Deploy Antigravity alongside user hooks and verify the native protocol bridge."""

    def test_deploy_and_remove_preserve_user_hook(self) -> None:
        """Antigravity artifacts and named hook groups use the normal install record."""
        locations = resolve_locations({"ADF_ANTIGRAVITY_HOME": str(self.sandbox / "gemini")}, self.sandbox / "home")
        self.locations = locations
        hooks_path = locations.path_of("antigravity", "config/hooks.json")
        hooks_path.parent.mkdir(parents=True)
        hooks_path.write_text('{"mine":{"enabled":false}}', encoding="utf-8")
        desired_state = build_desired_state(self.repository, ("antigravity",), locations, _LAUNCHER_SOURCE)

        self.deploy(desired_state)
        hooks = json.loads(hooks_path.read_bytes())
        self.assertEqual(hooks["mine"], {"enabled": False})
        adf_groups = [group for key, group in hooks.items() if key.startswith("adf-")]
        self.assertTrue(adf_groups)
        self.assertEqual(adf_groups[0]["PreToolUse"][0]["matcher"], "^run_command$")
        self.assertEqual(self.plan(desired_state).change_count, 0)

        self.deploy(EMPTY_STATE)
        self.assertEqual(json.loads(hooks_path.read_bytes()), {"mine": {"enabled": False}})

    def test_translate_shell_denial(self) -> None:
        """A shared shell guard sees the native command and can deny it."""
        payload = {
            "hookEventName": "PreToolUse",
            "conversationId": "conversation",
            "toolCall": {"name": "run_command", "args": {"CommandLine": "git status"}},
        }
        hook_input = adf_antigravity_hook.neutral_input(payload)
        assert hook_input is not None
        self.assertEqual(hook_input["tool_input"]["command"], "git status")
        self.assertEqual(hook_input["session_id"], "conversation")
        output = {"hookSpecificOutput": {"permissionDecision": "deny", "permissionDecisionReason": "blocked"}}
        self.assertEqual(adf_antigravity_hook.native_output("PreToolUse", output), {
            "decision": "deny", "reason": "blocked",
        })


class DeployTests(InstallationTestCase):
    """Applying a desired state, and applying it again."""

    def test_renamed_file_is_gone_before_the_registrations_change(self) -> None:
        """A file the new state drops is removed before a registration is added.

        A harness or environment that loads the plugin on registration may resolve
        an import without an extension to the stale file of the old name.
        """
        scripts_directory = self.repository.root / "plugins" / "guard" / "scripts"
        (scripts_directory / "helper.ts").write_text("// old\n", encoding="utf-8")
        self.repository = load_repository(self.repository.root)
        self.deploy(self.desired())
        stale_path = self.locations.adf_path("dist/packs/guard/scripts/helper.ts")
        self.assertTrue(stale_path.is_file())

        (scripts_directory / "helper.ts").unlink()
        (scripts_directory / "helper.js").write_text("// new\n", encoding="utf-8")
        self.repository = load_repository(self.repository.root)
        stale_seen_by: list[str] = []
        recording_add = self.registrar.add

        def add_and_look(registration: Registration) -> None:
            """Register, noting whether the stale file was still there at that moment."""
            if stale_path.exists():
                stale_seen_by.append(registration.name)
            recording_add(registration)

        self.registrar.add = add_and_look  # type: ignore[method-assign]
        self.deploy(self.desired())

        self.assertTrue(any(call.startswith("add guard") for call in self.registrar.calls[-4:]))
        self.assertEqual(stale_seen_by, [])
        self.assertFalse(stale_path.exists())

    def test_first_deploy_writes_everything(self) -> None:
        """Files, settings keys, hook entries and registrations all arrive, in a safe order."""
        self.deploy(self.desired())
        managed_files = self.managed_files()
        self.assertIn(".adf/bin/adf_launch.py", managed_files)
        self.assertIn(".adf/dist/packs/guard/scripts/echo.py", managed_files)
        self.assertIn(".adf/dist/claude/marketplace/plugins/review/skills/inspect/SKILL.md", managed_files)
        self.assertIn(".adf/dist/codex/marketplace/plugins/review/.codex-plugin/plugin.json", managed_files)
        self.assertIn(".codex/agents/review-checker.toml", managed_files)

        claude_settings = json.loads((self.sandbox / "home/.claude/settings.json").read_text(encoding="utf-8"))
        self.assertEqual(claude_settings["enabledPlugins"], {"guard@adf": True, "review@adf": True})

        codex_hooks = json.loads((self.sandbox / "home/.codex/hooks.json").read_text(encoding="utf-8"))
        hook_group = codex_hooks["hooks"]["PreToolUse"][0]
        self.assertEqual(hook_group["matcher"], "Bash")
        self.assertEqual(
            hook_group["hooks"][0]["command"],
            'python "$HOME/.adf/bin/adf_launch.py" guard scripts/echo.py',
        )

        # A plugin can only be installed from a marketplace that is already registered.
        self.assertEqual(self.registrar.calls, ["add adf", "add adf", "add guard@adf", "add review@adf"])

    def test_codex_session_end_hook_uses_the_supported_timeout(self) -> None:
        """Deploy a SessionEnd hook with Codex's maximum timeout for that event."""
        hook_path = self.repository.root / "plugins/guard/hooks/hooks.json"
        hooks_document = json.loads(hook_path.read_text(encoding="utf-8"))
        hooks_document["hooks"].append({
            "name": "cleanup",
            "event": "session-end",
            "runtime": "python",
            "script": "scripts/echo.py",
        })
        hook_path.write_text(json.dumps(hooks_document), encoding="utf-8")
        self.repository = load_repository(self.repository.root)

        self.deploy(self.desired())

        codex_hooks = json.loads((self.sandbox / "home/.codex/hooks.json").read_text(encoding="utf-8"))
        self.assertEqual(codex_hooks["hooks"]["SessionEnd"][0]["hooks"][0]["timeout"], 3)
        self.assertEqual(codex_hooks["hooks"]["PreToolUse"][0]["hooks"][0]["timeout"], 30)

    def test_pack_bound_to_a_harness_is_installed_into_that_harness_only(self) -> None:
        """A pack that belongs to Claude Code is enabled there and never offered to Codex."""
        bound_pack_directory = self.sandbox / "repository/harnesses/claude/packs/band"
        bound_pack_directory.mkdir(parents=True)
        (bound_pack_directory / "plugin.json").write_text(
            json.dumps({"name": "band", "version": "1.0.0"}),
            encoding="utf-8",
        )
        self.repository = load_repository(self.sandbox / "repository")

        self.deploy(self.desired(pack_names=("band", "guard")))

        managed_files = self.managed_files()
        self.assertIn(".adf/dist/claude/marketplace/plugins/band/.claude-plugin/plugin.json", managed_files)
        self.assertFalse(any("/codex/marketplace/plugins/band/" in file_path for file_path in managed_files))
        claude_settings = json.loads((self.sandbox / "home/.claude/settings.json").read_text(encoding="utf-8"))
        self.assertEqual(claude_settings["enabledPlugins"], {"band@adf": True, "guard@adf": True})
        self.assertEqual(self.registrar.calls, ["add adf", "add adf", "add guard@adf"])

    def test_second_deploy_changes_nothing(self) -> None:
        """Deploying the same sources twice plans no change and leaves the record byte for byte the same."""
        self.deploy(self.desired())
        record_path = self.locations.adf_path(RECORD_PATH)
        first_record_bytes = record_path.read_bytes()
        second_plan = self.deploy(self.desired())
        self.assertEqual(second_plan.change_count, 0)
        self.assertEqual(record_path.read_bytes(), first_record_bytes)

    def test_changed_source_updates_only_the_changed_files(self) -> None:
        """Editing one skill updates that skill and the manifests that carry its content hash."""
        self.deploy(self.desired())
        skill_path = self.sandbox / "repository/plugins/review/skills/inspect/SKILL.md"
        skill_path.write_text(skill_path.read_text(encoding="utf-8") + "\nMore.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        plan = self.deploy(self.desired())
        self.assertTrue(all(operation.action == ACTION_UPDATE for operation in plan.file_operations))
        updated_paths = {operation.relative_path for operation in plan.file_operations}
        self.assertIn("dist/claude/marketplace/plugins/review/skills/inspect/SKILL.md", updated_paths)
        self.assertNotIn("dist/packs/guard/scripts/echo.py", updated_paths)

        # The Codex copy is refreshed because its version changed; Claude Code reads the files in place.
        self.assertEqual(self.registrar.calls[-1], "add review@adf")

    def test_deselected_pack_is_removed_and_nothing_else(self) -> None:
        """Dropping a pack removes its files and entries, and leaves the user's own untouched."""
        self.deploy(self.desired())
        settings_path = self.sandbox / "home/.claude/settings.json"
        settings = json.loads(settings_path.read_text(encoding="utf-8"))
        settings["model"] = "kept"
        settings_path.write_text(json.dumps(settings, indent=4), encoding="utf-8")
        own_agent_path = self.sandbox / "home/.codex/agents/mine.toml"
        own_agent_path.write_text('name = "mine"\n', encoding="utf-8")

        self.deploy(self.desired(pack_names=("review",)))
        managed_files = self.managed_files()
        self.assertFalse(any("/guard/" in file_path for file_path in managed_files))
        self.assertIn(".adf/dist/claude/marketplace/plugins/review/skills/inspect/SKILL.md", managed_files)
        self.assertTrue(own_agent_path.is_file())

        settings_text = settings_path.read_text(encoding="utf-8")
        self.assertEqual(json.loads(settings_text), {"enabledPlugins": {"review@adf": True}, "model": "kept"})
        self.assertIn('\n    "model"', settings_text, "the indentation of the user's file is kept")
        self.assertEqual(json.loads((self.sandbox / "home/.codex/hooks.json").read_text(encoding="utf-8")), {})
        self.assertEqual(self.registrar.calls[-1], "remove guard@adf")

    def test_empty_state_removes_everything_the_tool_wrote(self) -> None:
        """Applying the empty state leaves no file, entry or registration of the tool behind."""
        self.deploy(self.desired())
        self.deploy(EMPTY_STATE)
        self.assertEqual(self.managed_files(), {".claude/settings.json", ".codex/hooks.json"})
        self.assertEqual(json.loads((self.sandbox / "home/.claude/settings.json").read_text(encoding="utf-8")), {})
        self.assertEqual(self.registrar.registered, {})

        # The marketplace goes after the plugins that came from it.
        expected_calls = ["remove review@adf", "remove guard@adf", "remove adf", "remove adf"]
        self.assertEqual(self.registrar.calls[-4:], expected_calls)
        self.assertEqual(load_record(self.locations.adf_path(RECORD_PATH)), EMPTY_RECORD)


class ConflictTests(InstallationTestCase):
    """Things in the way that the tool did not write."""

    def test_unowned_file_blocks_the_deploy(self) -> None:
        """A file with other content at a managed path is a conflict, and nothing is written."""
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.parent.mkdir(parents=True)
        agent_path.write_text('name = "mine"\n', encoding="utf-8")
        desired_state = self.desired()
        plan = self.plan(desired_state)
        self.assertEqual(len(plan.conflicts), 1)
        self.assertIn("was not written by this tool", plan.conflicts[0])
        with self.assertRaises(ApplyError):
            apply_plan(plan, desired_state, EMPTY_RECORD, self.locations, self.registrar)

        self.assertEqual(self.managed_files(), {".codex/agents/review-checker.toml"})
        self.assertEqual(self.registrar.calls, [])

    def test_identical_unowned_file_is_adopted(self) -> None:
        """A file that already has the desired content is taken over without a change."""
        desired_state = self.desired()
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.parent.mkdir(parents=True)
        agent_path.write_bytes(desired_state.files[("codex", "agents/review-checker.toml")])
        plan = self.deploy(desired_state)
        self.assertNotIn("agents/review-checker.toml", {operation.relative_path for operation in plan.file_operations})
        new_record = load_record(self.locations.adf_path(RECORD_PATH))
        self.assertIn(("codex", "agents/review-checker.toml"), new_record.file_hashes)

    def test_unowned_settings_value_blocks_the_deploy(self) -> None:
        """A key the user set to another value is a conflict, not something to overwrite."""
        settings_path = self.sandbox / "home/.claude/settings.json"
        settings_path.parent.mkdir(parents=True)
        settings_path.write_text(json.dumps({"enabledPlugins": {"review@adf": False}}), encoding="utf-8")
        plan = self.plan(self.desired())
        self.assertTrue(any("enabledPlugins.review@adf is set to False" in conflict for conflict in plan.conflicts))

    def test_broken_settings_file_blocks_the_deploy(self) -> None:
        """A settings file that is not valid JSON is reported and left untouched."""
        settings_path = self.sandbox / "home/.claude/settings.json"
        settings_path.parent.mkdir(parents=True)
        settings_path.write_text("{ broken", encoding="utf-8")
        plan = self.plan(self.desired())
        self.assertTrue(any("cannot be read as JSON" in conflict for conflict in plan.conflicts))
        self.assertEqual(settings_path.read_text(encoding="utf-8"), "{ broken")

    def test_plugin_enabled_from_another_marketplace_is_a_duplicate(self) -> None:
        """The same plugin name enabled from two marketplaces is reported for both harnesses."""
        settings_path = self.sandbox / "home/.claude/settings.json"
        settings_path.parent.mkdir(parents=True)
        settings_path.write_text(
            json.dumps({"enabledPlugins": {"review@old": True, "guard@old": False, "other@old": True}}),
            encoding="utf-8",
        )
        config_path = self.sandbox / "home/.codex/config.toml"
        config_path.parent.mkdir(parents=True)
        config_path.write_text('[plugins."guard@old"]\nenabled = true\n', encoding="utf-8")
        duplicates = find_duplicates(self.desired(), self.locations)
        self.assertEqual(len(duplicates), 2)
        self.assertIn("Claude Code already has plugin review@old enabled", duplicates[0])
        self.assertIn("Codex already has plugin guard@old enabled", duplicates[1])

    def test_edited_owned_file_is_overwritten_with_a_warning(self) -> None:
        """An owned file that was edited by hand is replaced, and the plan says so."""
        desired_state = self.desired()
        self.deploy(desired_state)
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.write_text("edited by hand\n", encoding="utf-8")
        plan = self.deploy(desired_state)
        self.assertTrue(any("was edited after the last deploy" in warning for warning in plan.warnings))
        self.assertEqual(agent_path.read_bytes(), desired_state.files[("codex", "agents/review-checker.toml")])


class RollbackTests(InstallationTestCase):
    """Going back to what the last deploy replaced."""

    def change_sources(self) -> None:
        """Change the role and the skill of the review pack, so that a deploy has several files to replace."""
        for source_path in ("plugins/review/roles/checker.md", "plugins/review/skills/inspect/SKILL.md"):
            file_path = self.sandbox / "repository" / source_path
            file_path.write_text(file_path.read_text(encoding="utf-8") + "\nMore.\n", encoding="utf-8")

        self.repository = load_repository(self.sandbox / "repository")

    def roll_back(self) -> DesiredState:
        """Apply the state the last deploy replaced and return that state."""
        restored_state = previous_state(self.locations)
        self.assertIsNotNone(restored_state)
        assert restored_state is not None
        self.deploy(restored_state)
        return restored_state

    def stop_deploy_at_second_file(self, desired_state: DesiredState) -> None:
        """Start a deploy and make it fail when it is about to write its second file."""
        write_file = appliers._write_file
        written_paths: list[Path] = []

        def write_first_file_only(file_path: Path, content: bytes) -> None:
            """Write the first file and fail from the second one on."""
            if written_paths:
                raise OSError("the deploy was stopped")

            written_paths.append(file_path)
            write_file(file_path, content)

        with mock.patch.object(appliers, "_write_file", write_first_file_only):
            with self.assertRaises(OSError):
                self.deploy(desired_state)

        self.assertEqual(len(written_paths), 1)
        self.assertTrue(self.locations.adf_path(PENDING_RECORD_PATH).is_file())

    def check_overwritten_edit_comes_back(self, should_change_sources: bool) -> None:
        """Deploy over an owned file that was edited by hand, roll back and expect the edit to be there again."""
        self.deploy(self.desired())
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.write_bytes(b"edited by hand\n")
        files_before = self.managed_content()
        if should_change_sources:
            self.change_sources()

        self.deploy(self.desired())
        self.assertNotEqual(agent_path.read_bytes(), b"edited by hand\n")
        restored_state = self.roll_back()
        self.assertEqual(restored_state.notes, ())
        self.assertEqual(self.managed_content(), files_before)

    def test_rollback_restores_the_replaced_state(self) -> None:
        """After a rollback the files, entries and registrations are those of the deploy before."""
        self.deploy(self.desired())
        files_before = self.managed_content()
        registrations_before = dict(self.registrar.registered)
        self.deploy(self.desired(pack_names=("review",)))

        restored_state = previous_state(self.locations)
        self.assertIsNotNone(restored_state)
        assert restored_state is not None
        self.assertEqual(restored_state.notes, ())
        self.deploy(restored_state)
        files_after = self.managed_content()
        self.assertEqual(files_after, files_before)
        self.assertEqual(self.registrar.registered, registrations_before)

    def test_rollback_of_the_first_deploy_removes_it(self) -> None:
        """The state before the first deploy is the empty one."""
        self.deploy(self.desired())
        restored_state = previous_state(self.locations)
        assert restored_state is not None
        self.deploy(restored_state)
        self.assertEqual(self.registrar.registered, {})
        self.assertFalse(any(file_path.startswith(".adf/dist/") for file_path in self.managed_files()))

    def test_nothing_to_roll_back_before_any_deploy(self) -> None:
        """Without a kept generation there is no previous state."""
        self.assertIsNone(previous_state(self.locations))

    def test_rollback_restores_an_edit_that_the_same_sources_overwrote(self) -> None:
        """An edit made by hand comes back when the deploy that replaced it wrote the recorded content again."""
        self.check_overwritten_edit_comes_back(should_change_sources=False)

    def test_rollback_restores_an_edit_that_changed_sources_overwrote(self) -> None:
        """An edit made by hand comes back when the deploy that replaced it wrote new content."""
        self.check_overwritten_edit_comes_back(should_change_sources=True)

    def test_rollback_removes_a_file_the_deploy_put_back(self) -> None:
        """An owned file that was missing before the deploy is missing again after the rollback."""
        self.deploy(self.desired())
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.unlink()
        files_before = self.managed_content()
        self.change_sources()
        self.deploy(self.desired())
        self.assertTrue(agent_path.is_file())
        self.roll_back()
        self.assertEqual(self.managed_content(), files_before)

    def test_rollback_leaves_a_file_edited_after_the_deploy(self) -> None:
        """A file the deploy did not touch and that was edited since is reported and left as it is."""
        self.deploy(self.desired())
        self.deploy(self.desired(pack_names=("review",)))
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.write_bytes(b"edited by hand\n")

        restored_state = previous_state(self.locations)
        assert restored_state is not None
        self.assertEqual(len(restored_state.notes), 1)
        self.assertIn("left as it is", restored_state.notes[0])
        self.deploy(restored_state)
        self.assertEqual(agent_path.read_bytes(), b"edited by hand\n")

    def test_rollback_reads_a_generation_kept_without_the_list_of_files(self) -> None:
        """A generation an earlier version of the tool kept names content by the recorded hash and still restores."""
        self.deploy(self.desired())
        files_before = self.managed_content()
        self.change_sources()
        self.deploy(self.desired())
        (self.locations.adf_path(PREVIOUS_DIRECTORY) / "kept-files.json").unlink()

        restored_state = self.roll_back()
        self.assertEqual(restored_state.notes, ())
        self.assertEqual(self.managed_content(), files_before)

    def test_rollback_after_a_continued_deploy_returns_to_the_state_before_the_first_attempt(self) -> None:
        """A deploy that finishes one that stopped half-way keeps what the stopped one had already replaced."""
        self.deploy(self.desired())
        files_before = self.managed_content()
        registrations_before = dict(self.registrar.registered)
        self.change_sources()
        desired_state = self.desired()
        self.stop_deploy_at_second_file(desired_state)
        self.deploy(desired_state)
        self.assertFalse(self.locations.adf_path(PENDING_RECORD_PATH).exists())
        self.assertNotEqual(self.managed_content(), files_before)

        restored_state = self.roll_back()
        self.assertEqual(restored_state.notes, ())
        self.assertEqual(self.managed_content(), files_before)
        self.assertEqual(self.registrar.registered, registrations_before)

    def test_rollback_of_an_unfinished_deploy_returns_to_the_state_before_it(self) -> None:
        """Rolling back instead of continuing restores every file, and a second rollback has nothing left to do."""
        self.deploy(self.desired())
        files_before = self.managed_content()
        self.change_sources()
        self.stop_deploy_at_second_file(self.desired())
        self.roll_back()
        self.assertEqual(self.managed_content(), files_before)
        self.assertFalse(self.locations.adf_path(PENDING_RECORD_PATH).exists())

        state_after_rollback = previous_state(self.locations)
        assert state_after_rollback is not None
        self.assertEqual(self.plan(state_after_rollback).change_count, 0)

    def test_interrupted_deploy_still_owns_what_it_wrote(self) -> None:
        """Files written by a deploy that stopped half-way are owned, so the next one can replace them."""
        interrupted_state = self.desired()
        save_record(record_of(interrupted_state), self.locations.adf_path(PENDING_RECORD_PATH))
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.parent.mkdir(parents=True)
        agent_path.write_bytes(interrupted_state.files[("codex", "agents/review-checker.toml")])

        role_path = self.sandbox / "repository/plugins/review/roles/checker.md"
        role_path.write_text(role_path.read_text(encoding="utf-8") + "\nMore.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        desired_state = self.desired()
        plan = self.deploy(desired_state)
        self.assertEqual(plan.conflicts, ())
        self.assertNotEqual(desired_state.files, interrupted_state.files)
        self.assertEqual(agent_path.read_bytes(), desired_state.files[("codex", "agents/review-checker.toml")])
        self.assertFalse(self.locations.adf_path(PENDING_RECORD_PATH).exists())

    def test_interrupted_deploy_does_not_own_what_it_never_wrote(self) -> None:
        """A file someone else put where an unfinished deploy was going to write stays theirs."""
        save_record(record_of(self.desired()), self.locations.adf_path(PENDING_RECORD_PATH))
        agent_path = self.sandbox / "home/.codex/agents/review-checker.toml"
        agent_path.parent.mkdir(parents=True)
        agent_path.write_text("written by someone else\n", encoding="utf-8")

        self.assertEqual(len(self.plan(self.desired()).conflicts), 1)
        removal_plan = self.plan(EMPTY_STATE)
        self.assertEqual(removal_plan.file_operations, ())
        self.assertEqual(removal_plan.conflicts, ())

    def test_interrupted_update_leaves_one_entry_per_registration(self) -> None:
        """A registration both records hold with another version is owned once, so it is removed once."""
        committed_record = record_of(self.desired())
        skill_path = self.sandbox / "repository/plugins/review/skills/inspect/SKILL.md"
        skill_path.write_text(skill_path.read_text(encoding="utf-8") + "\nMore.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        pending_record = record_of(self.desired())
        self.assertNotEqual(committed_record.registrations, pending_record.registrations)

        united_record = merged_record(committed_record, pending_record)
        self.assertEqual(united_record.registrations, committed_record.registrations)
        self.assertEqual(united_record.json_keys, committed_record.json_keys)
        self.assertEqual(united_record.json_list_items, committed_record.json_list_items)


class RuleBlockTests(InstallationTestCase):
    """The block of pack rules in the instruction file of each harness."""

    # Text the user keeps in an instruction file, saved with Windows line endings.
    _USER_TEXT: Final = b"# Mine\r\n\r\nKeep this.\r\n"

    def setUp(self) -> None:
        """Give the review pack one rule that names a skill."""
        super().setUp()

        # The rule every session should read.
        self.rule_path = self.sandbox / "repository/plugins/review/rules/conduct.md"

        self.rule_path.parent.mkdir()
        self.rule_path.write_text("# Conduct\n\nRun {{adf:skill review:inspect}} before answering.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")

        # Instruction file of Claude Code below the temporary home.
        self.claude_file = self.sandbox / "home/.claude/CLAUDE.md"

        # Instruction file of Codex below the temporary home.
        self.codex_file = self.sandbox / "home/.codex/AGENTS.md"

    def test_rules_reach_both_instruction_files(self) -> None:
        """Claude Code imports the generated rule file, and Codex gets the rule text itself."""
        self.deploy(self.desired())
        self.assertEqual(
            self.claude_file.read_text(encoding="utf-8").splitlines()[0::2],
            ["<!-- BEGIN ADF RULES -->", "@~/.adf/dist/claude/marketplace/plugins/review/rules/conduct.md"],
        )
        generated_rule = self.sandbox / "home/.adf/dist/claude/marketplace/plugins/review/rules/conduct.md"
        self.assertIn("Run /review:inspect before answering.", generated_rule.read_text(encoding="utf-8"))

        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertTrue(codex_text.startswith("<!-- BEGIN ADF RULES -->\n"))
        self.assertTrue(codex_text.endswith("<!-- END ADF RULES -->\n"))
        self.assertIn("# Conduct\n\nRun $review:inspect before answering.\n", codex_text)

    def test_conditional_rule_keeps_expanded_body_at_indexed_path(self) -> None:
        """Codex points to the deployed rule while Claude keeps its import."""
        self.rule_path.write_text(
            "<!-- read-when: Before review -->\n" + self.rule_path.read_text(encoding="utf-8"),
            encoding="utf-8",
        )
        self.deploy(self.desired())
        installed_rule = self.sandbox / "home/.adf/dist/codex/marketplace/plugins/review/rules/conduct.md"
        instructions = self.codex_file.read_text(encoding="utf-8")
        self.assertIn(f"Before review → `{installed_rule.as_posix()}`", instructions)
        self.assertNotIn("$review:inspect", instructions)
        self.assertIn("$review:inspect", installed_rule.read_text(encoding="utf-8"))
        self.assertIn("@~/.adf/dist/claude/", self.claude_file.read_text(encoding="utf-8"))

    def test_large_rules_are_pointed_out_for_codex(self) -> None:
        """Rules count towards the size of the Codex instruction file; small ones produce no note."""
        desired_state = self.desired()
        self.assertEqual(harness_plan_notes(self.plan(desired_state), desired_state, self.locations), ())
        self.rule_path.write_text("# Conduct\n\n" + "Be brief. " * 3500, encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        desired_state = self.desired()
        size_notes = harness_plan_notes(self.plan(desired_state), desired_state, self.locations)
        self.assertEqual(len(size_notes), 1)
        self.assertTrue(size_notes[0].startswith("codex: "))
        self.assertIn("bytes over the 32768 bytes", size_notes[0])

    def test_second_deploy_changes_nothing(self) -> None:
        """A block that is already there is left alone, and the record reads back as it was stored."""
        self.deploy(self.desired())
        self.assertEqual(self.deploy(self.desired()).change_count, 0)
        self.assertEqual(load_record(self.locations.adf_path(RECORD_PATH)), record_of(self.desired()))

    def test_text_of_the_user_is_kept_byte_for_byte(self) -> None:
        """The block is appended in the file's own line endings and leaves no trace when it goes."""
        self.claude_file.parent.mkdir(parents=True)
        self.claude_file.write_bytes(self._USER_TEXT)
        self.deploy(self.desired())
        deployed_bytes = self.claude_file.read_bytes()
        self.assertTrue(deployed_bytes.startswith(self._USER_TEXT + b"\r\n<!-- BEGIN ADF RULES -->\r\n"))
        self.assertNotIn(b"-->\n", deployed_bytes.replace(b"\r\n", b""))

        self.deploy(EMPTY_STATE)
        self.assertEqual(self.claude_file.read_bytes(), self._USER_TEXT)

    def test_changed_rule_rewrites_only_the_block_that_carries_it(self) -> None:
        """Codex holds the rule text, so its block changes; Claude Code's import line stays as it is."""
        self.deploy(self.desired())
        self.rule_path.write_text("# Conduct\n\nBe brief.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        plan = self.deploy(self.desired())
        self.assertEqual(
            [(operation.action, operation.text_block.root_key) for operation in plan.text_block_operations],
            [(ACTION_UPDATE, "codex")],
        )
        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertIn("Be brief.", codex_text)
        self.assertNotIn("before answering", codex_text)
        self.assertEqual(codex_text.count("<!-- BEGIN ADF RULES -->"), 1)

    def test_pack_without_rules_takes_the_block_away(self) -> None:
        """Dropping the only pack with rules removes the block and keeps the user's text."""
        self.codex_file.parent.mkdir(parents=True)
        self.codex_file.write_bytes(b"# Mine\n")
        self.deploy(self.desired())
        plan = self.deploy(self.desired(pack_names=("guard",)))
        self.assertEqual({operation.action for operation in plan.text_block_operations}, {ACTION_REMOVE})
        self.assertEqual(self.codex_file.read_bytes(), b"# Mine\n")

    def test_block_the_tool_did_not_write_blocks_the_deploy(self) -> None:
        """Markers with other content that the record does not know are a conflict, and nothing is written."""
        self.claude_file.parent.mkdir(parents=True)
        foreign_bytes = b"<!-- BEGIN ADF RULES -->\nmine\n<!-- END ADF RULES -->\n"
        self.claude_file.write_bytes(foreign_bytes)
        desired_state = self.desired()
        plan = self.plan(desired_state)
        self.assertTrue(any("was not written by this tool" in conflict for conflict in plan.conflicts))
        with self.assertRaises(ApplyError):
            apply_plan(plan, desired_state, EMPTY_RECORD, self.locations, self.registrar)

        self.assertEqual(self.claude_file.read_bytes(), foreign_bytes)

    def test_markers_that_do_not_pair_up_block_the_deploy(self) -> None:
        """A file with half a block is never written: where the block ends would be a guess."""
        self.deploy(self.desired())
        broken_bytes = self.claude_file.read_bytes().replace(b"<!-- END ADF RULES -->\n", b"")
        self.claude_file.write_bytes(broken_bytes)
        plan = self.plan(self.desired())
        self.assertTrue(any("do not form one pair" in conflict for conflict in plan.conflicts))
        self.assertEqual(self.plan(EMPTY_STATE).text_block_operations[0].text_block.root_key, "codex")
        self.assertEqual(self.claude_file.read_bytes(), broken_bytes)

    def test_edited_block_is_written_again_with_a_warning(self) -> None:
        """An owned block that was changed by hand is restored, and the plan says so."""
        self.deploy(self.desired())
        edited_text = self.claude_file.read_text(encoding="utf-8").replace("conduct.md", "other.md")
        self.claude_file.write_text(edited_text, encoding="utf-8", newline="\n")
        plan = self.deploy(self.desired())
        self.assertTrue(any("was edited after the last deploy" in warning for warning in plan.warnings))
        self.assertIn("rules/conduct.md", self.claude_file.read_text(encoding="utf-8"))

    def test_edited_block_is_left_alone_when_it_is_no_longer_wanted(self) -> None:
        """Removing never deletes what the user changed inside the block."""
        self.deploy(self.desired())
        edited_text = self.claude_file.read_text(encoding="utf-8").replace("conduct.md", "other.md")
        self.claude_file.write_text(edited_text, encoding="utf-8", newline="\n")
        plan = self.deploy(EMPTY_STATE)
        self.assertTrue(any("is left alone" in warning for warning in plan.warnings))
        self.assertEqual(self.claude_file.read_text(encoding="utf-8"), edited_text)

    def test_rollback_restores_the_block(self) -> None:
        """Going back brings the block of the deploy before."""
        self.deploy(self.desired())
        codex_text_before = self.codex_file.read_text(encoding="utf-8")
        self.rule_path.write_text("# Conduct\n\nBe brief.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        self.deploy(self.desired())

        restored_state = previous_state(self.locations)
        assert restored_state is not None
        self.deploy(restored_state)
        self.assertEqual(self.codex_file.read_text(encoding="utf-8"), codex_text_before)


class KnowledgeBlockTests(InstallationTestCase):
    """The block of the user's own knowledge in the instruction file of each harness."""

    # Rules the user keeps for every session.
    _RULES_TEXT: Final = "# My rules\n\nAnswer briefly.\n"

    # Index of the lessons the user keeps.
    _INDEX_TEXT: Final = "# Lessons\n\n- When a link fails: lessons/linking.md\n"

    # Line a harness that gets the text of the knowledge gets in place of the index.
    _INDEX_POINTER: Final = (
        "教訓の索引は `~/.adf/knowledge/lessons/index.md` にある。作業を始める前にこの索引を読み、"
        "これからする作業に当たる行があれば、その行が示すファイルだけを読む。"
        "それがカテゴリの目次なら、同じようにその中の当たる行の教訓だけを読む。"
    )

    def setUp(self) -> None:
        """Name the knowledge files and the instruction files below the temporary home."""
        super().setUp()

        # The user's rules below the temporary user data area.
        self.rules_file = self.locations.adf_path(KNOWLEDGE_RULES_PATH)

        # The user's index of lessons below the temporary user data area.
        self.index_file = self.locations.adf_path(KNOWLEDGE_LESSON_INDEX_PATH)

        # Instruction file of Claude Code below the temporary home.
        self.claude_file = self.sandbox / "home/.claude/CLAUDE.md"

        # Instruction file of Codex below the temporary home.
        self.codex_file = self.sandbox / "home/.codex/AGENTS.md"

    def _write_knowledge(self, rules_text: str | None, index_text: str | None) -> None:
        """Write the knowledge files that are given, with line feeds."""
        for knowledge_file, text in ((self.rules_file, rules_text), (self.index_file, index_text)):
            if text is None:
                continue

            knowledge_file.parent.mkdir(parents=True, exist_ok=True)
            knowledge_file.write_text(text, encoding="utf-8", newline="\n")

    def test_no_knowledge_means_no_block(self) -> None:
        """Without knowledge files, and with blank ones, nothing is written into an instruction file."""
        self.assertEqual(self.desired().text_blocks, ())
        self._write_knowledge("\n  \n", "")
        self.assertEqual(self.desired().text_blocks, ())

    def test_knowledge_reaches_both_instruction_files(self) -> None:
        """Claude Code imports both files; Codex gets the text of the rules, then a line that points to the index."""
        self._write_knowledge(self._RULES_TEXT, self._INDEX_TEXT)
        self.deploy(self.desired())
        self.assertEqual(
            self.claude_file.read_text(encoding="utf-8").splitlines()[0::2],
            ["<!-- BEGIN ADF KNOWLEDGE -->", "@~/.adf/knowledge/rules.md", "<!-- END ADF KNOWLEDGE -->"],
        )
        self.assertIn("@~/.adf/knowledge/lessons/index.md\n", self.claude_file.read_text(encoding="utf-8"))

        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertTrue(codex_text.startswith("<!-- BEGIN ADF KNOWLEDGE -->\n"))
        expected_end = "\n\n" + self._RULES_TEXT + "\n" + self._INDEX_POINTER + "\n<!-- END ADF KNOWLEDGE -->\n"
        self.assertTrue(codex_text.endswith(expected_end))
        self.assertNotIn("lessons/linking.md", codex_text)

    def test_index_of_lessons_is_expanded_for_claude_and_pointed_to_for_the_others(self) -> None:
        """Only Claude Code carries the index itself; Codex and Copilot get the same line that points to it."""
        self._write_knowledge(self._RULES_TEXT, self._INDEX_TEXT)
        selection = Selection(
            harnesses=("claude", "codex", "copilot"),
            pack_names=("guard", "review"),
            skill_names=(),
            commands={},
        )
        desired_state = build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            _LAUNCHER_SOURCE,
            knowledge_files=load_knowledge_files(self.locations),
        )
        self.deploy(desired_state)

        self.assertIn("@~/.adf/knowledge/lessons/index.md\n", self.claude_file.read_text(encoding="utf-8"))
        copilot_file = self.sandbox / "home/.copilot/copilot-instructions.md"
        for instruction_file in (self.codex_file, copilot_file):
            instruction_text = instruction_file.read_text(encoding="utf-8")
            self.assertIn("Answer briefly.", instruction_text)
            self.assertIn(self._INDEX_POINTER + "\n", instruction_text)
            self.assertNotIn("lessons/linking.md", instruction_text)

    def test_changed_index_of_lessons_leaves_codex_as_it_is(self) -> None:
        """Codex reads the index from its file, so a new line in it needs no deploy."""
        self._write_knowledge(self._RULES_TEXT, self._INDEX_TEXT)
        self.deploy(self.desired())
        self._write_knowledge(None, self._INDEX_TEXT + "- When a test hangs: lessons/hangs.md\n")
        self.assertEqual(self.plan(self.desired()).change_count, 0)

    def test_only_the_files_that_exist_are_named(self) -> None:
        """An index without rules is imported alone."""
        self._write_knowledge(None, self._INDEX_TEXT)
        self.deploy(self.desired())
        claude_text = self.claude_file.read_text(encoding="utf-8")
        self.assertIn("@~/.adf/knowledge/lessons/index.md\n", claude_text)
        self.assertNotIn("rules.md", claude_text)

    def test_knowledge_follows_the_rules_of_the_packs(self) -> None:
        """Both blocks live in one file, the rules of the packs first, and each goes without the other."""
        rule_path = self.sandbox / "repository/plugins/review/rules/conduct.md"
        rule_path.parent.mkdir()
        rule_path.write_text("# Conduct\n\nBe exact.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        self._write_knowledge(self._RULES_TEXT, None)
        self.deploy(self.desired())
        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertLess(codex_text.index("<!-- END ADF RULES -->"), codex_text.index("<!-- BEGIN ADF KNOWLEDGE -->"))

        self.rules_file.unlink()
        plan = self.deploy(self.desired())
        self.assertEqual(
            [(operation.action, operation.text_block.name) for operation in plan.text_block_operations],
            [(ACTION_REMOVE, "KNOWLEDGE"), (ACTION_REMOVE, "KNOWLEDGE")],
        )
        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertTrue(codex_text.endswith("Be exact.\n<!-- END ADF RULES -->\n"))
        self.assertNotIn("KNOWLEDGE", codex_text)

    def test_changed_knowledge_rewrites_only_the_block_that_carries_it(self) -> None:
        """Codex holds the text, so its block changes; Claude Code's import line stays as it is."""
        self._write_knowledge(self._RULES_TEXT, None)
        self.deploy(self.desired())
        self.assertEqual(self.deploy(self.desired()).change_count, 0)

        self._write_knowledge("# My rules\n\nAnswer at length.\n", None)
        plan = self.deploy(self.desired())
        self.assertEqual(
            [(operation.action, operation.text_block.root_key) for operation in plan.text_block_operations],
            [(ACTION_UPDATE, "codex")],
        )
        self.assertIn("Answer at length.", self.codex_file.read_text(encoding="utf-8"))

    def test_line_endings_of_a_knowledge_file_do_not_reach_the_block(self) -> None:
        """A file saved by a Windows editor, with a byte order mark, gives the same block as one with line feeds."""
        self._write_knowledge(self._RULES_TEXT, None)
        expected_blocks = self.desired().text_blocks
        self.rules_file.write_bytes(b"\xef\xbb\xbf" + self._RULES_TEXT.replace("\n", "\r\n").encode("utf-8"))
        self.assertEqual(self.desired().text_blocks, expected_blocks)
        self.deploy(self.desired())
        self.assertEqual(self.deploy(self.desired()).change_count, 0)

    def test_knowledge_files_stay_when_everything_is_removed(self) -> None:
        """The files are the user's: removing the installation cuts the blocks and leaves the files."""
        self.codex_file.parent.mkdir(parents=True)
        self.codex_file.write_bytes(b"# Mine\n")
        self._write_knowledge(self._RULES_TEXT, self._INDEX_TEXT)
        self.deploy(self.desired())
        self.deploy(EMPTY_STATE)
        self.assertEqual(self.codex_file.read_bytes(), b"# Mine\n")
        self.assertEqual(self.rules_file.read_text(encoding="utf-8"), self._RULES_TEXT)
        self.assertEqual(self.index_file.read_text(encoding="utf-8"), self._INDEX_TEXT)

    def test_marker_line_in_a_knowledge_file_is_refused(self) -> None:
        """Text that would end a managed block in the middle is never handed on."""
        self._write_knowledge("# My rules\n\n  <!-- END ADF KNOWLEDGE -->\n", None)
        with self.assertRaises(KnowledgeError) as raised:
            self.desired()

        self.assertIn("line 3 reads as a marker", str(raised.exception))

    def test_knowledge_that_is_not_text_is_refused(self) -> None:
        """A file that is not UTF-8 stops the deploy instead of reaching a session garbled."""
        self.rules_file.parent.mkdir(parents=True)
        self.rules_file.write_bytes(b"\xff\xfe\x00rules")
        with self.assertRaises(KnowledgeError):
            self.desired()


class CodexInstructionSizeTests(InstallationTestCase):
    """The note on how close the whole Codex instruction file comes to the size at which Codex warns."""

    def setUp(self) -> None:
        """Write the user's rules, so that the deploy writes a block into the Codex instruction file."""
        super().setUp()
        rules_file = self.locations.adf_path(KNOWLEDGE_RULES_PATH)
        rules_file.parent.mkdir(parents=True)
        rules_file.write_text("# My rules\n\nAnswer briefly.\n", encoding="utf-8", newline="\n")

        # Instruction file of Codex below the temporary home.
        self.codex_file = self.sandbox / "home/.codex/AGENTS.md"

        # Configuration of Codex below the temporary home.
        self.config_file = self.sandbox / "home/.codex/config.toml"

        self.codex_file.parent.mkdir(parents=True)

    def _write_own_text(self, byte_count: int) -> None:
        """Write the user's own text of about the given size into the Codex instruction file, with Japanese in it."""
        own_line = "自分で書いた決まり。\n"
        line_count = byte_count // len(own_line.encode("utf-8"))
        self.codex_file.write_text(own_line * line_count, encoding="utf-8", newline="\n")

    def _notes_and_written_size(self) -> tuple[tuple[str, ...], int]:
        """Return the notes the plan gives, then the trimmed size of the instruction file the deploy writes."""
        desired_state = self.desired()
        plan = self.plan(desired_state)
        notes = harness_plan_notes(plan, desired_state, self.locations)
        committed_record = load_record(self.locations.adf_path(RECORD_PATH))
        apply_plan(plan, desired_state, committed_record, self.locations, self.registrar)
        return (notes, len(self.codex_file.read_text(encoding="utf-8").strip().encode("utf-8")))

    def test_small_file_gets_no_note(self) -> None:
        """A file far below the default size is not pointed out."""
        notes, _written_size = self._notes_and_written_size()
        self.assertEqual(notes, ())

    def test_file_over_the_default_size_is_pointed_out_with_the_whole_file_measured(self) -> None:
        """The user's own text counts, and the note says that Codex warns rather than cuts."""
        self._write_own_text(40000)
        notes, written_size = self._notes_and_written_size()
        self.assertEqual(len(notes), 1)
        self.assertIn(f"comes to {written_size} bytes, {written_size - 32768} bytes over the 32768 bytes", notes[0])
        self.assertIn("(Codex's default)", notes[0])
        self.assertIn("Codex still reads all of it, but warns at the start of every session", notes[0])
        self.assertTrue(notes[0].startswith("codex: "))

    def test_file_close_to_the_default_size_says_how_much_is_left(self) -> None:
        """Less than a quarter of the size left is pointed out, with the bytes that remain."""
        self._write_own_text(27000)
        notes, written_size = self._notes_and_written_size()
        self.assertEqual(len(notes), 1)
        self.assertIn(f"comes to {written_size} bytes, {32768 - written_size} bytes short of the 32768 bytes", notes[0])
        self.assertIn("a project's AGENTS.md counts towards the same size", notes[0])

    def test_file_with_a_quarter_left_gets_no_note(self) -> None:
        """At a little more than a quarter left, nothing is pointed out."""
        self._write_own_text(23000)
        notes, written_size = self._notes_and_written_size()
        self.assertGreater(32768 - written_size, 32768 // 4)
        self.assertEqual(notes, ())

    def test_size_set_in_the_configuration_is_used(self) -> None:
        """project_doc_max_bytes of config.toml replaces the default in both directions."""
        self.config_file.write_text("model = \"any\"\nproject_doc_max_bytes = 100\n", encoding="utf-8")
        notes, written_size = self._notes_and_written_size()
        self.assertEqual(len(notes), 1)
        self.assertIn(f"{written_size - 100} bytes over the 100 bytes", notes[0])
        self.assertIn("(set in config.toml)", notes[0])

        self._write_own_text(40000)
        self.config_file.write_text("project_doc_max_bytes = 65536\n", encoding="utf-8")
        self.assertEqual(self._notes_and_written_size()[0], ())

    def test_unusable_configuration_falls_back_to_the_default(self) -> None:
        """A configuration that is not TOML, or a size that is not a count of bytes, leaves the default."""
        self._write_own_text(40000)
        for config_text in ("project_doc_max_bytes = [\n", "project_doc_max_bytes = \"big\"\n"):
            self.config_file.write_text(config_text, encoding="utf-8")
            notes, _written_size = self._notes_and_written_size()
            self.assertEqual(len(notes), 1)
            self.assertIn("over the 32768 bytes of project_doc_max_bytes (Codex's default)", notes[0])

    def test_nothing_written_to_codex_means_no_note(self) -> None:
        """A file the deploy leaves alone is not measured, however large it is."""
        self._write_own_text(40000)
        selection = Selection(harnesses=("claude",), pack_names=("guard", "review"), skill_names=(), commands={})
        desired_state = build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            _LAUNCHER_SOURCE,
            knowledge_files=load_knowledge_files(self.locations),
        )
        self.assertEqual(harness_plan_notes(self.plan(desired_state), desired_state, self.locations), ())


class KnowledgeOnlyHarnessTests(InstallationTestCase):
    """A harness that gets the user's knowledge and nothing of the packs: the GitHub Copilot CLI."""

    # Rules the user keeps for every session.
    _RULES_TEXT: Final = "# My rules\n\nAnswer briefly.\n"

    def setUp(self) -> None:
        """Write the user's rules and a rule of a pack, and name the Copilot instruction file."""
        super().setUp()
        rules_file = self.locations.adf_path(KNOWLEDGE_RULES_PATH)
        rules_file.parent.mkdir(parents=True)
        rules_file.write_text(self._RULES_TEXT, encoding="utf-8", newline="\n")
        rule_path = self.sandbox / "repository/plugins/review/rules/conduct.md"
        rule_path.parent.mkdir()
        rule_path.write_text("# Conduct\n\nBe exact.\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")

        # Instruction file of the Copilot CLI below the temporary home.
        self.copilot_file = self.sandbox / "home/.copilot/copilot-instructions.md"

    def _desired_for(self, harnesses: tuple[str, ...], pack_names: tuple[str, ...]) -> DesiredState:
        """Return the desired state for the given harnesses and packs."""
        selection = Selection(harnesses=harnesses, pack_names=pack_names, skill_names=(), commands={})
        return build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            _LAUNCHER_SOURCE,
            knowledge_files=load_knowledge_files(self.locations),
        )

    def test_copilot_gets_the_text_of_the_knowledge_and_no_rules_of_the_packs(self) -> None:
        """The block carries the text itself, and nothing generated for the packs lands below its home."""
        self.deploy(self._desired_for(("claude", "codex", "copilot"), ("guard", "review")))
        self.assertEqual(
            self.copilot_file.read_text(encoding="utf-8"),
            "<!-- BEGIN ADF KNOWLEDGE -->\n"
            "<!-- Knowledge the user keeps in the user data area, written by the deploy tool. "
            "Change the files there, not this block. -->\n"
            "\n" + self._RULES_TEXT + "<!-- END ADF KNOWLEDGE -->\n",
        )
        self.assertEqual(
            {path for path in self.managed_files() if path.startswith(".copilot/") or "/copilot/" in path},
            {".copilot/copilot-instructions.md"},
        )
        self.assertIn("ADF RULES", (self.sandbox / "home/.codex/AGENTS.md").read_text(encoding="utf-8"))

    def test_copilot_alone_gets_the_knowledge_without_packs(self) -> None:
        """No pack reaches Copilot, so selecting none still hands it the knowledge, and nothing else is written."""
        desired_state = self._desired_for(("copilot",), ())
        self.assertEqual([text_block.root_key for text_block in desired_state.text_blocks], ["copilot"])
        self.assertEqual(desired_state.files, {})
        self.assertEqual(desired_state.registrations, ())

    def test_copilot_without_knowledge_gets_nothing(self) -> None:
        """Without the user's knowledge there is nothing to hand to Copilot."""
        self.locations.adf_path(KNOWLEDGE_RULES_PATH).unlink()
        self.assertEqual(self._desired_for(("copilot",), ()), EMPTY_STATE)

    def test_copilot_home_follows_its_variable(self) -> None:
        """The block goes where COPILOT_HOME points, as the Copilot CLI reads it from there."""
        redirected_home = self.sandbox / "elsewhere/copilot"
        self.locations = resolve_locations(
            {"ADF_HOME": str(self.locations.adf_path("")), "COPILOT_HOME": str(redirected_home)},
            self.sandbox / "home",
        )
        self.deploy(self._desired_for(("copilot",), ()))
        self.assertIn(self._RULES_TEXT, (redirected_home / "copilot-instructions.md").read_text(encoding="utf-8"))
        self.assertFalse(self.copilot_file.exists())

    def test_dropping_copilot_removes_only_the_block(self) -> None:
        """The user's own text in the instruction file stays when Copilot leaves the selection."""
        self.copilot_file.parent.mkdir(parents=True)
        self.copilot_file.write_bytes(b"# Mine\n")
        self.deploy(self._desired_for(("codex", "copilot"), ("review",)))
        self.assertIn(b"ADF KNOWLEDGE", self.copilot_file.read_bytes())
        self.deploy(self._desired_for(("codex",), ("review",)))
        self.assertEqual(self.copilot_file.read_bytes(), b"# Mine\n")

    def test_selection_accepts_copilot_and_proposes_it_when_its_home_exists(self) -> None:
        """Copilot is a known harness, and the first selection names it once its home directory is there."""
        selection = Selection(harnesses=("copilot",), pack_names=(), skill_names=(), commands={})
        self.assertEqual(problems_of(selection, self.repository), [])
        self.assertNotIn("copilot", default_selection(self.repository, self.locations).harnesses)
        self.copilot_file.parent.mkdir(parents=True)
        self.assertIn("copilot", default_selection(self.repository, self.locations).harnesses)


class RecordTests(InstallationTestCase):
    """What the tool accepts as its record of ownership."""

    def _stored_record(self) -> tuple[Path, dict[str, Any]]:
        """Deploy once and return the path of the record with its parsed content."""
        self.deploy(self.desired())
        record_path = self.locations.adf_path(RECORD_PATH)
        return record_path, json.loads(record_path.read_text(encoding="utf-8"))

    def _assert_refused(self, record_path: Path, content: dict[str, Any]) -> None:
        """Store a changed record and check that it is not read."""
        record_path.write_text(json.dumps(content), encoding="utf-8")
        with self.assertRaises(RecordError):
            load_record(record_path)

    def test_stored_record_is_read_back_as_it_was(self) -> None:
        """What a deploy stores is what the next deploy reads."""
        record_path, _ = self._stored_record()
        self.assertEqual(load_record(record_path), record_of(self.desired()))

    def test_unknown_format_is_refused(self) -> None:
        """A record of another format version is not interpreted."""
        record_path, content = self._stored_record()
        self._assert_refused(record_path, {**content, "schema": content["schema"] + 1})

    def test_unknown_root_is_refused(self) -> None:
        """A record may only name the roots the tool knows."""
        record_path, content = self._stored_record()
        self._assert_refused(record_path, {**content, "files": {"elsewhere": {"file.txt": "0"}}})

    def test_path_outside_a_root_is_refused(self) -> None:
        """A record cannot make the tool own a file outside its roots."""
        record_path, content = self._stored_record()
        for escaping_path in ("../outside.txt", "skills/../../outside.txt", "/outside.txt", "C:/outside.txt"):
            with self.subTest(escaping_path=escaping_path):
                self._assert_refused(record_path, {**content, "files": {"claude": {escaping_path: "0"}}})

    def test_key_path_that_is_not_a_list_is_refused(self) -> None:
        """A string in place of the list of keys is not split into characters."""
        record_path, content = self._stored_record()
        broken_key = {**content["jsonKeys"][0], "path": "enabledPlugins"}
        self._assert_refused(record_path, {**content, "jsonKeys": [broken_key]})


class JsonDocumentTests(unittest.TestCase):
    """Key-level changes to JSON files."""

    def setUp(self) -> None:
        """Create a directory for the JSON files."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that holds the JSON files of a test.
        self.directory = Path(temporary_directory.name)

    def test_removing_the_last_key_prunes_empty_parents(self) -> None:
        """Objects that held only the removed key go with it; others stay."""
        document_path = self.directory / "settings.json"
        document_path.write_text(json.dumps({"keep": 1, "outer": {"inner": {"key": True}}}), encoding="utf-8")
        document = load_json_document(document_path)
        document.remove_value(("outer", "inner", "key"))
        document.save()
        self.assertEqual(json.loads(document_path.read_text(encoding="utf-8")), {"keep": 1})

    def test_items_are_appended_at_the_end(self) -> None:
        """A new list item never moves the items that are already there."""
        document_path = self.directory / "hooks.json"
        document_path.write_text(json.dumps({"hooks": {"Stop": ["first"]}}), encoding="utf-8")
        document = load_json_document(document_path)
        document.append_item(("hooks", "Stop"), "second")
        document.append_item(("hooks", "Start"), "only")
        document.save()
        saved_content = json.loads(document_path.read_text(encoding="utf-8"))
        self.assertEqual(saved_content, {"hooks": {"Stop": ["first", "second"], "Start": ["only"]}})

    def test_document_that_is_neither_object_nor_list_is_refused(self) -> None:
        """A JSON file whose top level is a single value is not a settings file."""
        document_path = self.directory / "value.json"
        document_path.write_text("3", encoding="utf-8")
        with self.assertRaises(JsonDocumentError):
            load_json_document(document_path)

    def test_key_is_not_set_in_a_list_document(self) -> None:
        """A file whose top level is a list takes items, not keys."""
        document_path = self.directory / "list.json"
        document_path.write_text("[]", encoding="utf-8")
        with self.assertRaises(JsonDocumentError):
            load_json_document(document_path).set_value(("key",), True)

    def test_items_of_a_list_document_are_addressed_with_an_empty_path(self) -> None:
        """A file that is one list keeps its other items when one is appended and removed."""
        document_path = self.directory / "keybindings.json"
        document_path.write_text(json.dumps([{"key": "f1"}]), encoding="utf-8")
        document = load_json_document(document_path)
        document.append_item((), {"key": "f2"})
        document.save()
        self.assertEqual(json.loads(document_path.read_text(encoding="utf-8")), [{"key": "f1"}, {"key": "f2"}])

        document = load_json_document(document_path)
        self.assertTrue(document.has_item((), {"key": "f2"}))
        document.remove_item((), {"key": "f2"})
        document.remove_item((), {"key": "f1"})
        document.save()
        self.assertEqual(json.loads(document_path.read_text(encoding="utf-8")), [])

    def test_missing_list_document_is_created_as_a_list(self) -> None:
        """Appending with an empty path to a file that does not exist writes a list."""
        document_path = self.directory / "missing" / "keybindings.json"
        document = load_json_document(document_path)
        document.append_item((), {"key": "f1"})
        document.save()
        self.assertEqual(json.loads(document_path.read_text(encoding="utf-8")), [{"key": "f1"}])

    def test_tab_indentation_is_kept(self) -> None:
        """A file indented with tabs is written back with tabs."""
        document_path = self.directory / "settings.json"
        document_path.write_bytes(b'{\n\t"first": 1\n}\n')
        document = load_json_document(document_path)
        document.set_value(("second",), 2)
        document.save()
        self.assertEqual(document_path.read_bytes(), b'{\n\t"first": 1,\n\t"second": 2\n}\n')


class RegistrarTests(InstallationTestCase):
    """Reading registration state from the files the harnesses maintain."""

    def test_marketplace_paths_compare_whatever_their_spelling(self) -> None:
        """A marketplace is current when the stored path names the same directory."""
        marketplace_directory = self.locations.adf_path("dist/codex/marketplace")
        config_path = self.sandbox / "home/.codex/config.toml"
        config_path.parent.mkdir(parents=True)
        config_lines = (
            "[marketplaces.adf]",
            f"source = '\\\\?\\{marketplace_directory}'",
            "",
            '[plugins."review@adf"]',
            "enabled = true",
        )
        config_path.write_text("\n".join(config_lines) + "\n", encoding="utf-8")
        registrar = Registrar(self.locations, {})
        marketplace = Registration("codex-marketplace", "adf", marketplace_directory.as_posix())
        self.assertTrue(registrar.is_current(marketplace))
        self.assertFalse(registrar.is_current(Registration("codex-marketplace", "adf", str(self.sandbox))))

        # A plugin is current only when the copy of that exact version exists.
        plugin = Registration("codex-plugin", "review@adf", "1.0.0+adf.abc")
        self.assertTrue(registrar.is_present(plugin))
        self.assertFalse(registrar.is_current(plugin))
        (self.sandbox / "home/.codex/plugins/cache/adf/review/1.0.0+adf.abc").mkdir(parents=True)
        self.assertTrue(registrar.is_current(plugin))

    def test_commands_come_from_the_selection(self) -> None:
        """The configured command line is used as the prefix of every harness command."""
        command_lines: list[list[str]] = []

        def record_command(command_line: list[str]) -> tuple[int, str]:
            """Remember the command line and report failure, so that no state check follows."""
            command_lines.append(command_line)
            return (3, "refused")

        registrar = Registrar(self.locations, {"codex": ("node", "codex.js")}, record_command)
        with self.assertRaisesRegex(Exception, "failed with exit code 3"):
            registrar.add(Registration("codex-plugin", "review@adf", "1.0.0"))

        self.assertEqual(command_lines, [["node", "codex.js", "plugin", "add", "review@adf"]])


class SelectionTests(InstallationTestCase):
    """Checking a selection against the repository."""

    def test_unknown_names_are_reported(self) -> None:
        """A selection that names something the repository does not have is an error."""
        selection = Selection(harnesses=("claude", "other"), pack_names=("review", "gone"), skill_names=(), commands={})
        self.assertEqual(
            problems_of(selection, self.repository),
            ["the selection names an unknown harness: other", "the selection names an unknown pack: gone"],
        )


class LauncherTests(InstallationTestCase):
    """The launcher that hook definitions and other tools call."""

    def test_command_uses_the_home_variable_below_the_user_home(self) -> None:
        """Below the user home the command is portable; elsewhere it is absolute."""
        self.assertEqual(
            launcher_command(self.locations, "guard", "scripts/echo.py"),
            'python "$HOME/.adf/bin/adf_launch.py" guard scripts/echo.py',
        )
        elsewhere = resolve_locations({"ADF_HOME": str(self.sandbox / "elsewhere")}, self.sandbox / "home")
        expected_path = (self.sandbox / "elsewhere" / LAUNCHER_PATH).as_posix()
        self.assertEqual(
            launcher_command(elsewhere, "guard", "scripts/echo.py"),
            f'python "{expected_path}" guard scripts/echo.py',
        )

    def test_installed_launcher_runs_the_script_with_its_input_and_exit_code(self) -> None:
        """Standard input reaches the script, and its output and exit code come back."""
        launcher_source = (REPOSITORY_ROOT / "deploy/launchers/adf_launch.py").read_bytes()
        selection = Selection(harnesses=("codex",), pack_names=("guard",), skill_names=(), commands={})
        desired_state = build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            launcher_source,
        )
        self.deploy(desired_state)
        completed_process = subprocess.run(
            [sys.executable, str(self.locations.adf_path(LAUNCHER_PATH)), "guard", "scripts/echo.py"],
            input="payload",
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual((completed_process.returncode, completed_process.stdout.strip()), (7, "seen:payload"))

    def test_scripts_learn_the_agent_processes_of_the_installed_harnesses_only(self) -> None:
        """The launcher turns the deployed harness facts into the variables a script reads."""
        facts_path = self.locations.adf_path(HARNESS_FACTS_PATH)
        self.deploy(self.desired())
        self.assertEqual(
            adf_launch.harness_environment(facts_path),
            {
                adf_launch.SESSION_PROCESS_NAMES_VARIABLE: "first-agent.exe,first-agent,second-agent",
                adf_launch.SESSION_PID_VARIABLES_VARIABLE: "FIRST_AGENT_PID",
                adf_launch.SESSION_ID_VARIABLES_VARIABLE: "FIRST_AGENT_SESSION",

                # The directory is written as the place it has on this machine.
                adf_launch.SESSION_RECORD_DIRECTORIES_VARIABLE: (self.sandbox / "home/.claude/live").as_posix(),

                # A wildcard stays in the path for the script that reads it.
                adf_launch.MEMORY_DIRECTORIES_VARIABLE: os.pathsep.join(
                    (
                        (self.sandbox / "home/.claude/notes").as_posix() + "/*/kept",
                        (self.sandbox / "home/.claude/shared").as_posix(),
                    )
                ),
            },
        )

        selection = Selection(harnesses=("codex",), pack_names=("guard",), skill_names=(), commands={})
        codex_only_state = build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            _LAUNCHER_SOURCE,
        )
        self.deploy(codex_only_state)
        self.assertEqual(
            adf_launch.harness_environment(facts_path),
            {
                adf_launch.SESSION_PROCESS_NAMES_VARIABLE: "second-agent",
                adf_launch.SESSION_PID_VARIABLES_VARIABLE: "",
                adf_launch.SESSION_ID_VARIABLES_VARIABLE: "",
                adf_launch.SESSION_RECORD_DIRECTORIES_VARIABLE: "",
                adf_launch.MEMORY_DIRECTORIES_VARIABLE: "",
            },
        )

    def _run_installed_launcher(self, *arguments: str) -> subprocess.CompletedProcess[str]:
        """Deploy with the real launcher and run it with the given arguments."""
        launcher_source = (REPOSITORY_ROOT / "deploy/launchers/adf_launch.py").read_bytes()
        selection = Selection(harnesses=("codex",), pack_names=("guard",), skill_names=(), commands={})
        desired_state = build_desired_state(
            selected_repository(self.repository, selection),
            selection.harnesses,
            self.locations,
            launcher_source,
        )
        self.deploy(desired_state)
        return subprocess.run(
            [sys.executable, str(self.locations.adf_path(LAUNCHER_PATH)), *arguments],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_shell_script_runs_and_can_reach_the_launcher(self) -> None:
        """A shell script is run by a POSIX shell and is told where the launcher is."""
        script_path = self.sandbox / "repository/plugins/guard/scripts/where.sh"
        script_path.write_text('echo "launcher:${ADF_LAUNCHER##*[\\\\/]} argument:$1"\nexit 3\n', encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        completed_process = self._run_installed_launcher("guard", "scripts/where.sh", "value")
        self.assertEqual(
            (completed_process.returncode, completed_process.stdout.strip()),
            (3, "launcher:adf_launch.py argument:value"),
        )

    def test_pack_that_is_not_installed_is_not_run(self) -> None:
        """The launcher runs only installed packs; a pack that is not installed fails to launch."""
        absent_process = self._run_installed_launcher("former", "scripts/echo.py")
        self.assertEqual(absent_process.returncode, adf_launch.EXIT_LAUNCH_FAILURE)

    def test_locating_a_script_answers_without_running_it(self) -> None:
        """A script can ask whether another pack's script is installed; absence is a quiet answer."""
        located_process = self._run_installed_launcher(adf_launch.LOCATE_OPTION, "guard", "scripts/echo.py")
        located_path = Path(located_process.stdout.strip())
        self.assertEqual(located_process.returncode, 0)
        self.assertEqual(located_path.name, "echo.py")
        self.assertTrue(located_path.is_file())

        absent_process = self._run_installed_launcher(adf_launch.LOCATE_OPTION, "absent", "scripts/echo.py")
        self.assertEqual(
            (absent_process.returncode, absent_process.stdout, absent_process.stderr),
            (adf_launch.EXIT_LAUNCH_FAILURE, "", ""),
        )

        incomplete_process = self._run_installed_launcher(adf_launch.LOCATE_OPTION, "guard")
        self.assertEqual(incomplete_process.returncode, adf_launch.EXIT_LAUNCH_FAILURE)
        self.assertIn("usage", incomplete_process.stderr)

    def test_unreadable_harness_facts_yield_no_variables(self) -> None:
        """A missing or broken facts file does not stop the launcher; the script just learns nothing."""
        broken_path = self.sandbox / "broken.json"
        broken_path.write_text("[not an object", encoding="utf-8")
        self.assertEqual(adf_launch.harness_environment(self.sandbox / "absent.json"), {})
        self.assertEqual(adf_launch.harness_environment(broken_path), {})

    def test_missing_or_escaping_script_fails_without_blocking(self) -> None:
        """A script that is absent, or outside the packs directory, is refused with a non-blocking exit code."""
        packs_directory = self.sandbox / "packs"
        (packs_directory / "guard").mkdir(parents=True)
        (self.sandbox / "outside.py").write_text("", encoding="utf-8")
        self.assertIsNone(adf_launch.resolve_script(packs_directory, "guard", "scripts/absent.py"))
        self.assertIsNone(adf_launch.resolve_script(packs_directory, "guard", "../../outside.py"))
        with mock.patch.object(sys, "stderr", io.StringIO()):
            self.assertEqual(adf_launch.main(["guard"]), adf_launch.EXIT_LAUNCH_FAILURE)
            self.assertEqual(adf_launch.main(["guard", "scripts/absent.py"]), adf_launch.EXIT_LAUNCH_FAILURE)


class HarnessRuleBlockTests(InstallationTestCase):
    """Rules a harness extension adds to a pack, in the instruction file of that harness."""

    # Rule the review pack has for every harness.
    _PACK_RULE: Final = "# Conduct\n\nBe exact.\n"

    # Rule only Codex gets with the review pack. It names a skill, which Codex writes in its own notation.
    _CODEX_RULE: Final = "# Sandbox\n\nRun {{adf:skill review:inspect}} outside the sandbox.\n"

    def setUp(self) -> None:
        """Give the review pack a rule of its own and a rule of its Codex extension."""
        super().setUp()
        pack_rule_path = self.sandbox / "repository/plugins/review/rules/conduct.md"
        pack_rule_path.parent.mkdir()
        pack_rule_path.write_text(self._PACK_RULE, encoding="utf-8")

        # The rule of the Codex extension of the review pack.
        self.codex_rule_path = self.sandbox / "repository/harnesses/codex/extensions/review/rules/sandbox.md"

        self.codex_rule_path.parent.mkdir(parents=True)
        self.codex_rule_path.write_text(self._CODEX_RULE, encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")

        # Instruction file of Claude Code below the temporary home.
        self.claude_file = self.sandbox / "home/.claude/CLAUDE.md"

        # Instruction file of Codex below the temporary home.
        self.codex_file = self.sandbox / "home/.codex/AGENTS.md"

    def test_rule_reaches_only_the_harness_it_is_written_for(self) -> None:
        """Codex quotes the rule beside the pack's own; Claude Code imports the pack's rule and nothing else."""
        self.deploy(self.desired())

        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertIn("# Sandbox\n\nRun $review:inspect outside the sandbox.\n", codex_text)
        self.assertIn(self._PACK_RULE, codex_text)
        self.assertEqual(
            self.claude_file.read_text(encoding="utf-8").splitlines()[0::2],
            ["<!-- BEGIN ADF RULES -->", "@~/.adf/dist/claude/marketplace/plugins/review/rules/conduct.md"],
        )
        self.assertFalse(
            (self.sandbox / "home/.adf/dist/claude/marketplace/plugins/review/rules/sandbox.md").exists(),
        )

    def test_rule_goes_with_its_pack(self) -> None:
        """Dropping the pack takes the harness's rule out of the block, together with the pack's own."""
        self.codex_file.parent.mkdir(parents=True)
        self.codex_file.write_bytes(b"# Mine\n")
        self.deploy(self.desired())
        self.assertIn("# Sandbox", self.codex_file.read_text(encoding="utf-8"))

        self.deploy(self.desired(pack_names=("guard",)))
        self.assertEqual(self.codex_file.read_bytes(), b"# Mine\n")

    def test_rule_alone_makes_a_block_for_its_harness_only(self) -> None:
        """A pack whose only rule is the harness's gets a block in that harness and none in the other."""
        (self.sandbox / "repository/plugins/review/rules/conduct.md").unlink()
        self.repository = load_repository(self.sandbox / "repository")
        self.deploy(self.desired())

        self.assertIn("# Sandbox", self.codex_file.read_text(encoding="utf-8"))
        self.assertFalse(self.claude_file.exists())

    def test_removed_rule_leaves_the_block(self) -> None:
        """Deleting the harness's rule rewrites only the Codex block, which keeps the pack's own rule."""
        self.deploy(self.desired())
        self.codex_rule_path.unlink()
        self.repository = load_repository(self.sandbox / "repository")
        plan = self.deploy(self.desired())

        self.assertEqual(
            [(operation.action, operation.text_block.root_key) for operation in plan.text_block_operations],
            [(ACTION_UPDATE, "codex")],
        )
        codex_text = self.codex_file.read_text(encoding="utf-8")
        self.assertIn("# Conduct", codex_text)
        self.assertNotIn("# Sandbox", codex_text)


class PythonCommandTests(InstallationTestCase):
    """The command that starts Python on the machine: found by the deploy, written into commands, recorded."""

    # Programs the stand-in search path knows, by command name.
    _PROGRAMS: Final = {"python": "/bin/python", "python3": "/bin/python3"}

    def test_first_command_that_runs_a_new_enough_python_is_chosen(self) -> None:
        """"python" is kept where it works; otherwise "python3"; a missing or too old program is passed over."""
        self.assertEqual(find_python_command(self._PROGRAMS.get, lambda _program_path: True), "python")

        python3_only = {"python3": "/bin/python3"}
        self.assertEqual(find_python_command(python3_only.get, lambda _program_path: True), "python3")

        # On Windows "python3" may exist only as the stub that opens the store, and run no Python.
        self.assertEqual(
            find_python_command(self._PROGRAMS.get, lambda program_path: program_path == "/bin/python3"),
            "python3",
        )
        self.assertIsNone(find_python_command(self._PROGRAMS.get, lambda _program_path: False))
        self.assertIsNone(find_python_command({}.get, lambda _program_path: True))

    def test_this_python_is_new_enough(self) -> None:
        """The probe accepts the interpreter that runs these tests, which the packs also need."""
        self.assertEqual(find_python_command(lambda _name: sys.executable), PYTHON_CANDIDATES[0])

    def test_message_without_python_names_what_was_tried(self) -> None:
        """When nothing starts Python, the message names every command that was tried."""
        message = adf_deploy.missing_python_message()
        for candidate in PYTHON_CANDIDATES:
            self.assertIn(f"'{candidate}'", message)

        self.assertIn("Nothing was written", message)

    def test_found_command_starts_every_hook_and_is_recorded(self) -> None:
        """Hooks of both harnesses start the launcher with the found command, and the record names it."""
        selection = Selection(harnesses=_BOTH_HARNESSES, pack_names=("guard",), skill_names=(), commands={})
        self.deploy(
            build_desired_state(
                selected_repository(self.repository, selection),
                selection.harnesses,
                self.locations,
                _LAUNCHER_SOURCE,
                python_command="python3",
            )
        )

        expected_command = 'python3 "$HOME/.adf/bin/adf_launch.py" guard scripts/echo.py'
        codex_hooks = json.loads((self.sandbox / "home/.codex/hooks.json").read_text(encoding="utf-8"))
        self.assertEqual(codex_hooks["hooks"]["PreToolUse"][0]["hooks"][0]["command"], expected_command)

        claude_hooks_path = self.locations.adf_path("dist/claude/marketplace/plugins/guard/hooks/hooks.json")
        claude_hooks = json.loads(claude_hooks_path.read_text(encoding="utf-8"))
        self.assertEqual(claude_hooks["hooks"]["PreToolUse"][0]["hooks"][0]["command"], expected_command)

        runtime_facts = json.loads(self.locations.adf_path(RUNTIME_FACTS_PATH).read_text(encoding="utf-8"))
        self.assertEqual(runtime_facts, {"python": "python3"})

    def test_default_command_keeps_the_commands_of_earlier_deploys(self) -> None:
        """Where "python" works, every command reads as before, so no harness asks to trust a hook again."""
        self.deploy(self.desired())
        codex_hooks = json.loads((self.sandbox / "home/.codex/hooks.json").read_text(encoding="utf-8"))
        self.assertEqual(
            codex_hooks["hooks"]["PreToolUse"][0]["hooks"][0]["command"],
            'python "$HOME/.adf/bin/adf_launch.py" guard scripts/echo.py',
        )
        self.assertEqual(
            launcher_command(self.locations, "guard", "scripts/echo.py", "python3"),
            'python3 "$HOME/.adf/bin/adf_launch.py" guard scripts/echo.py',
        )

    def test_launcher_hands_the_recorded_command_to_its_scripts(self) -> None:
        """A script run by the launcher learns the recorded command; without a record it is "python"."""
        script_path = self.sandbox / "repository/plugins/guard/scripts/python_of.py"
        script_path.write_text("import os\n\nprint(os.environ['ADF_PYTHON'])\n", encoding="utf-8")
        self.repository = load_repository(self.sandbox / "repository")
        selection = Selection(harnesses=("codex",), pack_names=("guard",), skill_names=(), commands={})
        self.deploy(
            build_desired_state(
                selected_repository(self.repository, selection),
                selection.harnesses,
                self.locations,
                (REPOSITORY_ROOT / "deploy/launchers/adf_launch.py").read_bytes(),
                python_command="python3",
            )
        )

        launcher_environment = {
            variable_name: value
            for variable_name, value in os.environ.items()
            if variable_name != adf_launch.PYTHON_VARIABLE
        }
        completed_process = subprocess.run(
            [sys.executable, str(self.locations.adf_path(LAUNCHER_PATH)), "guard", "scripts/python_of.py"],
            capture_output=True,
            text=True,
            env=launcher_environment,
            check=False,
        )
        self.assertEqual((completed_process.returncode, completed_process.stdout.strip()), (0, "python3"))

        broken_path = self.sandbox / "broken.json"
        broken_path.write_text('{"python": ""}', encoding="utf-8")
        self.assertEqual(adf_launch.python_command(self.sandbox / "absent.json"), "python")
        self.assertEqual(adf_launch.python_command(broken_path), "python")

    def test_launcher_reads_a_record_as_the_other_readers_do(self) -> None:
        """A byte order mark and spaces around the command are dropped; spaces alone or no object mean "python"."""
        record_path = self.sandbox / "runtime.json"
        record_cases = (
            ('{"python": "python3"}', "python3"),
            ('﻿{"python": "python3"}', "python3"),
            ('{"python": " python3 "}', "python3"),
            ('{"python": "   "}', "python"),
            ('{"python": 3}', "python"),
            ('{}', "python"),
            ('[]', "python"),
            ('null', "python"),
            ('"python3"', "python"),
            ('not json', "python"),
        )
        for record_text, expected_command in record_cases:
            with self.subTest(record_text=record_text):
                record_path.write_text(record_text, encoding="utf-8")
                self.assertEqual(adf_launch.python_command(record_path), expected_command)


if __name__ == "__main__":
    unittest.main()
