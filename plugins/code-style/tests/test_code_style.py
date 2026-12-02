"""Tests of the code-style scripts. They run without any harness and without the user's own profiles.

Run from the repository root:

    python -m unittest discover -s plugins/code-style/tests
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import check_style  # noqa: E402
import resolve_profiles  # noqa: E402

# A base profile without paths of its own.
_COMMON_PROFILE: Final = (
    "---\n"
    "profile-id: example/common\n"
    "display-name: Example Common\n"
    "version: 1.0.0\n"
    "kind: base\n"
    "extends: []\n"
    "paths: []\n"
    "---\n"
    "\n"
    "- Keep changes small.\n"
)

# A language profile template; the name decides which checks it switches on.
_LANGUAGE_PROFILE: Final = (
    "---\n"
    "profile-id: example/{name}\n"
    "display-name: Example {name}\n"
    "version: 1.0.0\n"
    "kind: language\n"
    "extends:\n"
    "  - example/common\n"
    "paths:\n"
    '  - "**/*.py"\n'
    "---\n"
    "\n"
    "- Do not use one-letter names.\n"
)

# A Python file with one decided violation: a one-letter variable name.
_PYTHON_SOURCE: Final = '"""A module."""\n\nx = 1\n'


def _write_profile(profiles_root: Path, name: str, text: str) -> None:
    """Write one profile of the owner "example"."""
    profile_directory = profiles_root / "example" / name
    profile_directory.mkdir(parents=True)
    (profile_directory / "PROFILE.md").write_text(text, encoding="utf-8")


def _run_script(script_name: str, arguments: list[str], working_directory: Path) -> subprocess.CompletedProcess[str]:
    """Run one of the pack's scripts and capture what it prints."""
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIRECTORY / script_name), *arguments],
        cwd=str(working_directory),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )


