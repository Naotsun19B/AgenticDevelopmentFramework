"""Tests of the unreal-toolbox pack.

The behaviour of the build and test scripts is covered by scenario scripts
(``scenarios/``): each drives the real scripts with only the compiler or the
editor replaced, and exits with 0 only when every check held. This module runs
them in an environment of their own, and adds the checks for what the pack
needs from its surroundings: how it reaches another pack, who it says it is,
and where the settings shared by every project are kept.

Two scenarios play several sessions against the real coordinator of the
session-coordination pack, reached through the real launcher. Both are taken
from the repository this pack lies in; in a copy of the pack alone those two
are skipped.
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

# Name of the coordinator's pack, as the scripts under test address it.
_COORDINATOR_PACK: Final = "session-coordination"

# Variable that names the directory all coordination state lives in.
_STATE_ROOT_VARIABLE: Final = "ADF_SESSION_COORDINATION_STATE"

# Variable that moves the framework's user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Variables in which the launcher lists the environment variables that carry a session's identifier and pid.
_SESSION_ID_VARIABLES_VARIABLE: Final = "ADF_SESSION_ID_VARIABLES"
_SESSION_PID_VARIABLES_VARIABLE: Final = "ADF_SESSION_PID_VARIABLES"

# Variables that stand in for an agent's session identifier and pid in these tests.
_TEST_SESSION_ID_VARIABLE: Final = "TEST_SESSION_ID"
_TEST_SESSION_PID_VARIABLE: Final = "TEST_SESSION_PID"

# Variable that tells a scenario where to import the coordinator from, to look at the state it left.
_COORDINATOR_SCRIPTS_VARIABLE: Final = "UNREAL_TOOLBOX_TEST_COORD_SCRIPTS"

# Seconds one scenario may take. The slowest one runs a dozen simulated builds one after another.
_SCENARIO_TIMEOUT_SECONDS: Final = 900

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import api_since_finder  # noqa: E402
import pack_calls  # noqa: E402
import setup_cache  # noqa: E402


def _bare_environment() -> dict[str, str]:
    """Return an environment in which the scripts see no launcher, no agent and no framework settings."""
    environment = {
        variable_name: value
        for variable_name, value in os.environ.items()
        if not variable_name.startswith("ADF_")
    }
    environment.pop(_TEST_SESSION_ID_VARIABLE, None)
    environment.pop(_TEST_SESSION_PID_VARIABLE, None)
    return environment


class _IsolatedTestCase(unittest.TestCase):
    """A test whose user data area is a throwaway directory."""

    def setUp(self) -> None:
        """Create the throwaway directory and an environment that points at it."""
        # Temporary directory that holds the user data area and the coordination state.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Stand-in for the framework's user data area.
        self.user_data_root = Path(self._temporary_directory.name) / "user-data"

        # Environment for the scripts that are run as separate processes.
        self.environment = _bare_environment()
        self.environment[_USER_DATA_VARIABLE] = str(self.user_data_root)

    def install_launcher(self) -> Path:
        """Put the launcher and the coordinator's pack into the user data area, as an installation would."""
        launcher_path = self.user_data_root / "bin" / _LAUNCHER_SOURCE.name
        launcher_path.parent.mkdir(parents=True)
        shutil.copyfile(_LAUNCHER_SOURCE, launcher_path)
        shutil.copytree(
            _COORDINATOR_SCRIPTS,
            self.user_data_root / "dist" / "packs" / _COORDINATOR_PACK / "scripts",
            ignore=shutil.ignore_patterns("__pycache__"),
        )
        return launcher_path

    def run_scenario(self, scenario_name: str) -> None:
        """Run one scenario and fail with its output when any of its checks failed."""
        completed_process = subprocess.run(
            [sys.executable, str(_SCENARIOS_DIRECTORY / f"{scenario_name}.py")],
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
            f"{scenario_name} failed:\n{completed_process.stdout[-4000:]}\n{completed_process.stderr[-4000:]}",
        )


