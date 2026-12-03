"""Tests of generating, packaging and installing what a VS Code profile gets. They need no VS Code and no network.

The VS Code command line and the extension packager are replaced by a stand-in
that remembers which extensions each profile has, as VS Code does, and writes
the package file a real packager would write.

Run from the repository root:

    python -m unittest discover -s tests/deploy
"""

from __future__ import annotations

import json
import shutil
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
from desired_states import (  # noqa: E402
    REGISTRATION_VSCODE_EXTENSION,
    REGISTRATION_VSCODE_MARKETPLACE_EXTENSION,
    DesiredState,
    build_desired_state,
)
from locations import (  # noqa: E402
    ASSETS_DIRECTORY,
    RECORD_PATH,
    ROOT_ADF,
    ROOT_VSCODE,
    VSCODE_CHECK_DIRECTORY,
    VSCODE_EXTENSIONS_DIRECTORY,
    VSCODE_INSTALLED_PATH,
    VSCODE_USER_LAYERS_DIRECTORY,
    Locations,
    resolve_locations,
)
from packs import RepositoryError, load_repository  # noqa: E402
from planners import Plan, build_plan  # noqa: E402
from records import load_record  # noqa: E402
from selections import (  # noqa: E402
    Selection,
    SelectionError,
    load_selection,
    problems_of,
    render_selection,
    selected_vscode_target,
)
from vscode_registrars import VscodeRegistrar  # noqa: E402
from vscode_sources import (  # noqa: E402
    VSCODE_EXTENSIONS_SOURCE,
    VSCODE_PROFILES_SOURCE,
    load_user_layers,
    load_vscode_sources,
    read_commented_json,
    resolve_vscode_profile,
    validate_vscode_sources,
    vscode_extension_files,
)

# Stand-in for the launcher source.
_LAUNCHER_SOURCE: Final = b"# launcher\n"

# Command lines the selection gives for the two programs, so that the search path is never consulted.
_COMMANDS: Final = {"code": ("code-cli",), "vsce": ("packager",)}

# Name, publisher and ID of the extension of the temporary repository.
_EXTENSION_NAME: Final = "panel"
_PUBLISHER: Final = "acme"
_EXTENSION_ID: Final = "acme.panel"

# Version of that extension in its sources.
_SOURCE_VERSION: Final = "1.2.0"

# Name VS Code shows for the profile of the tests, and the folder VS Code chose for it.
_PROFILE_NAME: Final = "Work"
_PROFILE_FOLDER: Final = "abc123"

# Registration names of the extension and of the three marketplace extensions in that profile: two from the
# layers of the repository, one from the user's layer.
_EXTENSION_REGISTRATION: Final = f"{_EXTENSION_ID}@{_PROFILE_NAME}"
_MARKETPLACE_REGISTRATIONS: Final = (
    f"Vendor.Tool@{_PROFILE_NAME}",
    f"other.pack@{_PROFILE_NAME}",
    f"user.theme@{_PROFILE_NAME}",
)

# Settings file of the user's base layer. The comments and the address inside a string must both survive the reading.
_COMMON_SETTINGS: Final = b"""// Settings of every profile.
{
\t// Width of a tab.
\t"editor.tabSize": 4,
\t"files.exclude": {"**/a": true}, // trailing comment
\t"list.items": ["one"],
\t"help.address": "https://example.invalid/help"
}
"""


def _write_json(file_path: Path, content: Any) -> None:
    """Write a JSON file with line feeds, creating the folders on the way to it."""
    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_bytes((json.dumps(content) + "\n").encode("utf-8"))


