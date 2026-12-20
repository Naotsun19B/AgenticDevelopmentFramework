"""Tests of generating, checking and registering Paseo plugins. They need no Paseo and no network.

The Paseo CLI and the package manager are replaced by a stand-in that keeps
the daemon's configuration in a file, as the real daemon does, and creates the
folder a real install would create.

Run from the repository root:

    python -m unittest discover -s tests/deploy
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

# Repository root, two levels above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent.parent

# The deploy modules import each other as top-level modules, as they do when run as a script.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy"))

from appliers import apply_plan  # noqa: E402
from desired_states import REGISTRATION_PASEO_PLUGIN, DesiredState, Registration, build_desired_state  # noqa: E402
from environments import (  # noqa: E402
    PASEO_PATCHES_SOURCE,
    PASEO_PLUGINS_SOURCE,
    load_paseo_plugins,
    paseo_plugin_files,
    validate_paseo_plugins,
)
from locations import (  # noqa: E402
    PASEO_CHECK_DIRECTORY,
    PASEO_LOADED_PATH,
    PASEO_PLUGINS_DIRECTORY,
    RECORD_PATH,
    ROOT_PASEO,
    Locations,
    resolve_locations,
)
from packs import load_repository  # noqa: E402
from paseo_registrars import PaseoRegistrar  # noqa: E402
from planners import Plan, build_plan  # noqa: E402
from records import load_record  # noqa: E402
from registrars import RegistrationError  # noqa: E402
from selections import Selection, default_selection, load_selection, problems_of, render_selection  # noqa: E402
from selections import selected_paseo_plugins, selected_repository  # noqa: E402

# Stand-in for the launcher source.
_LAUNCHER_SOURCE: Final = b"# launcher\n"

# Command lines the selection gives for the two programs, so that the search path is never consulted.
_COMMANDS: Final = {"paseo": ("paseo-cli",), "npm": ("package-manager",)}

# ID and folder name of the plugin of the temporary repository.
_PLUGIN_ID: Final = "panel"

# Package file of that plugin.
_PACKAGE_TEXT: Final = json.dumps({"name": "panel", "scripts": {"typecheck": "tsc --noEmit"}})


def _write_repository(root: Path) -> None:
    """Create a repository with one pack and one Paseo plugin that takes a file and a folder from it."""
    pack_directory = root / "plugins" / "tracker"
    (pack_directory / "core" / "views").mkdir(parents=True)
    (pack_directory / "plugin.json").write_text(json.dumps({"name": "tracker", "version": "1.0.0"}), encoding="utf-8")
    (pack_directory / "core" / "parser.js").write_bytes(b"// parser\n")
    (pack_directory / "core" / "views" / "summary.ts").write_bytes(b"// summary\n")

    plugin_directory = root / PASEO_PLUGINS_SOURCE / _PLUGIN_ID
    (plugin_directory / "server").mkdir(parents=True)
    (plugin_directory / "node_modules" / "left-over").mkdir(parents=True)
    (plugin_directory / "paseo-plugin.json").write_text(json.dumps({"id": _PLUGIN_ID}), encoding="utf-8")
    (plugin_directory / "package.json").write_text(_PACKAGE_TEXT, encoding="utf-8")
    (plugin_directory / "server" / "watch.ts").write_bytes(b"// watch\n")
    (plugin_directory / "node_modules" / "left-over" / "index.js").write_bytes(b"// not a source\n")
    plugin_imports = [
        {"to": "server/vendored-modules/tracker", "from": "pack:tracker/core"},
        {"to": "server/vendored-modules/tracker/parser.js", "from": "pack:tracker/core/views/summary.ts"},
    ]
    (plugin_directory / "imports.json").write_text(json.dumps({"imports": plugin_imports}), encoding="utf-8")


class FakeTools:
    """Stands in for the Paseo CLI and the package manager."""

    def __init__(self, locations: Locations) -> None:
        # Where the stand-in keeps the daemon's configuration and finds the plugin folders.
        self._locations = locations

        # Every command line that was run, joined with spaces.
        self.calls: list[str] = []

        # What the daemon reports about itself.
        self.daemon_state = "running"

        # Exit code of the type check.
        self.check_exit_code = 0

        # Status the daemon reports for every plugin.
        self.plugin_status = "running"

        self.write_config({"pluginsEnabled": True, "plugins": {}})

    def read_config(self) -> dict[str, Any]:
        """Return the daemon's configuration."""
        return json.loads(self._locations.path_of(ROOT_PASEO, "config.json").read_text(encoding="utf-8"))

    def write_config(self, config: dict[str, Any]) -> None:
        """Replace the daemon's configuration."""
        config_path = self._locations.path_of(ROOT_PASEO, "config.json")
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(json.dumps(config), encoding="utf-8")

    def run(self, command_line: list[str]) -> tuple[int, str]:
        """Carry out a command line the way the real program would, as far as the tool can see."""
        self.calls.append(" ".join(command_line))
        program, *arguments = command_line
        if program == "package-manager":
            return self._run_package_manager(arguments)

        if arguments[:2] == ["daemon", "status"]:
            return (0, "A notice in front of the answer.\n" + json.dumps({"localDaemon": self.daemon_state}))

        config = self.read_config()
        if arguments[:2] == ["plugin", "install"]:
            config["plugins"][arguments[4]] = {"path": arguments[2], "enabled": True}
        elif arguments[:2] == ["plugin", "remove"]:
            del config["plugins"][arguments[2]]
        elif arguments[:2] == ["plugin", "ls"]:
            return (0, json.dumps([{"id": arguments[2], "status": self.plugin_status, "error": "it threw"}]))

        self.write_config(config)
        return (0, "")

    def _run_package_manager(self, arguments: list[str]) -> tuple[int, str]:
        """Create the dependency folder on an install, and answer the type check."""
        package_directory = Path(arguments[arguments.index("--prefix") + 1])
        if arguments[0] == "install":
            (package_directory / "node_modules").mkdir()
            (package_directory / "node_modules" / "installed.txt").write_text("installed\n", encoding="utf-8")
            return (0, "")

        return (self.check_exit_code, "server/watch.ts(1,1): error TS0000: broken")