class ScenarioTests(_IsolatedTestCase):
    """The scenarios that need nothing but this pack."""

    def test_build_selection(self) -> None:
        """Target, configuration and platform reach UBT as asked, and impossible combinations are refused."""
        self.run_scenario("build_selection_scenario")

    def test_editor_gate(self) -> None:
        """A build of a project whose editor is running does not start."""
        self.run_scenario("editor_gate_scenario")

    def test_post_build_hooks(self) -> None:
        """The commands a project lists to run after a build run in order, and their failures are reported."""
        self.run_scenario("post_build_hooks_scenario")

    def test_automation_test_arguments(self) -> None:
        """Extra arguments reach the editor's command line as written."""
        self.run_scenario("automation_test_arguments_scenario")

    def test_lint_range_loop(self) -> None:
        """The lint finds range-based loops that copy their elements."""
        self.run_scenario("lint_range_loop_scenario")

    def test_lint_unreachable_return(self) -> None:
        """The lint finds returns that can never be reached."""
        self.run_scenario("lint_unreachable_return_scenario")


@unittest.skipUnless(
    _LAUNCHER_SOURCE.is_file() and _COORDINATOR_SCRIPTS.is_dir(),
    "needs the launcher and the session-coordination pack of the repository",
)
class CoordinatedScenarioTests(_IsolatedTestCase):
    """The scenarios in which several sessions meet at the coordinator."""

    def setUp(self) -> None:
        """Install the launcher and the coordinator, and keep their state in the throwaway directory."""
        super().setUp()
        self.environment[pack_calls.LAUNCHER_VARIABLE] = str(self.install_launcher())
        self.environment[_STATE_ROOT_VARIABLE] = str(Path(self._temporary_directory.name) / "state")
        self.environment[_SESSION_ID_VARIABLES_VARIABLE] = _TEST_SESSION_ID_VARIABLE
        self.environment[_SESSION_PID_VARIABLES_VARIABLE] = _TEST_SESSION_PID_VARIABLE
        self.environment[_COORDINATOR_SCRIPTS_VARIABLE] = str(_COORDINATOR_SCRIPTS)

    def test_build_train(self) -> None:
        """Sessions that build one tree take turns, and a session whose code is in a running build adopts it."""
        self.run_scenario("build_train_scenario")

    def test_automation_test_lease(self) -> None:
        """A test run and a build do not hold the same binaries at once."""
        self.run_scenario("automation_test_lease_scenario")