def _write_repository(root: Path) -> None:
    """Create a repository with one pack, one VS Code extension that takes a file from it, and two layers.

    The layers of the repository list extensions only.
    """
    pack_directory = root / "plugins" / "tracker"
    _write_json(pack_directory / "plugin.json", {"name": "tracker", "version": "1.0.0"})
    (pack_directory / "core").mkdir()
    (pack_directory / "core" / "parser.js").write_bytes(b"// parser\n")

    extension_directory = root / VSCODE_EXTENSIONS_SOURCE / _EXTENSION_NAME
    package = {"name": _EXTENSION_NAME, "publisher": _PUBLISHER, "version": _SOURCE_VERSION}
    _write_json(extension_directory / "package.json", package)
    (extension_directory / "extension.js").write_bytes(b"// extension\n")
    extension_imports = [
        {"to": "vendored-modules/parser.js", "from": "pack:tracker/core/parser.js"},
        {"to": "vendored-modules/icons/mark.woff", "from": "local:vscode/panel/mark.woff"},
    ]
    _write_json(extension_directory / "imports.json", {"imports": extension_imports})

    common_directory = root / VSCODE_PROFILES_SOURCE / "common"
    common_extensions = {"marketplace": [{"id": "Vendor.Tool", "why": "needed"}], "local": [{"id": _EXTENSION_ID}]}
    _write_json(common_directory / "extensions.json", common_extensions)

    engine_directory = root / VSCODE_PROFILES_SOURCE / "engine"
    _write_json(engine_directory / "extensions.json", {"marketplace": [{"id": "vendor.tool"}, {"id": "other.pack"}]})


def _write_user_layers(layers_directory: Path) -> None:
    """Create the user's own layers that go with the two layers of the repository."""
    common_directory = layers_directory / "common"
    common_directory.mkdir(parents=True)
    (common_directory / "settings.json").write_bytes(_COMMON_SETTINGS)
    _write_json(common_directory / "keybindings.json", [{"key": "ctrl+e", "command": "open"}])

    engine_directory = layers_directory / "engine"
    engine_settings = {"editor.tabSize": 2, "files.exclude": {"**/b": True}, "list.items": ["two"]}
    _write_json(engine_directory / "settings.json", engine_settings)
    _write_json(engine_directory / "keybindings.json", [{"key": "f5", "command": "build", "when": "editorFocus"}])
    _write_json(engine_directory / "extensions.json", {"marketplace": [{"id": "user.theme"}, {"id": "OTHER.pack"}]})


class FakeVscode:
    """Stands in for the VS Code command line and the extension packager."""

    def __init__(self) -> None:
        # Version of every extension a profile has, keyed by profile name and extension ID.
        self.installed: dict[str, dict[str, str]] = {}

        # Every command line that was run, joined with spaces.
        self.calls: list[str] = []

        # Exit code of the packager.
        self.package_exit_code = 0

    def run(self, command_line: list[str], working_directory: Path | None = None) -> tuple[int, str]:
        """Carry out a command line the way the real program would, as far as the tool can see."""
        self.calls.append(" ".join(command_line))
        program, *arguments = command_line
        if program == "packager":
            return self._run_packager(arguments, working_directory)

        profile_name = (arguments[arguments.index("--profile") + 1] if "--profile" in arguments else "")
        profile_extensions = self.installed.setdefault(profile_name, {})
        if "--list-extensions" in arguments:
            listed_lines = [f"{extension_id}@{version}" for extension_id, version in profile_extensions.items()]
            return (0, "\n".join(["Extensions installed on this profile:", *listed_lines]))

        if "--install-extension" in arguments:
            install_target = arguments[arguments.index("--install-extension") + 1]
            if install_target.endswith(".vsix"):
                packaged = json.loads(Path(install_target).read_text(encoding="utf-8"))
                self._forget(profile_extensions, packaged["id"])
                profile_extensions[packaged["id"]] = packaged["version"]
            else:
                self._forget(profile_extensions, install_target)
                profile_extensions[install_target] = "9.9.9"
        elif "--uninstall-extension" in arguments:
            self._forget(profile_extensions, arguments[arguments.index("--uninstall-extension") + 1])

        return (0, "")

    @staticmethod
    def _forget(profile_extensions: dict[str, str], extension_id: str) -> None:
        """Drop an extension from a profile, matching its ID without regard to case as VS Code does."""
        for listed_id in [listed_id for listed_id in profile_extensions if listed_id.lower() == extension_id.lower()]:
            del profile_extensions[listed_id]

    def _run_packager(self, arguments: list[str], working_directory: Path | None) -> tuple[int, str]:
        """Write a package that names the extension and the version of the folder it was run in."""
        if self.package_exit_code != 0 or working_directory is None:
            return (self.package_exit_code or 1, "ERROR  the manifest is broken")

        package = json.loads((working_directory / "package.json").read_text(encoding="utf-8"))
        packaged = {"id": f"{package['publisher']}.{package['name']}", "version": package["version"]}
        Path(arguments[arguments.index("--out") + 1]).write_text(json.dumps(packaged), encoding="utf-8")
        return (0, "")


