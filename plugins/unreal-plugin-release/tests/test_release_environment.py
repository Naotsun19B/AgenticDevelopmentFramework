"""Tests of what the unreal-plugin-release pack needs from its surroundings.

Two things: where the settings shared by every project and the OneDrive
tokens are kept, and how a plugin build reaches the coordinator of the
session-coordination pack. The second is a scenario script that plays several
sessions against the real coordinator, reached through the real launcher. Both
are taken from the repository this pack lies in; in a copy of the pack alone
that scenario is skipped.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# Scripts of the pack under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

# Scenario scripts, each a program of its own.
_SCENARIOS_DIRECTORY: Final = Path(__file__).resolve().parent / "scenarios"

# Root of the repository, when the pack lies in one.
_REPOSITORY_ROOT: Final = Path(__file__).resolve().parents[3]

# The launcher as the repository holds it.
_LAUNCHER_SOURCE: Final = _REPOSITORY_ROOT / "deploy" / "launchers" / "adf_launch.py"

# The scripts of the coordinator's pack as the repository holds them.
_COORDINATOR_SCRIPTS: Final = _REPOSITORY_ROOT / "plugins" / "session-coordination" / "scripts"

# Variable that moves the framework's user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Variable in which the launcher tells a script where the launcher is.
_LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# Variable that names the directory all coordination state lives in.
_STATE_ROOT_VARIABLE: Final = "ADF_SESSION_COORDINATION_STATE"

# Variable in which the launcher lists the environment variables that carry a session's identifier.
_SESSION_ID_VARIABLES_VARIABLE: Final = "ADF_SESSION_ID_VARIABLES"

# Variable that stands in for an agent's session identifier in these tests.
_TEST_SESSION_ID_VARIABLE: Final = "TEST_SESSION_ID"

# Variable that tells the scenario where to import the coordinator from, to look at the state it left.
_COORDINATOR_SCRIPTS_VARIABLE: Final = "UNREAL_PLUGIN_RELEASE_TEST_COORD_SCRIPTS"

# Stand-ins for stored tokens. They must never show up in anything a command prints.
_ACCESS_TOKEN: Final = "access-token-for-the-test"
_REFRESH_TOKEN: Final = "refresh-token-for-the-test"

# Seconds the scenario may take.
_SCENARIO_TIMEOUT_SECONDS: Final = 300

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import engine_discovery  # noqa: E402


def _bare_environment() -> dict[str, str]:
    """Return an environment in which the scripts see no launcher, no agent and no framework settings."""
    environment = {
        variable_name: value
        for variable_name, value in os.environ.items()
        if not variable_name.startswith("ADF_")
    }
    environment.pop(_TEST_SESSION_ID_VARIABLE, None)
    return environment


class _IsolatedTestCase(unittest.TestCase):
    """A test whose user data area is a throwaway directory."""

    def setUp(self) -> None:
        """Create the throwaway directory and point this process and its children at it."""
        # Temporary directory that holds the user data area and the coordination state.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Stand-in for the framework's user data area.
        self.user_data_root = Path(self._temporary_directory.name) / "user-data"

        # Environment for the scripts that are run as separate processes.
        self.environment = _bare_environment()
        self.environment[_USER_DATA_VARIABLE] = str(self.user_data_root)

        # The functions under test read the variable of this process directly.
        self._saved_user_data = os.environ.get(_USER_DATA_VARIABLE)
        self.addCleanup(self._restore_user_data)
        os.environ[_USER_DATA_VARIABLE] = str(self.user_data_root)

    def _restore_user_data(self) -> None:
        """Put the user data variable of this process back."""
        if self._saved_user_data is None:
            os.environ.pop(_USER_DATA_VARIABLE, None)
        else:
            os.environ[_USER_DATA_VARIABLE] = self._saved_user_data

    def run_script(self, script_name: str, *arguments: str) -> subprocess.CompletedProcess[str]:
        """Run a script of the pack in the isolated environment."""
        return subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / script_name), *arguments],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self.environment,
            check=False,
        )


class GlobalSettingsTests(_IsolatedTestCase):
    """The settings and the tokens live in two files, and tokens are never printed."""

    def _authenticated_cache(self) -> dict:
        """Return a cache as it looks in memory after a sign-in."""
        cache = engine_discovery.default_global_cache()
        cache["work_directory"] = "D:/PluginBuilds"
        cache["onedrive"].update(
            {
                "azure_client_id": "client-id",
                "access_token": _ACCESS_TOKEN,
                "refresh_token": _REFRESH_TOKEN,
                "token_expiry": 1234567890,
                "user_display_name": "Someone",
                "base_folder_path": "Plugins",
            }
        )
        return cache

    def test_files_lie_in_the_user_data_area(self) -> None:
        """Both files are below the user data area, in different folders."""
        settings_path = Path(engine_discovery.get_global_cache_path())
        credentials_path = Path(engine_discovery.get_credentials_path())
        self.assertEqual(settings_path, self.user_data_root / "config" / "unreal-plugin-release.json")
        self.assertEqual(credentials_path, self.user_data_root / "secrets" / "unreal-plugin-release.json")

    def test_saving_keeps_tokens_out_of_the_settings_file(self) -> None:
        """What is saved comes back whole, but the settings file alone holds no token."""
        engine_discovery.save_global_cache(self._authenticated_cache())

        settings_text = Path(engine_discovery.get_global_cache_path()).read_text(encoding="utf-8")
        self.assertNotIn(_ACCESS_TOKEN, settings_text)
        self.assertNotIn(_REFRESH_TOKEN, settings_text)
        self.assertEqual(json.loads(settings_text)["onedrive"]["azure_client_id"], "client-id")

        stored_credentials = json.loads(Path(engine_discovery.get_credentials_path()).read_text(encoding="utf-8"))
        self.assertEqual(
            stored_credentials,
            {"onedrive": {"access_token": _ACCESS_TOKEN, "refresh_token": _REFRESH_TOKEN, "token_expiry": 1234567890}},
        )
        self.assertEqual(engine_discovery.load_global_cache(), self._authenticated_cache())
        self.assertTrue(engine_discovery.is_onedrive_authenticated())

    def test_settings_without_tokens_create_no_credentials_file(self) -> None:
        """A machine that never signed in has no file of empty tokens."""
        cache = engine_discovery.default_global_cache()
        cache["work_directory"] = "D:/PluginBuilds"
        engine_discovery.save_global_cache(cache)
        self.assertFalse(Path(engine_discovery.get_credentials_path()).exists())
        self.assertEqual(engine_discovery.load_global_cache()["work_directory"], "D:/PluginBuilds")
        self.assertFalse(engine_discovery.is_onedrive_authenticated())

    def test_signing_out_empties_the_stored_tokens(self) -> None:
        """Clearing the tokens in memory clears them on disk, where a file already exists."""
        cache = self._authenticated_cache()
        engine_discovery.save_global_cache(cache)
        cache["onedrive"].update({"access_token": "", "refresh_token": "", "token_expiry": 0})
        engine_discovery.save_global_cache(cache)

        credentials_text = Path(engine_discovery.get_credentials_path()).read_text(encoding="utf-8")
        self.assertNotIn(_REFRESH_TOKEN, credentials_text)
        self.assertFalse(engine_discovery.is_onedrive_authenticated())

    def test_token_written_into_the_settings_file_is_not_honoured(self) -> None:
        """Tokens are read from the credentials file only."""
        settings_path = Path(engine_discovery.get_global_cache_path())
        settings_path.parent.mkdir(parents=True)
        hand_written_settings = {"onedrive": {"access_token": _ACCESS_TOKEN, "refresh_token": _REFRESH_TOKEN}}
        settings_path.write_text(json.dumps(hand_written_settings), encoding="utf-8")
        loaded_cache = engine_discovery.load_global_cache()
        self.assertEqual(loaded_cache["onedrive"]["access_token"], "")
        self.assertFalse(engine_discovery.is_onedrive_authenticated())

    def test_commands_print_a_placeholder_instead_of_tokens(self) -> None:
        """Whatever a command prints can be read by an agent, so stored tokens are replaced."""
        engine_discovery.save_global_cache(self._authenticated_cache())
        printable = engine_discovery.printable_cache(engine_discovery.load_global_cache())
        self.assertEqual(printable["onedrive"]["access_token"], engine_discovery.SECRET_PLACEHOLDER)
        self.assertEqual(printable["onedrive"]["token_expiry"], 1234567890)

        printing_commands = (
            ("engine_discovery.py", "--print-cache"),
            ("engine_discovery.py", "set-work-directory", str(self.user_data_root / "builds")),
            ("onedrive_auth.py", "set-base-folder", "Releases"),
            ("onedrive_auth.py", "status"),
        )
        for script_name, *arguments in printing_commands:
            with self.subTest(command=(script_name, *arguments)):
                completed_process = self.run_script(script_name, *arguments)
                self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
                printed_text = completed_process.stdout + completed_process.stderr
                self.assertNotIn(_ACCESS_TOKEN, printed_text)
                self.assertNotIn(_REFRESH_TOKEN, printed_text)

        # The commands above rewrote the settings; the tokens are still the stored ones.
        self.assertEqual(engine_discovery.load_global_cache()["onedrive"]["refresh_token"], _REFRESH_TOKEN)
        self.assertEqual(engine_discovery.load_global_cache()["onedrive"]["base_folder_path"], "Releases")


@unittest.skipUnless(
    _LAUNCHER_SOURCE.is_file() and _COORDINATOR_SCRIPTS.is_dir(),
    "needs the launcher and the session-coordination pack of the repository",
)
class CoordinationTests(_IsolatedTestCase):
    """A plugin build and the other builds on the same engine take turns."""

    def test_engine_lease(self) -> None:
        """The lease on the engine is taken for the build, released on every way out, and optional."""
        launcher_path = self.user_data_root / "bin" / _LAUNCHER_SOURCE.name
        launcher_path.parent.mkdir(parents=True)
        shutil.copyfile(_LAUNCHER_SOURCE, launcher_path)
        shutil.copytree(
            _COORDINATOR_SCRIPTS,
            self.user_data_root / "dist" / "packs" / "session-coordination" / "scripts",
            ignore=shutil.ignore_patterns("__pycache__"),
        )
        self.environment[_LAUNCHER_VARIABLE] = str(launcher_path)
        self.environment[_STATE_ROOT_VARIABLE] = str(Path(self._temporary_directory.name) / "state")
        self.environment[_SESSION_ID_VARIABLES_VARIABLE] = _TEST_SESSION_ID_VARIABLE
        self.environment[_TEST_SESSION_ID_VARIABLE] = "release-session"
        self.environment[_COORDINATOR_SCRIPTS_VARIABLE] = str(_COORDINATOR_SCRIPTS)

        completed_process = subprocess.run(
            [sys.executable, str(_SCENARIOS_DIRECTORY / "engine_lease_scenario.py")],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self.environment,
            timeout=_SCENARIO_TIMEOUT_SECONDS,
            check=False,
        )
        self.assertEqual(
            completed_process.returncode,
            0,
            f"engine_lease_scenario failed:\n{completed_process.stdout[-4000:]}\n{completed_process.stderr[-4000:]}",
        )


if __name__ == "__main__":
    unittest.main()