class PackCallTests(_IsolatedTestCase):
    """How the scripts reach another pack, and who they say they are."""

    def setUp(self) -> None:
        """Remember the environment of this process, which the functions under test read directly."""
        super().setUp()

        # Variables of this process as they were before the test.
        self._saved_environment = dict(os.environ)
        self.addCleanup(self._restore_environment)
        for variable_name in list(os.environ):
            if variable_name.startswith("ADF_"):
                del os.environ[variable_name]

        os.environ.pop(_TEST_SESSION_ID_VARIABLE, None)
        os.environ.pop(_TEST_SESSION_PID_VARIABLE, None)

    def _restore_environment(self) -> None:
        """Put the environment of this process back."""
        os.environ.clear()
        os.environ.update(self._saved_environment)

    def test_script_started_without_the_launcher_reaches_no_other_pack(self) -> None:
        """Without a launcher there is no other pack, and that is an answer, not an error."""
        self.assertIsNone(pack_calls.launcher_path())
        self.assertFalse(pack_calls.is_script_installed(_COORDINATOR_PACK, "scripts/coord.py"))
        self.assertIsNone(pack_calls.script_command(_COORDINATOR_PACK, "scripts/coord.py"))

        os.environ[pack_calls.LAUNCHER_VARIABLE] = str(self.user_data_root / "bin" / "absent.py")
        self.assertIsNone(pack_calls.launcher_path())

    @unittest.skipUnless(
        _LAUNCHER_SOURCE.is_file() and _COORDINATOR_SCRIPTS.is_dir(),
        "needs the launcher and the session-coordination pack of the repository",
    )
    def test_installed_script_is_run_through_the_launcher(self) -> None:
        """An installed script is found and addressed by pack name; one that is not installed is not found."""
        launcher_path = self.install_launcher()
        os.environ[pack_calls.LAUNCHER_VARIABLE] = str(launcher_path)

        self.assertTrue(pack_calls.is_script_installed(_COORDINATOR_PACK, "scripts/coord.py"))
        self.assertEqual(
            pack_calls.script_command(_COORDINATOR_PACK, "scripts/coord.py"),
            [sys.executable, str(launcher_path), _COORDINATOR_PACK, "scripts/coord.py"],
        )
        self.assertFalse(pack_calls.is_script_installed("vscode-toolbox", "scripts/setup_vscode.py"))
        self.assertIsNone(pack_calls.script_command("vscode-toolbox", "scripts/setup_vscode.py"))

    def test_identity_comes_from_the_variables_the_launcher_names(self) -> None:
        """The session's identifier wins over the agent's pid, and a caller without either is still one caller."""
        self.assertIsNone(pack_calls.named_session_value())
        self.assertTrue(pack_calls.session_identity().startswith(f"pid-{os.getpid()}-"))

        os.environ[_SESSION_ID_VARIABLES_VARIABLE] = f"UNSET_VARIABLE,{_TEST_SESSION_ID_VARIABLE}"
        os.environ[_SESSION_PID_VARIABLES_VARIABLE] = _TEST_SESSION_PID_VARIABLE
        os.environ[_TEST_SESSION_PID_VARIABLE] = "4242"
        self.assertEqual(pack_calls.session_identity(), "4242")

        os.environ[_TEST_SESSION_ID_VARIABLE] = " session-a "
        self.assertEqual(pack_calls.named_session_value(), "session-a")
        self.assertEqual(pack_calls.session_identity(), "session-a")

        # A variable that names a session means nothing unless the launcher listed it.
        del os.environ[_SESSION_ID_VARIABLES_VARIABLE]
        del os.environ[_SESSION_PID_VARIABLES_VARIABLE]
        self.assertIsNone(pack_calls.named_session_value())


class GlobalCacheTests(_IsolatedTestCase):
    """Where the settings shared by every project on the machine are kept."""

    def _run_finder(self, *arguments: str) -> subprocess.CompletedProcess[str]:
        """Run the API history script with the given arguments in the isolated environment."""
        return subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / "api_since_finder.py"), *arguments],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self.environment,
            check=False,
        )

    def test_cache_lies_in_the_user_data_area(self) -> None:
        """A registered repository is written below the user data area and read back from there."""
        cache_path = self.user_data_root / api_since_finder.GLOBAL_CACHE_RELATIVE_PATH
        repository_directory = Path(self._temporary_directory.name) / "engine-repository"
        repository_directory.mkdir()

        registering_process = self._run_finder("--set-git-repo", str(repository_directory))
        self.assertEqual(registering_process.returncode, 0, registering_process.stderr)
        self.assertTrue(cache_path.is_file())

        showing_process = self._run_finder("--show-config")
        self.assertEqual(showing_process.returncode, 0, showing_process.stderr)
        self.assertIn(repository_directory.as_posix(), showing_process.stdout)
        self.assertIn(str(cache_path), showing_process.stdout)