class VscodeTestCase(unittest.TestCase):
    """Base class that provides a temporary repository, temporary homes and the stand-in tools."""

    def setUp(self) -> None:
        """Create the repository, the VS Code profile and the directories a deploy writes into."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that holds everything a test creates.
        self.sandbox = Path(temporary_directory.name).resolve()

        _write_repository(self.sandbox / "repository")

        # The loaded temporary repository.
        self.repository = load_repository(self.sandbox / "repository")

        # Roots below a temporary user home, so that nothing real is touched.
        self.locations: Locations = resolve_locations({}, self.sandbox / "home")

        # Folder of the user's own layers, which carry the settings and keybindings.
        self.user_layers_directory = self.locations.adf_path(VSCODE_USER_LAYERS_DIRECTORY)
        _write_user_layers(self.user_layers_directory)

        # Stand-in for the VS Code command line and the packager.
        self.tools = FakeVscode()

        # The registrar under test.
        self.registrar = VscodeRegistrar(self.locations, dict(_COMMANDS), self.tools.run)

        # What the install selection says: the engine layer goes into the profile of the tests.
        self.selection = Selection(
            harnesses=(),
            pack_names=(),
            skill_names=(),
            commands=dict(_COMMANDS),
            vscode_layer="engine",
            vscode_profile=_PROFILE_NAME,
        )

        # Directory of that profile.
        self.profile_directory = self.locations.path_of(ROOT_VSCODE, f"profiles/{_PROFILE_FOLDER}")

        storage = {"userDataProfiles": [{"name": _PROFILE_NAME, "location": _PROFILE_FOLDER}]}
        _write_json(self.locations.path_of(ROOT_VSCODE, "globalStorage/storage.json"), storage)

    def desired(self) -> DesiredState:
        """Return the desired state that deploys the selected layer and nothing else."""
        sources = load_vscode_sources(self.repository.root)
        return build_desired_state(
            self.repository,
            (),
            self.locations,
            _LAUNCHER_SOURCE,
            (),
            selected_vscode_target(sources, self.selection, self.locations),
        )

    def plan(self, desired_state: DesiredState) -> Plan:
        """Plan towards a desired state from what the record says is owned."""
        owned_record = load_record(self.locations.adf_path(RECORD_PATH))
        return build_plan(desired_state, owned_record, self.locations, self.registrar)

    def deploy(self, desired_state: DesiredState) -> Plan:
        """Check, plan and apply a desired state, and return the plan that was applied."""
        plan = self.plan(desired_state)
        self.assertEqual(plan.conflicts, ())
        self.assertEqual(self.registrar.check(plan, desired_state), [])
        committed_record = load_record(self.locations.adf_path(RECORD_PATH))
        apply_plan(plan, desired_state, committed_record, self.locations, self.registrar)
        return plan

    def installed_version(self) -> str | None:
        """Return the version of the extension the profile of the tests has, or None."""
        return self.tools.installed.get(_PROFILE_NAME, {}).get(_EXTENSION_ID)

    def profile_settings(self) -> dict[str, Any]:
        """Return the settings of the profile of the tests."""
        return json.loads((self.profile_directory / "settings.json").read_text(encoding="utf-8"))


class SourceTests(VscodeTestCase):
    """What is read from the sources of the extensions and the layers."""

    def test_comments_are_dropped_and_strings_are_kept(self) -> None:
        """A layer file may carry comments; two slashes inside a string are not one."""
        settings = read_commented_json(self.user_layers_directory / "common" / "settings.json")
        self.assertEqual(settings["editor.tabSize"], 4)
        self.assertEqual(settings["help.address"], "https://example.invalid/help")

    def test_unreadable_layer_file_is_an_error(self) -> None:
        """A layer file that is not JSON stops the load instead of counting as empty."""
        extensions_path = self.repository.root / VSCODE_PROFILES_SOURCE / "common" / "extensions.json"
        extensions_path.write_bytes(b"{ not json }\n")
        with self.assertRaises(RepositoryError):
            load_vscode_sources(self.repository.root)

    def test_unreadable_user_layer_file_is_a_selection_error(self) -> None:
        """A file of the user's layer that is not JSON stops the deploy instead of dropping the user's settings."""
        (self.user_layers_directory / "engine" / "settings.json").write_bytes(b"{ not json }\n")
        with self.assertRaises(SelectionError):
            self.desired()

    def test_layer_is_laid_over_the_base_layer(self) -> None:
        """Objects merge key by key, lists are joined, single values are replaced, and nothing is named twice."""
        sources = load_vscode_sources(self.repository.root)
        profile = resolve_vscode_profile(sources, "engine", load_user_layers(self.user_layers_directory, sources))
        self.assertEqual(profile.settings["editor.tabSize"], 2)
        self.assertEqual(profile.settings["files.exclude"], {"**/a": True, "**/b": True})
        self.assertEqual(profile.settings["list.items"], ["one", "two"])
        self.assertEqual([keybinding["key"] for keybinding in profile.keybindings], ["ctrl+e", "f5"])
        self.assertEqual(profile.marketplace_ids, ("Vendor.Tool", "other.pack", "user.theme"))
        self.assertEqual([extension.extension_id for extension in profile.extensions], [_EXTENSION_ID])

    def test_repository_layers_alone_give_extensions_only(self) -> None:
        """Without layers of the user, a profile gets the extensions of the repository and no setting at all."""
        profile = resolve_vscode_profile(load_vscode_sources(self.repository.root), "engine")
        self.assertEqual(profile.settings, {})
        self.assertEqual(profile.keybindings, ())
        self.assertEqual(profile.marketplace_ids, ("Vendor.Tool", "other.pack"))

    def test_user_layer_without_a_repository_layer_is_refused(self) -> None:
        """A folder of the user whose name no layer of the repository has is named instead of left unread."""
        _write_json(self.user_layers_directory / "Engine2" / "settings.json", {"editor.tabSize": 3})
        with self.assertRaises(SelectionError) as raised:
            self.desired()

        self.assertIn("Engine2", str(raised.exception))

    def test_user_layer_with_local_extensions_is_refused(self) -> None:
        """The extensions of the repository are chosen with its layer, not with the user's."""
        _write_json(self.user_layers_directory / "common" / "extensions.json", {"local": [{"id": _EXTENSION_ID}]})
        with self.assertRaises(SelectionError):
            self.desired()

    def test_user_layer_with_a_broken_rule_is_refused(self) -> None:
        """A keybinding rule of the user without a command is refused before anything is planned."""
        _write_json(self.user_layers_directory / "engine" / "keybindings.json", [{"key": "f5"}])
        with self.assertRaises(SelectionError):
            self.desired()

    def test_extension_carries_its_sources_and_its_imports(self) -> None:
        """A generated extension holds its own files and what it takes from a pack, but not the import list."""
        (extension,) = load_vscode_sources(self.repository.root).extensions
        extension_files = vscode_extension_files(self.repository.root, extension)
        self.assertEqual(sorted(extension_files), ["extension.js", "package.json", "vendored-modules/parser.js"])
        self.assertEqual(extension_files["vendored-modules/parser.js"], b"// parser\n")

    def test_local_asset_is_taken_when_it_is_there(self) -> None:
        """A file the user keeps on the machine is built in, and its absence is noted instead of failing."""
        self.assertTrue(any("mark.woff" in note for note in self.desired().notes))
        generated_path = f"{VSCODE_EXTENSIONS_DIRECTORY}/{_EXTENSION_NAME}/vendored-modules/icons/mark.woff"
        self.assertNotIn((ROOT_ADF, generated_path), self.desired().files)

        asset_path = self.locations.adf_path(f"{ASSETS_DIRECTORY}/vscode/panel/mark.woff")
        asset_path.parent.mkdir(parents=True)
        asset_path.write_bytes(b"font")
        desired_state = self.desired()
        self.assertEqual(desired_state.notes, ())
        self.assertEqual(desired_state.files[(ROOT_ADF, generated_path)], b"font")

    def test_valid_sources_have_no_findings(self) -> None:
        """The temporary repository passes the checks."""
        sources = load_vscode_sources(self.repository.root)
        self.assertEqual(validate_vscode_sources(self.repository.root, sources), [])

    def test_broken_sources_are_reported(self) -> None:
        """A wrong name, a version that cannot be counted up, an unknown extension and settings are reported."""
        extension_directory = self.repository.root / VSCODE_EXTENSIONS_SOURCE / _EXTENSION_NAME
        _write_json(extension_directory / "package.json", {"name": "other", "version": "1.2"})
        engine_directory = self.repository.root / VSCODE_PROFILES_SOURCE / "engine"
        _write_json(engine_directory / "settings.json", {})
        _write_json(engine_directory / "keybindings.json", [])
        sources = load_vscode_sources(self.repository.root)
        findings = validate_vscode_sources(self.repository.root, sources)
        messages = [finding.message for finding in findings]
        self.assertEqual(len(messages), 6)
        self.assertTrue(any("equal to the folder name" in message for message in messages))
        self.assertTrue(any("no 'publisher'" in message for message in messages))
        self.assertTrue(any("three numbers" in message for message in messages))
        self.assertTrue(any("no sources among the extensions" in message for message in messages))
        extensions_only_locations = sorted(
            finding.location for finding in findings if "lists extensions only" in finding.message
        )
        self.assertEqual(
            extensions_only_locations,
            [f"{VSCODE_PROFILES_SOURCE}/engine/keybindings.json", f"{VSCODE_PROFILES_SOURCE}/engine/settings.json"],
        )