class PaseoTestCase(unittest.TestCase):
    """Base class that provides a temporary repository, temporary homes and the stand-in tools."""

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

        # Stand-in for the Paseo CLI and the package manager.
        self.tools = FakeTools(self.locations)

        # The registrar under test.
        self.registrar = PaseoRegistrar(self.locations, dict(_COMMANDS), self.tools.run)

        # Folder the generated plugin is written to.
        self.plugin_directory = self.locations.adf_path(f"{PASEO_PLUGINS_DIRECTORY}/{_PLUGIN_ID}")

    def desired(self) -> DesiredState:
        """Return the desired state that deploys the plugin and nothing else."""
        return build_desired_state(
            self.repository,
            (),
            self.locations,
            _LAUNCHER_SOURCE,
            load_paseo_plugins(self.repository.root),
        )

    def plan(self, desired_state: DesiredState) -> Plan:
        """Plan towards a desired state from what the record says is owned."""
        owned_record = load_record(self.locations.adf_path(RECORD_PATH))
        return build_plan(desired_state, owned_record, self.locations, self.registrar)

    def deploy(self, desired_state: DesiredState) -> Plan:
        """Check, plan and apply a desired state, and return the plan that was applied."""
        plan = self.plan(desired_state)
        self.assertEqual(self.registrar.check(plan, desired_state), [])
        committed_record = load_record(self.locations.adf_path(RECORD_PATH))
        apply_plan(plan, desired_state, committed_record, self.locations, self.registrar)
        return plan