class ProfilesRootTests(unittest.TestCase):
    """Where the scripts look for profiles when the command line does not say."""

    def setUp(self) -> None:
        """Create an empty user data area."""
        # Temporary directory that stands in for the user data area.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the user data area.
        self._data_root = Path(self._temporary_directory.name)

    def _default_root(self, environment: dict[str, str]) -> str:
        """Return the default profiles directory under the given environment."""
        with mock.patch.dict(os.environ, {resolve_profiles.USER_DATA_VARIABLE: str(self._data_root)}):
            # The machine running the tests may name its own profiles directory.
            os.environ.pop(resolve_profiles.PROFILES_ROOT_VARIABLE, None)
            os.environ.update(environment)
            return resolve_profiles.default_profiles_root()

    def _write_config(self, content: str) -> None:
        """Write the pack's config file in the user data area."""
        config_path = self._data_root / resolve_profiles.CONFIG_RELATIVE_PATH
        config_path.parent.mkdir(parents=True)
        config_path.write_text(content, encoding="utf-8")

    def test_falls_back_to_the_user_data_area(self) -> None:
        """Without a variable or a config file, the profiles are in the user data area."""
        expected_root = self._data_root / resolve_profiles.DEFAULT_PROFILES_RELATIVE_PATH
        self.assertEqual(Path(self._default_root({})), expected_root)

    def test_config_file_names_the_directory(self) -> None:
        """The config file moves the profiles somewhere else."""
        self._write_config(json.dumps({"profilesRoot": "/somewhere/profiles"}))
        self.assertEqual(self._default_root({}), "/somewhere/profiles")

    def test_variable_wins_over_the_config_file(self) -> None:
        """The environment variable is read before the config file."""
        self._write_config(json.dumps({"profilesRoot": "/somewhere/profiles"}))
        default_root = self._default_root({resolve_profiles.PROFILES_ROOT_VARIABLE: "/other/profiles"})
        self.assertEqual(default_root, "/other/profiles")

    def test_unreadable_config_is_an_error(self) -> None:
        """A config file of the wrong shape is reported, not skipped."""
        self._write_config(json.dumps({"profilesRoot": ["/somewhere/profiles"]}))
        with self.assertRaises(resolve_profiles.ProfileError):
            self._default_root({})

    def test_listing_reports_an_empty_directory(self) -> None:
        """Listing a directory without profiles succeeds and says where it looked."""
        environment = {**os.environ, resolve_profiles.USER_DATA_VARIABLE: str(self._data_root)}
        environment.pop(resolve_profiles.PROFILES_ROOT_VARIABLE, None)
        completed_process = subprocess.run(
            [sys.executable, str(SCRIPTS_DIRECTORY / "resolve_profiles.py"), "list"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=environment,
            check=False,
        )
        listing = json.loads(completed_process.stdout)
        self.assertEqual(listing["profiles"], [])
        expected_root = self._data_root / resolve_profiles.DEFAULT_PROFILES_RELATIVE_PATH
        self.assertEqual(Path(listing["profiles_root"]), expected_root.resolve())


class ActiveProfilesTests(unittest.TestCase):
    """Which checks a project's manifest switches on."""

    def setUp(self) -> None:
        """Create an empty project."""
        # Temporary directory that stands in for a project.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the project.
        self._project_root = Path(self._temporary_directory.name)

    def _write_manifest(self, text: str) -> None:
        """Write the cache manifest of the project."""
        manifest_path = self._project_root / check_style.MANIFEST_RELATIVE_PATH
        manifest_path.parent.mkdir(parents=True)
        manifest_path.write_text(text, encoding="utf-8")

    def test_profile_names_switch_checks_on_whoever_owns_them(self) -> None:
        """A check is keyed to the profile name; the owner part of the id is free."""
        self._write_manifest(
            "---\n"
            "selected-profiles:\n"
            "  - acme/python\n"
            "resolved-profiles:\n"
            "  - id: acme/common\n"
            "    version: 1.0.0\n"
            "  - id: acme/python\n"
            "    version: 1.0.0\n"
            "outputs:\n"
            "  - path: .claude/code-style/rules/10-acme-common.generated.md\n"
            "---\n"
        )
        profile_ids, listed_profiles, source = check_style.active_profiles(self._project_root)
        self.assertEqual(profile_ids, {"common": "acme/common", "python": "acme/python"})
        self.assertEqual(listed_profiles, ["acme/common", "acme/python"])
        self.assertEqual(source, "manifest")

    def test_same_name_from_two_owners_is_listed_twice_and_cited_once(self) -> None:
        """Both profiles are reported; findings cite the first in id order."""
        self._write_manifest("---\nselected-profiles:\n  - zeta/python\n  - acme/python\n---\n")
        profile_ids, listed_profiles, _source = check_style.active_profiles(self._project_root)
        self.assertEqual(profile_ids, {"python": "acme/python"})
        self.assertEqual(listed_profiles, ["acme/python", "zeta/python"])

    def test_missing_manifest_switches_every_check_on(self) -> None:
        """Without a manifest every name the checks know stands for itself."""
        profile_ids, _listed_profiles, source = check_style.active_profiles(self._project_root)
        self.assertEqual(source, "manifest-missing")
        self.assertEqual(profile_ids[check_style.PROFILE_PYTHON], check_style.PROFILE_PYTHON)
        self.assertEqual({profile for profile, _check, _rule_ids in check_style.CHECKS} - set(profile_ids), set())


class RenderAndCheckTests(unittest.TestCase):
    """A profile set of some other owner, rendered into a project and checked."""

    def setUp(self) -> None:
        """Create a profiles directory and a project with one Python file."""
        # Temporary directory that holds the profiles and the project.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Directory that holds the profiles.
        self._profiles_root = Path(self._temporary_directory.name) / "profiles"

        # Root of the project the cache is rendered into.
        self._project_root = Path(self._temporary_directory.name) / "project"

        self._project_root.mkdir()
        (self._project_root / "module.py").write_text(_PYTHON_SOURCE, encoding="utf-8")
        _write_profile(self._profiles_root, "common", _COMMON_PROFILE)

    def _render(self, profile_id: str) -> dict[str, object]:
        """Render one selected profile into the project and return the report."""
        completed_process = _run_script(
            "render_cache.py",
            [
                "--project-root",
                str(self._project_root),
                "--profiles-root",
                str(self._profiles_root),
                "--json",
                profile_id,
            ],
            self._project_root,
        )
        self.assertEqual(completed_process.returncode, 0, completed_process.stdout + completed_process.stderr)
        return json.loads(completed_process.stdout)

    def test_profile_named_after_a_check_set_is_checked(self) -> None:
        """A profile named "python" switches the Python checks on, and findings cite its id."""
        _write_profile(self._profiles_root, "python", _LANGUAGE_PROFILE.format(name="python"))
        report = self._render("example/python")
        self.assertTrue((self._project_root / ".claude" / "code-style" / "cache-manifest.md").is_file())
        self.assertEqual([entry["id"] for entry in report["resolved_profiles"]], ["example/common", "example/python"])

        completed_process = _run_script("check_style.py", ["--all", "--json", "module.py"], self._project_root)
        self.assertEqual(completed_process.returncode, 1, completed_process.stderr)
        check_report = json.loads(completed_process.stdout)
        self.assertEqual(check_report["profiles"], ["example/common", "example/python"])
        one_letter_findings = [
            finding for finding in check_report["findings"] if finding["ruleId"] == "PY-ONE-LETTER-NAME"
        ]
        self.assertEqual(len(one_letter_findings), 1)
        self.assertEqual(one_letter_findings[0]["profile"], "example/python")

    def test_profile_of_another_name_is_not_checked(self) -> None:
        """A profile whose name no check knows leaves the file unmeasured, which is not a clean result."""
        _write_profile(self._profiles_root, "scripting", _LANGUAGE_PROFILE.format(name="scripting"))
        self._render("example/scripting")

        completed_process = _run_script("check_style.py", ["--all", "--json", "module.py"], self._project_root)
        self.assertEqual(completed_process.returncode, 2)
        check_report = json.loads(completed_process.stdout)
        self.assertEqual(check_report["reach"]["filesScoped"], 0)
        self.assertEqual(check_report["reach"]["skipReasons"], {"python-profile-not-selected": 1})

    def test_validation_accepts_the_profile_set(self) -> None:
        """The profile set passes the canon validation."""
        _write_profile(self._profiles_root, "python", _LANGUAGE_PROFILE.format(name="python"))
        completed_process = _run_script(
            "validate_profiles.py",
            ["--profiles-root", str(self._profiles_root), "--json"],
            self._project_root,
        )
        self.assertEqual(completed_process.returncode, 0, completed_process.stdout)
        self.assertEqual(json.loads(completed_process.stdout)["profiles"], ["example/common", "example/python"])


if __name__ == "__main__":
    unittest.main()