class SelectionTests(VscodeTestCase):
    """How the selection file names the layer and the profile."""

    def test_selection_round_trips(self) -> None:
        """A rendered selection loads back with the same layer and profile."""
        selection_path = self.sandbox / "deploy.json"
        selection_path.write_text(render_selection(self.selection), encoding="utf-8")
        self.assertEqual(load_selection(selection_path), self.selection)

    def test_unknown_layer_is_a_problem(self) -> None:
        """A layer the sources do not have is named before anything is planned."""
        sources = load_vscode_sources(self.repository.root)
        self.assertEqual(problems_of(self.selection, self.repository, (), sources), [])
        self.selection = Selection((), (), (), {}, vscode_layer="gone")
        problems = problems_of(self.selection, self.repository, (), sources)
        self.assertEqual(problems, ["the selection names an unknown VS Code profile layer: gone"])

    def test_no_layer_deploys_nothing_to_vscode(self) -> None:
        """Without a layer the selection leaves VS Code alone."""
        sources = load_vscode_sources(self.repository.root)
        self.assertIsNone(selected_vscode_target(sources, Selection((), (), (), {}), self.locations))

    def test_profile_vscode_does_not_have_is_refused(self) -> None:
        """A profile is looked up in the list VS Code keeps, and never made up."""
        sources = load_vscode_sources(self.repository.root)
        self.selection = Selection((), (), (), {}, vscode_layer="engine", vscode_profile="Missing")
        with self.assertRaises(SelectionError):
            selected_vscode_target(sources, self.selection, self.locations)

    def test_default_profile_is_the_user_directory(self) -> None:
        """Without a profile name the settings go into the user directory itself."""
        self.selection = Selection((), (), (), {}, vscode_layer="common")
        desired_state = self.desired()
        self.assertEqual({json_key.file_path for json_key in desired_state.json_keys}, {"settings.json"})
        self.assertEqual(desired_state.registrations[-1].name, f"{_EXTENSION_ID}@")