class SourceTests(PaseoTestCase):
    """What is generated from the sources of a plugin."""

    def test_plugin_carries_its_sources_and_its_imports(self) -> None:
        """A generated plugin holds its own files and the copies it declared, and nothing else."""
        (plugin,) = load_paseo_plugins(self.repository.root)
        plugin_files = paseo_plugin_files(self.repository.root, plugin)
        self.assertEqual(
            sorted(plugin_files),
            [
                "package.json",
                "paseo-plugin.json",
                "server/vendored-modules/tracker/parser.js",
                "server/vendored-modules/tracker/views/summary.ts",
                "server/watch.ts",
            ],
        )
        # The later import replaced the file the folder import brought.
        self.assertEqual(plugin_files["server/vendored-modules/tracker/parser.js"], b"// summary\n")

    def test_provider_folder_keeps_the_published_plugin_id(self) -> None:
        """Moving an integration must not change the user's selected plugin or shadow a standard plugin."""
        root = self.repository.root
        directory = root / PASEO_PATCHES_SOURCE / "codex-custom"
        plugin = directory / "plugin"
        (plugin / "server").mkdir(parents=True)
        metadata = {"id": "codex-tab-close", "customProviderId": directory.name}
        (directory / "patch.json").write_text(json.dumps(metadata), encoding="utf-8")
        (plugin / "package.json").write_text(_PACKAGE_TEXT, encoding="utf-8")
        (plugin / "paseo-plugin.json").write_text(json.dumps({"id": metadata["id"]}), encoding="utf-8")
        (plugin / "server" / "provider.js").write_bytes(b"// built provider\n")
        plugins = load_paseo_plugins(root)
        self.assertEqual(validate_paseo_plugins(root, plugins), [])
        self.assertEqual([entry.plugin_id for entry in plugins if entry.is_patch], ["codex-tab-close"])

        (root / PASEO_PLUGINS_SOURCE / metadata["id"]).mkdir()
        self.assertTrue(validate_paseo_plugins(root, plugins))

    def test_valid_sources_have_no_findings(self) -> None:
        """The temporary repository passes the checks."""
        plugins = load_paseo_plugins(self.repository.root)
        self.assertEqual(validate_paseo_plugins(self.repository.root, plugins), [])

    def test_broken_sources_are_reported(self) -> None:
        """A wrong ID, a missing source and a destination outside the copies folder are each reported."""
        plugin_directory = self.repository.root / PASEO_PLUGINS_SOURCE / _PLUGIN_ID
        (plugin_directory / "paseo-plugin.json").write_text(json.dumps({"id": "other"}), encoding="utf-8")
        plugin_imports = [
            {"to": "server/vendored-modules/gone.js", "from": "pack:tracker/core/gone.js"},
            {"to": "server/parser.js", "from": "pack:tracker/core/parser.js"},
            {"to": "server/vendored-modules/up.js", "from": "pack:../outside.js"},
            {"to": "server/vendored-modules/far.js", "from": "elsewhere:far.js"},
        ]
        (plugin_directory / "imports.json").write_text(json.dumps({"imports": plugin_imports}), encoding="utf-8")
        plugins = load_paseo_plugins(self.repository.root)
        messages = [finding.message for finding in validate_paseo_plugins(self.repository.root, plugins)]
        self.assertEqual(len(messages), 5)
        self.assertTrue(any("equal to the folder name" in message for message in messages))
        self.assertTrue(any("does not exist" in message for message in messages))
        self.assertTrue(any("must lie inside" in message for message in messages))
        self.assertTrue(any("without '..'" in message for message in messages))
        self.assertTrue(any("origin must be one of" in message for message in messages))

    def test_changed_import_changes_the_registration(self) -> None:
        """Changing a file a plugin takes from a pack makes the plugin's registration differ."""
        (first_registration,) = self.desired().registrations
        (self.repository.root / "plugins" / "tracker" / "core" / "views" / "summary.ts").write_bytes(b"// changed\n")
        (second_registration,) = self.desired().registrations
        self.assertEqual(first_registration.kind, REGISTRATION_PASEO_PLUGIN)
        self.assertEqual(first_registration.name, _PLUGIN_ID)
        self.assertNotEqual(first_registration.detail, second_registration.detail)


