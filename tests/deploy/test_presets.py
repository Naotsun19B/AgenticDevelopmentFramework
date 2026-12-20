"""Exercise preset selection against real pack declarations and isolated user homes."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final
from unittest.mock import patch

ROOT: Final = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deploy"))

import adf_deploy  # noqa: E402
from desired_states import build_desired_state  # noqa: E402
from generators import build_runtime_artifacts  # noqa: E402
from locations import SELECTION_PATH, resolve_locations  # noqa: E402
from packs import load_repository  # noqa: E402
from presets import SelectionError, preset_path, remember_preset, resolve_preset  # noqa: E402
from selections import load_selection, problems_of, selected_repository  # noqa: E402


class PresetTests(unittest.TestCase):
    """Exercise named updates without modifying the developer's active profile."""

    def setUp(self) -> None:
        """Use synthetic machine-local values that must never appear in a preset."""
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        # Isolated user data and target harness homes.
        self.locations = resolve_locations({}, Path(temporary.name))
        # Local bootstrap configuration.
        self.path = self.locations.adf_path(SELECTION_PATH)
        self.path.parent.mkdir(parents=True)
        self.path.write_text(
            '{"commands":{"codex":["local-only"]},"environments":{"vscode":{"profile":"private-name"}},'
            '"packs":["session-coordination"],"skills":[],"harnesses":["claude","codex"]}',
            encoding="utf-8",
        )
        # Optional features and harness contributions from the real packs.
        self.repository = load_repository(ROOT)

    def run_command(self, *arguments: str) -> int:
        """Use the public CLI with isolated locations."""
        with patch.object(adf_deploy, "resolve_locations", return_value=self.locations):
            return adf_deploy.main(list(arguments))

    def write_preset(self, name: str, data: dict) -> None:
        """Prepare a user-written preset, including deliberately invalid ones."""
        path = preset_path(self.path, name)
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps({"version": 1, **data}), encoding="utf-8")

    def test_export_and_inheritance(self) -> None:
        """Machine-specific settings stay local and feature overrides preserve sibling choices."""
        original = self.path.read_bytes()
        self.assertEqual(self.run_command("preset", "save", "base"), 0)
        base = resolve_preset(self.path, "base")
        self.assertNotIn("commands", base)
        self.assertNotIn("profile", base["environments"]["vscode"])
        self.write_preset("child", {
            "extends": "base",
            "features": {"session-coordination.claude-messaging": False},
            "harnessPacks": {"codex": []},
        })
        selection = load_selection(self.path, "child")
        self.assertEqual(selection.commands["codex"], ("local-only",))
        self.assertEqual(selection.vscode_profile, "private-name")
        self.assertTrue(selection.features["session-coordination.leases"])
        filtered = selected_repository(self.repository, selection)
        self.assertNotIn("session-coordination", filtered.extensions["claude"])
        state = build_desired_state(filtered, selection.harnesses, self.locations, b"launcher")
        paths = [path for _, path in state.files]
        self.assertTrue(any("claude/marketplace/plugins/session-coordination/" in path for path in paths))
        self.assertFalse(any("codex/marketplace/plugins/session-coordination/" in path for path in paths))
        self.assertEqual(self.run_command("apply", "--dry-run", "--preset", "child"), 0)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertNotEqual(self.run_command("preset", "save", "base"), 0)

    def test_derived_preset(self) -> None:
        """Only save differences so that parent edits propagate to children."""
        self.assertEqual(self.run_command("preset", "save", "shared"), 0)
        key = "session-coordination.claude-messaging"
        self.assertEqual(self.run_command("preset", "save", "derived", "--extends", "shared", "--disable", key), 0)
        data = json.loads(preset_path(self.path, "derived").read_text(encoding="utf-8"))
        self.assertEqual(data, {"version": 1, "extends": "shared", "features": {key: False}})
        shared = resolve_preset(self.path, "shared")
        shared["harnesses"] = ["claude"]
        self.write_preset("shared", shared)
        self.assertEqual(load_selection(self.path, "derived").harnesses, ("claude",))

    def test_remember_after_apply(self) -> None:
        """Dry runs and rejected changes never replace a working preset."""
        self.write_preset("empty", {"packs": [], "harnesses": [], "skills": [], "environments": {}})
        self.assertEqual(self.run_command("apply", "--preset", "empty"), 0)
        self.assertEqual(load_selection(self.path).preset, "empty")
        self.write_preset("bad", {"extends": "empty", "features": {"unknown.feature": True}})
        self.assertNotEqual(self.run_command("apply", "--preset", "bad"), 0)
        self.assertEqual(load_selection(self.path).preset, "empty")
        with self.assertRaises(SelectionError):
            remember_preset(self.path, "another", b"stale")

    def test_invalid_presets(self) -> None:
        """Corrupt data cannot silently disable an installation or inject commands."""
        self.write_preset("loop", {"extends": "loop"})
        self.write_preset("unsafe", {"extends": "../outside"})
        self.write_preset("missing", {"extends": "absent"})
        self.write_preset("invalid", {"commands": {}, "packs": [], "harnesses": [], "skills": [], "environments": {}})
        for name in ("loop", "unsafe", "missing", "invalid"):
            with self.subTest(name=name), self.assertRaises(SelectionError):
                load_selection(self.path, name)

    def test_feature_dependencies(self) -> None:
        """Missing features stay off, and conflicting choices are rejected."""
        self.write_preset("minimal", {
            "packs": ["session-coordination"],
            "harnesses": ["codex"],
            "skills": [],
            "environments": {},
            "features": {"session-coordination.leases": True},
        })
        selected = selected_repository(self.repository, load_selection(self.path, "minimal"))
        self.assertEqual([skill.name for skill in selected.packs[0].skills], ["status"])
        self.assertNotIn("session-coordination/scripts/paseo_message.py", build_runtime_artifacts(selected))
        self.write_preset("invalid", {
            "extends": "minimal",
            "features": {"session-coordination.claude-messaging": True},
        })
        errors = problems_of(load_selection(self.path, "invalid"), self.repository)
        self.assertTrue(any("requires session-coordination.engine-windows" in error for error in errors))

    def test_interactive_cancel(self) -> None:
        """Cancel before any new file is created."""
        with patch("builtins.input", return_value="q"):
            self.assertNotEqual(self.run_command("preset", "save", "cancelled", "--edit"), 0)
        self.assertFalse(preset_path(self.path, "cancelled").exists())

    def test_interactive_save(self) -> None:
        """The default checkbox choices preserve selected harnesses and packs."""
        with patch("builtins.input", return_value=""):
            self.assertEqual(self.run_command("preset", "save", "interactive", "--edit"), 0)
        selected = load_selection(self.path, "interactive")
        self.assertEqual(set(selected.harnesses), {"claude", "codex"})
        self.assertEqual(selected.harness_packs["codex"], ("session-coordination",))

    def test_missing_active_preset(self) -> None:
        """A deleted preset blocks updates but leaves record-based recovery available."""
        self.path.write_text('{"preset":"missing"}', encoding="utf-8")
        self.assertNotEqual(self.run_command("apply", "--dry-run"), 0)
        self.assertEqual(self.run_command("uninstall", "--dry-run"), 0)