class DeployTests(VscodeTestCase):
    """What a deploy leaves in the profile."""

    def test_desired_state_names_keys_rules_and_extensions(self) -> None:
        """Every setting is one key, every rule one item of the top-level list, every extension one registration."""
        desired_state = self.desired()
        settings_file = f"profiles/{_PROFILE_FOLDER}/settings.json"
        self.assertEqual(
            sorted(json_key.key_path for json_key in desired_state.json_keys),
            [("editor.tabSize",), ("files.exclude",), ("help.address",), ("list.items",)],
        )
        self.assertEqual({json_key.file_path for json_key in desired_state.json_keys}, {settings_file})
        self.assertEqual([list_item.list_path for list_item in desired_state.json_list_items], [(), ()])
        self.assertEqual(
            [(registration.kind, registration.name) for registration in desired_state.registrations],
            [
                (REGISTRATION_VSCODE_MARKETPLACE_EXTENSION, _MARKETPLACE_REGISTRATIONS[0]),
                (REGISTRATION_VSCODE_MARKETPLACE_EXTENSION, _MARKETPLACE_REGISTRATIONS[1]),
                (REGISTRATION_VSCODE_MARKETPLACE_EXTENSION, _MARKETPLACE_REGISTRATIONS[2]),
                (REGISTRATION_VSCODE_EXTENSION, _EXTENSION_REGISTRATION),
            ],
        )

    def test_without_user_layers_no_setting_is_deployed(self) -> None:
        """Without layers of the user, the profile gets extensions and its settings files are not touched."""
        shutil.rmtree(self.user_layers_directory)
        self.profile_directory.mkdir(parents=True)
        settings_text = '{\n\t// mine\n\t"editor.tabSize": 8\n}\n'
        (self.profile_directory / "settings.json").write_text(settings_text, encoding="utf-8", newline="\n")
        desired_state = self.desired()
        self.assertEqual(desired_state.json_keys, ())
        self.assertEqual(desired_state.json_list_items, ())

        self.deploy(desired_state)

        self.assertEqual((self.profile_directory / "settings.json").read_text(encoding="utf-8"), settings_text)
        self.assertFalse((self.profile_directory / "keybindings.json").exists())
        self.assertEqual(self.installed_version(), _SOURCE_VERSION)

    def test_deploy_fills_the_profile_and_keeps_what_the_user_wrote(self) -> None:
        """Settings and rules are merged into the user's files, and the extensions are installed."""
        (self.profile_directory).mkdir(parents=True)
        (self.profile_directory / "settings.json").write_bytes(b'{\n\t"window.zoomLevel": 1\n}\n')
        _write_json(self.profile_directory / "keybindings.json", [{"key": "f1", "command": "mine"}])

        self.deploy(self.desired())

        settings_text = (self.profile_directory / "settings.json").read_text(encoding="utf-8")
        self.assertIn('\n\t"editor.tabSize": 2', settings_text)
        self.assertEqual(self.profile_settings()["window.zoomLevel"], 1)
        keybindings = json.loads((self.profile_directory / "keybindings.json").read_text(encoding="utf-8"))
        self.assertEqual([keybinding["key"] for keybinding in keybindings], ["f1", "ctrl+e", "f5"])
        self.assertEqual(
            self.tools.installed[_PROFILE_NAME],
            {"Vendor.Tool": "9.9.9", "other.pack": "9.9.9", "user.theme": "9.9.9", _EXTENSION_ID: _SOURCE_VERSION},
        )
        self.assertTrue(all("--profile Work" in call for call in self.tools.calls if call.startswith("code-cli")))
        self.assertFalse(self.locations.adf_path(f"{VSCODE_CHECK_DIRECTORY}/{_EXTENSION_NAME}").exists())
        self.assertEqual(self.plan(self.desired()).change_count, 0)

    def test_setting_the_user_chose_differently_is_a_conflict(self) -> None:
        """A setting that is there with another value and was not written by the tool is not overwritten."""
        _write_json(self.profile_directory / "settings.json", {"editor.tabSize": 8})
        plan = self.plan(self.desired())
        self.assertEqual(len(plan.conflicts), 1)
        self.assertIn("editor.tabSize", plan.conflicts[0])

    def test_dropped_setting_and_rule_are_released(self) -> None:
        """What the layers no longer name stays in the profile as the user's own, and the tool stops owning it."""
        _write_json(self.profile_directory / "settings.json", {"window.zoomLevel": 1})
        self.deploy(self.desired())
        deployed_settings = self.profile_settings()
        deployed_keybindings = json.loads((self.profile_directory / "keybindings.json").read_text(encoding="utf-8"))
        _write_json(self.user_layers_directory / "engine" / "settings.json", {})
        _write_json(self.user_layers_directory / "engine" / "keybindings.json", [])
        _write_json(self.user_layers_directory / "common" / "settings.json", {"editor.tabSize": 4})

        plan = self.deploy(self.desired())

        self.assertEqual([operation.json_key.key_path for operation in plan.json_key_operations], [("editor.tabSize",)])
        self.assertEqual(plan.json_list_operations, ())
        self.assertEqual(len(plan.warnings), 2)
        self.assertIn("files.exclude", plan.warnings[0])
        self.assertIn("1 item(s)", plan.warnings[1])
        self.assertEqual(self.profile_settings(), {**deployed_settings, "editor.tabSize": 4})
        keybindings = json.loads((self.profile_directory / "keybindings.json").read_text(encoding="utf-8"))
        self.assertEqual(keybindings, deployed_keybindings)
        owned_record = load_record(self.locations.adf_path(RECORD_PATH))
        self.assertEqual([json_key.key_path for json_key in owned_record.json_keys], [("editor.tabSize",)])
        self.assertEqual(len(owned_record.json_list_items), 1)

    def test_released_setting_is_the_users_to_change(self) -> None:
        """A released setting may be changed without a conflict, and naming it again with its value takes it back."""
        self.deploy(self.desired())
        shutil.rmtree(self.user_layers_directory)
        self.deploy(self.desired())
        self.assertEqual(load_record(self.locations.adf_path(RECORD_PATH)).json_keys, ())

        _write_json(self.profile_directory / "settings.json", {**self.profile_settings(), "editor.tabSize": 3})
        self.assertEqual(self.plan(self.desired()).change_count, 0)

        _write_user_layers(self.user_layers_directory)
        _write_json(self.user_layers_directory / "engine" / "settings.json", {"editor.tabSize": 3})
        _write_json(self.user_layers_directory / "common" / "settings.json", {})
        plan = self.deploy(self.desired())
        self.assertEqual(plan.change_count, 0)
        owned_keys = [json_key.key_path for json_key in load_record(self.locations.adf_path(RECORD_PATH)).json_keys]
        self.assertEqual(owned_keys, [("editor.tabSize",)])

    def test_dropping_the_layer_releases_the_settings(self) -> None:
        """Taking VS Code out of the selection leaves the settings and keybindings in the profile."""
        self.deploy(self.desired())
        deployed_settings = self.profile_settings()
        self.selection = Selection((), (), (), dict(_COMMANDS))

        plan = self.deploy(self.desired())

        self.assertEqual(plan.json_key_operations, ())
        self.assertEqual(plan.json_list_operations, ())
        self.assertEqual(self.profile_settings(), deployed_settings)
        self.assertIsNone(self.installed_version())