class SelectionTests(PaseoTestCase):
    """How the selection file names the Paseo plugins."""

    def test_claude_mailbox_is_optional(self) -> None:
        """Filtering an install must leave the source and other installations intact."""
        repository = load_repository(REPOSITORY_ROOT)
        selection_path = self.sandbox / "deploy.json"
        selection_path.write_text(
            '{"packs":["session-coordination","peer-message-view"],'
            '"features":{"session-coordination.claude-messaging":false,"peer-message-view.claude":false},'
            '"environments":{"paseo":{"plugins":["peer-message-view"]}}}',
            encoding="utf-8",
        )
        selection = load_selection(selection_path)
        self.assertFalse(json.loads(render_selection(selection))["features"]["session-coordination.claude-messaging"])
        filtered = selected_repository(repository, selection)
        self.assertNotIn("peer-message-view", filtered.extensions["claude"])
        self.assertNotIn("session-coordination", filtered.extensions["claude"])
        self.assertNotIn("SendMessage", json.dumps(filtered.overlays["claude"]["session-coordination"]))
        self.assertIn("SendMessage", json.dumps(repository.overlays["claude"]["session-coordination"]))
        self.assertIn("session-coordination", repository.extensions["claude"])
        for harness, extensions in repository.extensions.items():
            if harness != "claude":
                self.assertNotIn("peer-message-view", extensions)

        plugins = selected_paseo_plugins(load_paseo_plugins(REPOSITORY_ROOT), selection, repository)
        files = paseo_plugin_files(REPOSITORY_ROOT, plugins[0])
        self.assertIn(b"IS_CLAUDE_ENABLED = false", files["client/features.ts"])
        self.assertIn(b"IS_ANTIGRAVITY_ENABLED = true", files["client/features.ts"])
        self.assertIn(b"ANTIGRAVITY_SEND_MESSAGE_TOOL", files["index.client.tsx"])

    def test_selection_round_trips(self) -> None:
        """A rendered selection loads back with the same plugins."""
        selection = Selection(harnesses=(), pack_names=(), skill_names=(), commands={}, paseo_plugin_names=("panel",))
        selection_path = self.sandbox / "deploy.json"
        selection_path.write_text(render_selection(selection), encoding="utf-8")
        self.assertEqual(load_selection(selection_path), selection)

    def test_legacy_unreal_selection(self) -> None:
        """Upgrade a legacy selection without installing both IDs."""
        selection_path = self.sandbox / "deploy.json"
        selection = Selection(
            harnesses=(),
            pack_names=(),
            skill_names=(),
            commands={},
            paseo_plugin_names=("unreal-build", "panel", "unreal-tasks"),
        )
        selection_path.write_text(render_selection(selection), encoding="utf-8")
        self.assertEqual(load_selection(selection_path).paseo_plugin_names, ("unreal-tasks", "panel"))

    def test_default_selection_follows_the_paseo_home(self) -> None:
        """Plugins are proposed only on a machine that has a Paseo home."""
        plugins = load_paseo_plugins(self.repository.root)
        self.assertEqual(default_selection(self.repository, self.locations, plugins).paseo_plugin_names, ("panel",))
        without_paseo = resolve_locations({}, self.sandbox / "empty-home")
        self.assertEqual(default_selection(self.repository, without_paseo, plugins).paseo_plugin_names, ())

    def test_unknown_plugin_is_a_problem(self) -> None:
        """A selection that names a plugin the repository does not have is refused."""
        selection = Selection(harnesses=(), pack_names=(), skill_names=(), commands={}, paseo_plugin_names=("gone",))
        problems = problems_of(selection, self.repository, load_paseo_plugins(self.repository.root))
        self.assertEqual(problems, ["the selection names an unknown Paseo plugin: gone"])


