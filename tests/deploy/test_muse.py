"""Tests of the Muse harness and environment layers. They need no Muse and no network.

Run from the repository root:

    python -m unittest discover -s tests/deploy
"""

from __future__ import annotations

import json
import shlex
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# Repository root, two levels above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent.parent

# The deploy modules import each other as top-level modules, as they do when run as a script.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy"))

from desired_states import build_desired_state  # noqa: E402
from environments import load_muse_panels, validate_muse_panels  # noqa: E402
from generators import build_artifacts  # noqa: E402
from packs import RepositoryError  # noqa: E402
from locations import ROOT_ADF, Locations, resolve_locations  # noqa: E402
from packs import load_repository  # noqa: E402
from selections import Selection, default_selection, load_selection, problems_of, render_selection  # noqa: E402

# Stand-in for the launcher source.
_LAUNCHER_SOURCE: Final = b"# launcher\n"

# Root key the Muse adapter declares for the Muse home directory.
_ROOT_MUSE: Final = "muse"


def _write_repository(root: Path) -> None:
    """Create a repository with one pack (skill, role, rule, reference, hook) and one Muse panel."""
    pack_directory = root / "plugins" / "note-taker"
    (pack_directory / "skills" / "take-note").mkdir(parents=True)
    (pack_directory / "roles").mkdir()
    (pack_directory / "rules").mkdir()
    (pack_directory / "references").mkdir()
    (pack_directory / "hooks").mkdir()
    (pack_directory / "plugin.json").write_text(
        json.dumps({"name": "note-taker", "version": "1.0.0"}), encoding="utf-8"
    )
    (pack_directory / "skills" / "take-note" / "SKILL.md").write_text(
        "---\nname: take-note\ndescription: Take a note.\n---\n\n"
        "Read {{adf:reference note-taker:guide.md}}, ask with {{adf:ask}}, "
        "then hand the draft to {{adf:role note-taker:checker}}.\n",
        encoding="utf-8",
    )
    (pack_directory / "roles" / "checker.md").write_text(
        "---\nname: checker\ndescription: Check a note.\naccess: read-only\n---\n\nCheck it. Do not write.\n",
        encoding="utf-8",
    )
    (pack_directory / "rules" / "notes.md").write_text("# Notes\n\nKeep notes short.\n", encoding="utf-8")
    (pack_directory / "references" / "guide.md").write_text("# Guide\n", encoding="utf-8")
    (pack_directory / "hooks" / "hooks.json").write_text(
        json.dumps(
            {
                "hooks": [
                    {
                        "name": "guard",
                        "event": "before-tool",
                        "tool": "shell",
                        "runtime": "python",
                        "script": "scripts/guard.py",
                    },
                    {
                        "name": "guard-all",
                        "event": "before-tool",
                        "runtime": "python",
                        "script": "scripts/guard.py",
                    },
                    {
                        "name": "turn-end",
                        "event": "stop",
                        "runtime": "python",
                        "script": "scripts/guard.py",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    (pack_directory / "scripts").mkdir()
    (pack_directory / "scripts" / "guard.py").write_text("# guard\n", encoding="utf-8")

    overlay_directory = root / "harnesses" / "muse" / "overlays"
    overlay_directory.mkdir(parents=True)
    (overlay_directory / "note-taker.json").write_text(
        json.dumps({"skills": {"take-note": {"frontmatter": {"include_in_prompt": "true"}}}}),
        encoding="utf-8",
    )

    panel_directory = root / "environments" / "muse" / "panels" / "notes"
    panel_directory.mkdir(parents=True)
    (panel_directory / "muse-panel.json").write_text(
        json.dumps({"id": "notes", "packs": ["note-taker"]}), encoding="utf-8"
    )
    (panel_directory / "README.md").write_text(
        '# Notes panel\n\ncd "<project-root>"\n'
        '{{adf:python}} {{adf:launcher}} note-taker scripts/guard.py list\n',
        encoding="utf-8",
    )


class MuseLayerTest(unittest.TestCase):
    """The Muse generation, the desired state and the selection."""

    def setUp(self) -> None:
        self._temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary.cleanup)
        self.root = Path(self._temporary.name)
        self.repository_root = self.root / "repository"
        self.repository_root.mkdir()
        _write_repository(self.repository_root)
        self.repository = load_repository(self.repository_root)
        self.home = self.root / "home"
        self.home.mkdir()
        self.locations: Locations = resolve_locations({}, self.home)

    def test_skill_is_generated_as_a_custom_skill(self) -> None:
        result = build_artifacts(self.repository, "muse")
        skill_path = "workspace/custom-skills/adf_note_taker_take_note/SKILL.md"
        skill_text = result.artifacts[skill_path].decode("utf-8")
        self.assertNotIn("{{adf:", skill_text)
        self.assertIn("muse.create_options", skill_text)
        self.assertIn("dist/muse/marketplace/plugins/note-taker/references/guide.md", skill_text)
        self.assertIn("dist/muse/marketplace/plugins/note-taker/agents/checker.md", skill_text)
        descriptor = result.artifacts[
            "workspace/custom-skills/adf_note_taker_take_note/skill.yaml"
        ].decode("utf-8")
        self.assertIn('name: "adf_note_taker_take_note"', descriptor)
        self.assertIn("include_in_prompt: true", descriptor)

    def test_role_and_hooks_become_notes(self) -> None:
        result = build_artifacts(self.repository, "muse")
        role_text = result.artifacts["marketplace/plugins/note-taker/agents/checker.md"].decode("utf-8")
        self.assertIn("読み取り専用", role_text)
        self.assertTrue(any("read-only access is an instruction" in note for note in result.notes))
        left_out = [note for note in result.notes if "are left out" in note]
        self.assertTrue(any("'guard'" in note for note in left_out))
        self.assertTrue(any("'guard-all'" in note for note in left_out))
        self.assertTrue(any("'turn-end'" in note for note in left_out))

    def test_desired_state_places_skills_rules_and_panel(self) -> None:
        panels = load_muse_panels(self.repository_root)
        self.assertEqual(validate_muse_panels(self.repository_root, panels), [])
        state = build_desired_state(
            self.repository,
            ("muse",),
            self.locations,
            _LAUNCHER_SOURCE,
            muse_panels=panels,
        )
        self.assertIn(
            (_ROOT_MUSE, "workspace/custom-skills/adf_note_taker_take_note/SKILL.md"), state.files
        )
        self.assertIn((ROOT_ADF, "dist/muse/environment/notes/README.md"), state.files)
        self.assertEqual(state.registrations, ())
        rules_blocks = [block for block in state.text_blocks if block.name == "RULES"]
        self.assertEqual(len(rules_blocks), 1)
        self.assertEqual(rules_blocks[0].file_path, "AGENTS.md")
        self.assertIn("Keep notes short.", rules_blocks[0].content)

    def test_selection_round_trip_and_default(self) -> None:
        panels = load_muse_panels(self.repository_root)
        selection = Selection(
            harnesses=("muse",),
            pack_names=("note-taker",),
            skill_names=(),
            commands={},
            muse_panel_names=("notes",),
        )
        selection_path = self.root / "deploy.json"
        selection_path.write_text(render_selection(selection), encoding="utf-8")
        self.assertEqual(load_selection(selection_path), selection)
        self.assertEqual(problems_of(selection, self.repository, muse_panels=panels), [])

        # The Muse root is the home directory, and a plain "workspace" folder
        # proves nothing: Muse is never proposed, only named explicitly.
        # Without this, init on a machine without Muse would target
        # "~/AGENTS.md" and "~/workspace/custom-skills/".
        (self.home / "workspace").mkdir()
        proposed = default_selection(self.repository, self.locations)
        self.assertNotIn("muse", proposed.harnesses)
        self.assertEqual(proposed.muse_panel_names, ())

    def test_panel_selection_needs_its_pack_and_the_muse_harness(self) -> None:
        panels = load_muse_panels(self.repository_root)
        self.assertEqual(panels[0].required_packs, ("note-taker",))

        def problems(harnesses: tuple[str, ...], pack_names: tuple[str, ...]) -> list[str]:
            selection = Selection(
                harnesses=harnesses,
                pack_names=pack_names,
                skill_names=(),
                commands={},
                muse_panel_names=("notes",),
            )
            return problems_of(selection, self.repository, muse_panels=panels)

        panel_only = problems((), ())
        self.assertTrue(any("needs pack(s) ['note-taker']" in problem for problem in panel_only))
        self.assertTrue(any("needs 'muse' in 'harnesses'" in problem for problem in panel_only))
        self.assertTrue(any("needs 'muse'" in problem for problem in problems((), ("note-taker",))))
        self.assertTrue(any("needs pack(s)" in problem for problem in problems(("muse",), ())))
        self.assertEqual(problems(("muse",), ("note-taker",)), [])

    def test_panel_materials_follow_adf_home_and_python_command(self) -> None:
        panels = load_muse_panels(self.repository_root)
        adf_home = Path("custom ADF$Muse's")
        locations = resolve_locations({"ADF_HOME": str(adf_home)}, self.home)
        state = build_desired_state(
            self.repository,
            ("muse",),
            locations,
            _LAUNCHER_SOURCE,
            muse_panels=panels,
            python_command="python3",
        )
        panel_text = state.files[(ROOT_ADF, "dist/muse/environment/notes/README.md")].decode("utf-8")
        command_arguments = shlex.split(panel_text.splitlines()[-1])
        expected_launcher = (adf_home / "bin/adf_launch.py").absolute().as_posix()
        self.assertEqual(command_arguments[:2], ["python3", expected_launcher])
        self.assertNotIn("{{adf:", panel_text)
        # The launcher and the pack scripts the panel runs are deployed with it.
        self.assertIn((ROOT_ADF, "bin/adf_launch.py"), state.files)
        self.assertIn((ROOT_ADF, "dist/packs/note-taker/scripts/guard.py"), state.files)

    def test_skill_folder_collision_is_refused(self) -> None:
        # Pack "a-b" skill "c" and pack "a" skill "b-c" both become "adf_a_b_c".
        for pack_name, skill_name in (("a-b", "c"), ("a", "b-c")):
            skill_directory = self.repository_root / "plugins" / pack_name / "skills" / skill_name
            skill_directory.mkdir(parents=True)
            (self.repository_root / "plugins" / pack_name / "plugin.json").write_text(
                json.dumps({"name": pack_name, "version": "1.0.0"}), encoding="utf-8"
            )
            (skill_directory / "SKILL.md").write_text(
                f"---\nname: {skill_name}\ndescription: Collision.\n---\n\nBody.\n",
                encoding="utf-8",
            )

        repository = load_repository(self.repository_root)
        with self.assertRaises(RepositoryError) as raised:
            build_artifacts(repository, "muse")

        message = str(raised.exception)
        self.assertIn("adf_a_b_c", message)
        self.assertIn("pack 'a-b' skill 'c'", message)
        self.assertIn("pack 'a' skill 'b-c'", message)

    def test_standalone_skill_collision_is_refused(self) -> None:
        # A standalone skill "note-taker-take-note" lands in the same folder
        # as pack "note-taker" skill "take-note".
        skill_directory = self.repository_root / "skills" / "note-taker-take-note"
        skill_directory.mkdir(parents=True)
        (skill_directory / "SKILL.md").write_text(
            "---\nname: note-taker-take-note\ndescription: Collision.\n---\n\nBody.\n",
            encoding="utf-8",
        )
        repository = load_repository(self.repository_root)
        with self.assertRaises(RepositoryError) as raised:
            build_artifacts(repository, "muse")

        message = str(raised.exception)
        self.assertIn("adf_note_taker_take_note", message)
        self.assertIn("standalone skill 'note-taker-take-note'", message)

    def test_bundled_skill_yaml_is_not_overwritten(self) -> None:
        bundled = (
            self.repository_root
            / "plugins" / "note-taker" / "skills" / "take-note" / "skill.yaml"
        )
        bundled.write_text("name: mine\n", encoding="utf-8")
        repository = load_repository(self.repository_root)
        with self.assertRaises(RepositoryError) as raised:
            build_artifacts(repository, "muse")

        self.assertIn("skill.yaml", str(raised.exception))
        self.assertIn("pack 'note-taker' skill 'take-note'", str(raised.exception))

    def test_bundled_directory_with_descriptor_name_is_refused(self) -> None:
        bundled_directory = (
            self.repository_root / "plugins" / "note-taker" / "skills" / "take-note" / "Skill.YAML"
        )
        bundled_directory.mkdir()
        (bundled_directory / "settings.json").write_text("{}", encoding="utf-8")
        repository = load_repository(self.repository_root)
        with self.assertRaisesRegex(RepositoryError, "Skill[.]YAML/settings[.]json"):
            build_artifacts(repository, "muse")


if __name__ == "__main__":
    unittest.main()