class ProjectCacheLocationTests(unittest.TestCase):
    """Where a project's cache is read from and written to while it moves out of the legacy place."""

    def setUp(self) -> None:
        """Create a project with the two files a valid cache points at."""
        # Temporary directory that stands in for a project.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the project.
        self.project_root = Path(self._temporary_directory.name)

        # Stand-ins for UnrealBuildTool and the .uproject; a cache is valid only when both exist.
        self.ubt_path = (self.project_root / "UnrealBuildTool.exe").as_posix()
        self.uproject_path = (self.project_root / "Game.uproject").as_posix()
        Path(self.ubt_path).write_text("", encoding="utf-8")
        Path(self.uproject_path).write_text("{}", encoding="utf-8")

        # The cache at the new place and at the legacy place.
        self.cache_path = self.project_root / setup_cache.CACHE_FILENAME
        self.legacy_cache_path = self.project_root / setup_cache.LEGACY_CACHE_FILENAME

    def _write(self, cache_path: Path, build_target: str) -> None:
        """Write a valid cache whose build target tells the copies apart."""
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_content = {"ubt_path": self.ubt_path, "uproject_path": self.uproject_path, "build_target": build_target}
        cache_path.write_text(json.dumps(cache_content), encoding="utf-8")

    def _build_target(self) -> str:
        """Return the build target of the cache a reader would read."""
        return json.loads(Path(setup_cache.cache_path_of(str(self.project_root))).read_text(encoding="utf-8"))[
            "build_target"
        ]

    def test_only_the_new_cache(self) -> None:
        """The new cache is read and nothing is moved."""
        self._write(self.cache_path, "New")
        self.assertEqual(setup_cache.ensure_cache(str(self.project_root)), (self.ubt_path, self.uproject_path))
        self.assertEqual(self._build_target(), "New")
        self.assertFalse(self.legacy_cache_path.exists())

    def test_only_the_legacy_cache_is_moved_with_its_fields(self) -> None:
        """A legacy cache is read until ensure_cache moves it; the harness folder that held it stays."""
        self._write(self.legacy_cache_path, "Legacy")
        self.assertEqual(Path(setup_cache.cache_path_of(str(self.project_root))), self.legacy_cache_path)

        self.assertEqual(setup_cache.ensure_cache(str(self.project_root)), (self.ubt_path, self.uproject_path))
        self.assertFalse(self.legacy_cache_path.exists())
        self.assertTrue(self.legacy_cache_path.parent.is_dir())
        self.assertEqual(self._build_target(), "Legacy")

    def test_both_caches_the_new_one_wins_and_the_legacy_one_goes(self) -> None:
        """With both present the new one is read, and the legacy one is removed."""
        self._write(self.cache_path, "New")
        self._write(self.legacy_cache_path, "Legacy")
        self.assertEqual(self._build_target(), "New")

        setup_cache.ensure_cache(str(self.project_root))
        self.assertFalse(self.legacy_cache_path.exists())
        self.assertEqual(self._build_target(), "New")

    def test_neither_cache(self) -> None:
        """Without a cache the new path is reported and nothing loads."""
        self.assertEqual(Path(setup_cache.cache_path_of(str(self.project_root))), self.cache_path)
        self.assertIsNone(setup_cache.load_cache(str(self.project_root)))

    def test_legacy_cache_still_named_by_editor_tasks_is_copied_until_they_change(self) -> None:
        """Tasks written by an earlier setup read the legacy file directly, so it stays until they stop naming it."""
        self._write(self.legacy_cache_path, "Legacy")
        tasks_path = self.project_root / ".vscode" / "tasks.json"
        tasks_path.parent.mkdir()
        tasks_path.write_text(f'{{"command": "Get-Content \'{setup_cache.LEGACY_CACHE_FILENAME}\'"}}', encoding="utf-8")

        setup_cache.ensure_cache(str(self.project_root))
        self.assertTrue(self.legacy_cache_path.is_file())
        self.assertTrue(self.cache_path.is_file())

        # Tasks written now read the new file and fall back to the legacy one, so they name both.
        tasks_path.write_text(
            f'{{"command": "$cachePath = \'{setup_cache.CACHE_FILENAME}\'; '
            f'if (-not (Test-Path $cachePath)) {{ $cachePath = \'{setup_cache.LEGACY_CACHE_FILENAME}\' }}"}}',
            encoding="utf-8",
        )
        setup_cache.ensure_cache(str(self.project_root))
        self.assertFalse(self.legacy_cache_path.exists())
        self.assertEqual(self._build_target(), "Legacy")


if __name__ == "__main__":
    unittest.main()