class RegistrarTests(VscodeTestCase):
    """Packaging, installing and removing extensions."""

    def test_changed_extension_gets_the_next_version(self) -> None:
        """New content is installed one version past what VS Code has, and the sources keep their version."""
        self.deploy(self.desired())
        extension_directory = self.repository.root / VSCODE_EXTENSIONS_SOURCE / _EXTENSION_NAME
        (extension_directory / "extension.js").write_bytes(b"// changed\n")

        plan = self.deploy(self.desired())

        self.assertEqual([operation.registration.name for operation in plan.registration_operations], [
            _EXTENSION_REGISTRATION,
        ])
        self.assertEqual(self.installed_version(), "1.2.1")
        generated_package = self.locations.adf_path(f"{VSCODE_EXTENSIONS_DIRECTORY}/{_EXTENSION_NAME}/package.json")
        self.assertEqual(json.loads(generated_package.read_text(encoding="utf-8"))["version"], _SOURCE_VERSION)
        recorded = json.loads(self.locations.adf_path(VSCODE_INSTALLED_PATH).read_text(encoding="utf-8"))
        self.assertEqual(recorded["extensions"][_EXTENSION_REGISTRATION]["version"], "1.2.1")
        self.assertEqual(self.plan(self.desired()).change_count, 0)

    def test_copy_the_tool_did_not_install_is_replaced_by_a_newer_version(self) -> None:
        """An extension that is already there under the same ID is counted past, whatever it contains."""
        self.tools.installed[_PROFILE_NAME] = {_EXTENSION_ID: "1.4.7"}
        self.deploy(self.desired())
        self.assertEqual(self.installed_version(), "1.4.8")

    def test_extension_removed_in_vscode_is_installed_again(self) -> None:
        """An extension the profile lost is no longer current, even though its content did not change."""
        self.deploy(self.desired())
        del self.tools.installed[_PROFILE_NAME][_EXTENSION_ID]
        registrar = VscodeRegistrar(self.locations, dict(_COMMANDS), self.tools.run)
        owned_record = load_record(self.locations.adf_path(RECORD_PATH))
        plan = build_plan(self.desired(), owned_record, self.locations, registrar)
        self.assertEqual([operation.registration.name for operation in plan.registration_operations], [
            _EXTENSION_REGISTRATION,
        ])

    def test_extension_that_cannot_be_packaged_stops_the_deploy(self) -> None:
        """A packaging failure is found before anything is written, and leaves no scratch folder."""
        self.tools.package_exit_code = 1
        desired_state = self.desired()
        failures = self.registrar.check(self.plan(desired_state), desired_state)
        self.assertEqual(len(failures), 1)
        self.assertIn("the manifest is broken", failures[0])
        self.assertFalse(self.locations.adf_path(f"{VSCODE_CHECK_DIRECTORY}/{_EXTENSION_NAME}").exists())
        self.assertFalse(self.locations.adf_path(VSCODE_EXTENSIONS_DIRECTORY).exists())
        self.assertIsNone(self.installed_version())

    def test_dropped_extension_is_uninstalled_and_marketplace_extensions_stay(self) -> None:
        """A generated extension the layer no longer names is taken out; a marketplace extension never is."""
        self.deploy(self.desired())
        common_directory = self.repository.root / VSCODE_PROFILES_SOURCE / "common"
        _write_json(common_directory / "extensions.json", {})
        engine_directory = self.repository.root / VSCODE_PROFILES_SOURCE / "engine"
        _write_json(engine_directory / "extensions.json", {})

        self.deploy(self.desired())

        self.assertEqual(
            self.tools.installed[_PROFILE_NAME],
            {"Vendor.Tool": "9.9.9", "other.pack": "9.9.9", "user.theme": "9.9.9"},
        )
        self.assertFalse(self.locations.adf_path(f"{VSCODE_EXTENSIONS_DIRECTORY}/{_EXTENSION_NAME}").exists())
        recorded = json.loads(self.locations.adf_path(VSCODE_INSTALLED_PATH).read_text(encoding="utf-8"))
        self.assertEqual(recorded["extensions"], {})

    def test_publisher_spelled_with_other_case_keeps_the_extension(self) -> None:
        """A publisher whose case alone changed reinstalls the extension, and the old spelling does not take it out."""
        self.deploy(self.desired())
        renamed_id = f"{_PUBLISHER.capitalize()}.{_EXTENSION_NAME}"
        extension_directory = self.repository.root / VSCODE_EXTENSIONS_SOURCE / _EXTENSION_NAME
        package = {"name": _EXTENSION_NAME, "publisher": _PUBLISHER.capitalize(), "version": _SOURCE_VERSION}
        _write_json(extension_directory / "package.json", package)
        common_directory = self.repository.root / VSCODE_PROFILES_SOURCE / "common"
        common_extensions = {"marketplace": [{"id": "Vendor.Tool", "why": "needed"}], "local": [{"id": renamed_id}]}
        _write_json(common_directory / "extensions.json", common_extensions)

        self.deploy(self.desired())

        self.assertEqual(self.tools.installed[_PROFILE_NAME].get(renamed_id), "1.2.1")
        self.assertEqual(self.tools.calls.count(f"code-cli --uninstall-extension {_EXTENSION_ID} --profile Work"), 0)
        recorded = json.loads(self.locations.adf_path(VSCODE_INSTALLED_PATH).read_text(encoding="utf-8"))
        self.assertEqual(list(recorded["extensions"]), [f"{renamed_id}@{_PROFILE_NAME}"])
        self.assertEqual(self.plan(self.desired()).change_count, 0)

    def test_redirected_user_directory_is_handed_to_vscode(self) -> None:
        """A VS Code user directory that is not the usual one is named in every VS Code command."""
        data_directory = self.sandbox / "portable"
        environment = {"ADF_VSCODE_USER_DIRECTORY": str(data_directory / "User")}
        locations = resolve_locations(environment, self.sandbox / "home")
        registrar = VscodeRegistrar(locations, dict(_COMMANDS), self.tools.run)
        (registration,) = [
            registration
            for registration in self.desired().registrations
            if registration.kind == REGISTRATION_VSCODE_EXTENSION
        ]
        self.assertFalse(registrar.is_current(registration))
        self.assertTrue(self.tools.calls[-1].endswith(f"--profile {_PROFILE_NAME} --user-data-dir {data_directory}"))


if __name__ == "__main__":
    unittest.main()