class RegistrarTests(PaseoTestCase):
    """Checking a plugin and making the daemon run it."""

    def test_first_deploy_installs_the_checked_plugin(self) -> None:
        """A new plugin is type-checked in a scratch folder, written, installed and remembered."""
        desired_state = self.desired()
        self.deploy(desired_state)
        self.assertTrue((self.plugin_directory / "server" / "vendored-modules" / "tracker" / "parser.js").is_file())
        # The dependencies the check installed were moved over, so they were installed once.
        self.assertTrue((self.plugin_directory / "node_modules" / "installed.txt").is_file())
        self.assertEqual(sum(1 for call in self.tools.calls if call.startswith("package-manager install")), 1)
        self.assertFalse(self.locations.adf_path(f"{PASEO_CHECK_DIRECTORY}/{_PLUGIN_ID}").exists())
        self.assertFalse((self.plugin_directory / "package-lock.json").exists())
        self.assertIn(f"paseo-cli plugin install {self.plugin_directory} --id {_PLUGIN_ID}", self.tools.calls)
        self.assertTrue(all(self.registrar.is_current(registration) for registration in desired_state.registrations))
        self.assertEqual(self.plan(desired_state).change_count, 0)

    def test_changed_plugin_is_checked_against_installed_dependencies_and_reloaded(self) -> None:
        """A change that leaves the package file alone borrows the installed dependencies and reloads."""
        self.deploy(self.desired())
        self.tools.calls.clear()
        watch_path = self.repository.root / PASEO_PLUGINS_SOURCE / _PLUGIN_ID / "server" / "watch.ts"
        watch_path.write_bytes(b"// changed\n")
        self.deploy(self.desired())
        self.assertEqual(
            [call.split(" ", 3)[:3] for call in self.tools.calls if "plugin" in call.split(" ")[1:2]],
            [["paseo-cli", "plugin", "reload"], ["paseo-cli", "plugin", "ls"]],
        )
        self.assertFalse(any(call.startswith("package-manager install") for call in self.tools.calls))
        # The borrowed dependencies survived the removal of the scratch folder.
        self.assertTrue((self.plugin_directory / "node_modules" / "installed.txt").is_file())
        self.assertEqual((self.plugin_directory / "server" / "watch.ts").read_bytes(), b"// changed\n")

    def test_plugin_installed_from_another_folder_is_moved(self) -> None:
        """A plugin the daemon runs from elsewhere is removed and installed from the generated folder."""
        self.tools.write_config({"pluginsEnabled": True, "plugins": {_PLUGIN_ID: {"path": "/somewhere/else"}}})
        self.deploy(self.desired())
        plugin_calls = [call for call in self.tools.calls if call.startswith("paseo-cli plugin")]
        self.assertEqual(plugin_calls[0], f"paseo-cli plugin remove {_PLUGIN_ID}")
        self.assertTrue(plugin_calls[1].startswith("paseo-cli plugin install"))
        self.assertEqual(self.tools.read_config()["plugins"][_PLUGIN_ID]["path"], str(self.plugin_directory))

    def test_failed_check_writes_nothing(self) -> None:
        """A plugin that does not type-check is reported, and its folder is not created."""
        self.tools.check_exit_code = 2
        desired_state = self.desired()
        failures = self.registrar.check(self.plan(desired_state), desired_state)
        self.assertEqual(len(failures), 1)
        self.assertIn("error TS0000", failures[0])
        self.assertFalse(self.plugin_directory.exists())
        self.assertFalse(self.locations.adf_path(f"{PASEO_CHECK_DIRECTORY}/{_PLUGIN_ID}").exists())

    def test_stopped_daemon_fails_the_check(self) -> None:
        """Without a running daemon nothing is checked or installed."""
        self.tools.daemon_state = "stopped"
        desired_state = self.desired()
        failures = self.registrar.check(self.plan(desired_state), desired_state)
        self.assertEqual(len(failures), 1)
        self.assertIn("not running", failures[0])
        self.assertFalse(any(call.startswith("package-manager") for call in self.tools.calls))

    def test_disabled_plugins_fail_the_check(self) -> None:
        """A daemon that does not take plugins is reported, and the switch is left as the user set it."""
        self.tools.write_config({"pluginsEnabled": False, "plugins": {}})
        desired_state = self.desired()
        failures = self.registrar.check(self.plan(desired_state), desired_state)
        self.assertEqual(len(failures), 1)
        self.assertIn("turned off", failures[0])
        self.assertIs(self.tools.read_config()["pluginsEnabled"], False)

    def test_plugin_that_does_not_load_is_an_error(self) -> None:
        """A plugin the daemon reports as failed stops the deploy and is not remembered as loaded."""
        self.tools.plugin_status = "failed"
        desired_state = self.desired()
        plan = self.plan(desired_state)
        self.assertEqual(self.registrar.check(plan, desired_state), [])
        committed_record = load_record(self.locations.adf_path(RECORD_PATH))
        with self.assertRaises(RegistrationError) as raised:
            apply_plan(plan, desired_state, committed_record, self.locations, self.registrar)

        self.assertIn("it threw", str(raised.exception))
        self.assertFalse(self.locations.adf_path(PASEO_LOADED_PATH).exists())
        self.assertFalse(self.registrar.is_current(desired_state.registrations[0]))

    def test_removed_plugin_leaves_nothing(self) -> None:
        """Deselecting a plugin takes it out of the daemon and deletes its folder with the dependencies."""
        self.deploy(self.desired())
        empty_state = build_desired_state(self.repository, (), self.locations, _LAUNCHER_SOURCE, ())
        self.deploy(empty_state)
        self.assertEqual(self.tools.read_config()["plugins"], {})
        self.assertFalse(self.plugin_directory.exists())
        loaded_plugins = json.loads(self.locations.adf_path(PASEO_LOADED_PATH).read_text(encoding="utf-8"))
        self.assertEqual(loaded_plugins, {"plugins": {}})

    def test_redirected_home_is_handed_to_paseo(self) -> None:
        """A Paseo home that is not the usual one is named in every Paseo command."""
        redirected_home = self.sandbox / "other-paseo"
        locations = resolve_locations({"PASEO_HOME": str(redirected_home)}, self.sandbox / "home")
        tools = FakeTools(locations)
        registrar = PaseoRegistrar(locations, dict(_COMMANDS), tools.run)
        registrar.remove(Registration(REGISTRATION_PASEO_PLUGIN, "absent", ""))
        tools.write_config({"pluginsEnabled": True, "plugins": {"absent": {"path": "/somewhere"}}})
        registrar.remove(Registration(REGISTRATION_PASEO_PLUGIN, "absent", ""))
        self.assertEqual(tools.calls, [f"paseo-cli plugin remove absent --home {redirected_home}"])


if __name__ == "__main__":
    unittest.main()
