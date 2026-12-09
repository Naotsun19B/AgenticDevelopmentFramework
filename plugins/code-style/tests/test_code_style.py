"""Tests of the code-style scripts. They run without any harness and without the user's own profiles.

Run from the repository root:

    python -m unittest discover -s plugins/code-style/tests
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final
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

# Profiles the pack ships. Verse is left out: its rules restate a style guide of which the license is unknown.
_BUNDLED_PROFILE_IDS: Final = frozenset({
    "adf/common",
    "adf/cpp",
    "adf/python",
    "adf/unreal-build-rules",
    "adf/unreal-cpp",
})

# A finding's profile constant followed by the numbered section it cites, as the checker passes them.
_CITATION_PATTERN: Final = re.compile(r'\b(PROFILE_[A-Z_]+),\s*"(\d+(?:\.\d+)*\.? [^"]*)"')

# A section heading of a profile body.
_HEADING_PATTERN: Final = re.compile(r"^#{2,4} (.+)$", flags=re.MULTILINE)


def _write_profile(profiles_root: Path, name: str, text: str) -> None:
    """Write one profile of the owner "example"."""
    profile_directory = profiles_root / "example" / name
    profile_directory.mkdir(parents=True)
    (profile_directory / "PROFILE.md").write_text(text, encoding="utf-8")


def _hashes_below(directory: Path) -> dict[str, str]:
    """Return the SHA-256 of every file below a directory, keyed by its relative path."""
    return {
        file_path.relative_to(directory).as_posix(): hashlib.sha256(file_path.read_bytes()).hexdigest()
        for file_path in sorted(directory.rglob("*"))
        if file_path.is_file()
    }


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

    def test_listing_without_a_profiles_directory_offers_the_bundled_profiles(self) -> None:
        """A user without profiles of their own still gets a choice, and is told where the listing looked."""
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
        self.assertEqual(completed_process.returncode, 0, completed_process.stdout + completed_process.stderr)
        listing = json.loads(completed_process.stdout)
        self.assertTrue(listing["ok"])
        self.assertEqual({profile["id"] for profile in listing["profiles"]}, _BUNDLED_PROFILE_IDS)
        self.assertEqual({profile["source"] for profile in listing["profiles"]}, {resolve_profiles.SOURCE_BUNDLED})
        self.assertEqual(len(listing["warnings"]), 1)
        # Both sides are resolved: the script reports the path as it was given, and a temporary directory
        # given in its short (8.3) form on Windows resolves to the long form.
        expected_root = self._data_root / resolve_profiles.DEFAULT_PROFILES_RELATIVE_PATH
        self.assertEqual(Path(listing["profiles_root"]).resolve(), expected_root.resolve())


class ActiveProfilesTests(unittest.TestCase):
    """Which checks a project's manifest switches on."""

    def setUp(self) -> None:
        """Create an empty project."""
        # Temporary directory that stands in for a project.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Root of the project.
        self._project_root = Path(self._temporary_directory.name)

    def _write_manifest(self, text: str, relative_path: Path = check_style.MANIFEST_RELATIVE_PATH) -> None:
        """Write the cache manifest of the project, at the new place unless told otherwise."""
        manifest_path = self._project_root / relative_path
        manifest_path.parent.mkdir(parents=True)
        manifest_path.write_text(text, encoding="utf-8")

    def test_legacy_manifest_is_read_when_the_new_one_is_missing(self) -> None:
        """A project not rendered since the move keeps its selection, and is found as the style root."""
        self._write_manifest(
            "---\nselected-profiles:\n  - acme/python\n---\n",
            check_style.LEGACY_MANIFEST_RELATIVE_PATH,
        )
        profile_ids, _listed_profiles, source = check_style.active_profiles(self._project_root)
        self.assertEqual((profile_ids, source), ({"python": "acme/python"}, "manifest"))

        nested_directory = self._project_root / "Source" / "Module"
        nested_directory.mkdir(parents=True)
        self.assertEqual(check_style.find_style_root(nested_directory, self._project_root.parent), self._project_root)

    def test_new_manifest_wins_over_the_legacy_one(self) -> None:
        """With both manifests present, the one at the new place is read."""
        self._write_manifest("---\nselected-profiles:\n  - acme/python\n---\n")
        self._write_manifest("---\nselected-profiles:\n  - zeta/cpp\n---\n", check_style.LEGACY_MANIFEST_RELATIVE_PATH)
        profile_ids, _listed_profiles, _source = check_style.active_profiles(self._project_root)
        self.assertEqual(profile_ids, {"python": "acme/python"})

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
            "  - path: .agents/code-style/rules/10-acme-common.generated.md\n"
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

    def test_missing_manifest_switches_no_check_on(self) -> None:
        """Without a manifest the project has chosen no style, so no check applies one."""
        profile_ids, listed_profiles, source = check_style.active_profiles(self._project_root)
        self.assertEqual(source, "manifest-missing")
        self.assertEqual(profile_ids, {})
        self.assertEqual(listed_profiles, [])

    def test_manifest_without_profile_ids_switches_no_check_on(self) -> None:
        """A manifest that names no profile is read as no selection, not as every selection."""
        self._write_manifest("---\ngenerated-by: code-style:init\n---\n")
        profile_ids, _listed_profiles, source = check_style.active_profiles(self._project_root)
        self.assertEqual(source, "manifest-unparsed")
        self.assertEqual(profile_ids, {})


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

    def _render(self, profile_id: str) -> dict[str, Any]:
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
        self.assertTrue((self._project_root / ".agents" / "code-style" / "cache-manifest.md").is_file())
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

    def test_project_without_manifest_is_not_measured(self) -> None:
        """Without a manifest the file is reported as unmeasured, which is not a clean result."""
        completed_process = _run_script("check_style.py", ["--all", "--json", "module.py"], self._project_root)
        self.assertEqual(completed_process.returncode, 2, completed_process.stderr)
        check_report = json.loads(completed_process.stdout)
        self.assertEqual(check_report["profileSource"], "manifest-missing")
        self.assertEqual(check_report["reach"]["ruleIds"], [])
        self.assertEqual(check_report["reach"]["skipReasons"], {"no-profile-selected": 1})

    def _write_legacy_cache(self) -> None:
        """Lay out the cache as earlier versions left it: a manifest, one rule file it records and one override."""
        legacy_directory = self._project_root / ".claude" / "code-style"
        (legacy_directory / "rules").mkdir(parents=True)
        (legacy_directory / "overrides").mkdir()
        (legacy_directory / "rules" / "10-example-common.generated.md").write_text("old rules\n", encoding="utf-8")
        (legacy_directory / "overrides" / "naming.md").write_text("- Prefix tools with Tool.\n", encoding="utf-8")
        (legacy_directory / "cache-manifest.md").write_text(
            "---\noutputs:\n  - path: .claude/code-style/rules/10-example-common.generated.md\n---\n",
            encoding="utf-8",
        )
        (self._project_root / ".claude" / "settings.json").write_text("{}\n", encoding="utf-8")

    def test_render_moves_a_legacy_cache_to_the_new_folder(self) -> None:
        """The override moves, the legacy generated files go, and the harness's own folder and files stay."""
        self._write_legacy_cache()
        report = self._render("example/common")

        new_directory = self._project_root / ".agents" / "code-style"
        self.assertEqual(
            report["moved"],
            [{"from": ".claude/code-style/overrides/naming.md", "to": ".agents/code-style/overrides/naming.md"}],
        )
        self.assertEqual(
            sorted(report["stale"]),
            [".claude/code-style/cache-manifest.md", ".claude/code-style/rules/10-example-common.generated.md"],
        )
        self.assertTrue((new_directory / "overrides" / "naming.md").is_file())
        self.assertIn(
            "Prefix tools with Tool.",
            (new_directory / "rules" / "90-project-overrides.generated.md").read_text(encoding="utf-8"),
        )
        self.assertFalse((self._project_root / ".claude" / "code-style").exists())
        self.assertTrue((self._project_root / ".claude" / "settings.json").is_file())

    def test_preview_of_a_legacy_cache_moves_nothing(self) -> None:
        """--check reports the move and the removals but leaves every file where it is."""
        self._write_legacy_cache()
        completed_process = _run_script(
            "render_cache.py",
            [
                "--project-root",
                str(self._project_root),
                "--profiles-root",
                str(self._profiles_root),
                "--json",
                "--check",
                "example/common",
            ],
            self._project_root,
        )
        report = json.loads(completed_process.stdout)
        self.assertEqual(len(report["moved"]), 1)
        self.assertTrue((self._project_root / ".claude" / "code-style" / "overrides" / "naming.md").is_file())
        self.assertFalse((self._project_root / ".agents").exists())

    def test_legacy_override_of_a_name_already_moved_stays_with_a_warning(self) -> None:
        """An override present in both folders is read from the new one; the legacy copy is kept and reported."""
        self._write_legacy_cache()
        new_overrides = self._project_root / ".agents" / "code-style" / "overrides"
        new_overrides.mkdir(parents=True)
        (new_overrides / "naming.md").write_text("- Prefix tools with Helper.\n", encoding="utf-8")
        report = self._render("example/common")

        self.assertEqual(report["moved"], [])
        self.assertTrue(any("naming.md: not moved" in warning for warning in report["warnings"]))
        self.assertTrue((self._project_root / ".claude" / "code-style" / "overrides" / "naming.md").is_file())
        rendered_overrides = (
            self._project_root / ".agents" / "code-style" / "rules" / "90-project-overrides.generated.md"
        ).read_text(encoding="utf-8")
        self.assertIn("Helper", rendered_overrides)
        self.assertNotIn("Prefix tools with Tool.", rendered_overrides)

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


class BundledProfilesTests(unittest.TestCase):
    """The profiles the pack ships beside its checker."""

    def setUp(self) -> None:
        """Create an empty profiles directory of the user and a project with one Python file."""
        # Temporary directory that holds the user's profiles and the project.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Directory that holds the user's own profiles; empty unless a test writes one.
        self._profiles_root = Path(self._temporary_directory.name) / "profiles"

        # Root of the project the cache is rendered into.
        self._project_root = Path(self._temporary_directory.name) / "project"

        self._profiles_root.mkdir()
        self._project_root.mkdir()
        (self._project_root / "module.py").write_text(_PYTHON_SOURCE, encoding="utf-8")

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

    def test_bundled_profiles_are_the_check_sets_without_verse(self) -> None:
        """Every check set but Verse has its profile in the pack, and nothing else is shipped."""
        catalog, errors, _warnings = resolve_profiles.discover_catalog(str(self._profiles_root))
        self.assertEqual(errors, [])
        self.assertEqual(set(catalog), _BUNDLED_PROFILE_IDS)

        bundled_names = {profile_id.split("/", 1)[1] for profile_id in catalog}
        checked_names = {profile for profile, _check, _rule_ids in check_style.CHECKS}
        self.assertEqual(checked_names - bundled_names, {check_style.PROFILE_VERSE})
        self.assertEqual(bundled_names - checked_names, set())

    def test_bundled_profiles_validate(self) -> None:
        """The bundled profiles pass the canon validation, listed apart from the user's own."""
        completed_process = _run_script(
            "validate_profiles.py",
            ["--profiles-root", str(self._profiles_root), "--json"],
            self._project_root,
        )
        self.assertEqual(completed_process.returncode, 0, completed_process.stdout)
        report = json.loads(completed_process.stdout)
        self.assertEqual(report["profiles"], [])
        self.assertEqual(set(report["bundled_profiles"]), _BUNDLED_PROFILE_IDS)

    def test_sections_the_checks_cite_are_headings_of_the_bundled_profiles(self) -> None:
        """A section a finding cites can be looked up in the profile the pack ships."""
        checker_source = (SCRIPTS_DIRECTORY / "check_style.py").read_text(encoding="utf-8")
        citations = {
            (getattr(check_style, constant_name), section)
            for constant_name, section in _CITATION_PATTERN.findall(checker_source)
        }
        citations.update(
            (check_style.PROFILE_UNREAL_BUILD, section)
            for section in (
                check_style._SECTION_COPYRIGHT,
                check_style._SECTION_TEMPLATE,
                check_style._SECTION_GROUPS,
            )
        )
        citations.add((check_style.PROFILE_PYTHON, check_style._SECTION_NAMING))
        bundled_citations = {
            (profile_name, section)
            for profile_name, section in citations
            if profile_name != check_style.PROFILE_VERSE
        }

        # A pattern that stopped matching would pass the loop below without looking at anything.
        self.assertGreaterEqual(len(bundled_citations), 25)

        bundled_root = Path(resolve_profiles.BUNDLED_PROFILES_ROOT)
        for profile_name, section in sorted(bundled_citations):
            profile_text = (bundled_root / "adf" / profile_name / "PROFILE.md").read_text(encoding="utf-8")
            headings = _HEADING_PATTERN.findall(profile_text)
            with self.subTest(profile=profile_name, section=section):
                self.assertTrue(any(heading.startswith(section) for heading in headings))

    def test_user_profile_takes_the_place_of_a_bundled_one(self) -> None:
        """A profile of the same id in the user's directory wins; the others stay bundled."""
        user_profile_directory = self._profiles_root / "adf" / "python"
        user_profile_directory.mkdir(parents=True)
        user_profile_text = _LANGUAGE_PROFILE.format(name="python").replace("example/", "adf/")
        (user_profile_directory / "PROFILE.md").write_text(user_profile_text, encoding="utf-8")

        catalog, errors, _warnings = resolve_profiles.discover_catalog(str(self._profiles_root))
        self.assertEqual(errors, [])
        self.assertEqual(catalog["adf/python"].source, resolve_profiles.SOURCE_USER)
        self.assertEqual(catalog["adf/common"].source, resolve_profiles.SOURCE_BUNDLED)

    def test_user_profile_extends_a_bundled_one(self) -> None:
        """A user's profile built on a bundled one resolves through it and keeps its checks on."""
        user_profile_text = (
            "---\n"
            "profile-id: example/tooling\n"
            "display-name: Example Tooling\n"
            "version: 1.0.0\n"
            "kind: project\n"
            "extends:\n"
            "  - adf/python\n"
            "paths:\n"
            '  - "**/*.py"\n'
            "---\n"
            "\n"
            "- Keep every tool in one module.\n"
        )
        _write_profile(self._profiles_root, "tooling", user_profile_text)
        bundled_hashes_before = _hashes_below(Path(resolve_profiles.BUNDLED_PROFILES_ROOT))

        report = self._render("example/tooling")
        resolved_profiles = report["resolved_profiles"]
        self.assertEqual(
            [entry["id"] for entry in resolved_profiles],
            ["adf/common", "adf/python", "example/tooling"],
        )
        self.assertEqual(
            [entry["source"] for entry in resolved_profiles],
            [resolve_profiles.SOURCE_BUNDLED, resolve_profiles.SOURCE_BUNDLED, resolve_profiles.SOURCE_USER],
        )
        self.assertEqual(_hashes_below(Path(resolve_profiles.BUNDLED_PROFILES_ROOT)), bundled_hashes_before)

        completed_process = _run_script("check_style.py", ["--all", "--json", "module.py"], self._project_root)
        self.assertEqual(completed_process.returncode, 1, completed_process.stderr)
        one_letter_findings = [
            finding
            for finding in json.loads(completed_process.stdout)["findings"]
            if finding["ruleId"] == "PY-ONE-LETTER-NAME"
        ]
        self.assertEqual([finding["profile"] for finding in one_letter_findings], ["adf/python"])


def _cpp_findings(check: Any, source: str) -> list[tuple[int, str]]:
    """(line, rule id) of every finding one C++ check reports on a source text."""
    lines = source.splitlines(keepends=True)
    context = check_style.FileContext(
        path=Path("Sample.cpp"),
        display="Sample.cpp",
        lines=lines,
        masks=check_style.build_masks(lines),
        target_lines=None,
    )
    check(context)
    return [(finding.line, finding.rule_id) for finding in context.findings]


class ConsecutiveIfBlocksTests(unittest.TestCase):
    """cpp 19: a blank line between consecutive independent `if` blocks."""

    def test_if_right_after_an_if_block_is_reported(self) -> None:
        """Consecutive `if` blocks with nothing between them are reported on the second `if`."""
        source = (
            "FText Describe(const EFlags Flags)\n"
            "{\n"
            "\tif (EnumHasAnyFlags(Flags, EFlags::Move))\n"
            "\t{\n"
            "\t\tNames.Add(TEXT(\"Move\"));\n"
            "\t}\n"
            "\tif (EnumHasAnyFlags(Flags, EFlags::Look))\n"
            "\t{\n"
            "\t\tNames.Add(TEXT(\"Look\"));\n"
            "\t}\n"
            "\t// The last flag.\n"
            "\tif (EnumHasAnyFlags(Flags, EFlags::Use))\n"
            "\t{\n"
            "\t}\n"
            "}\n"
        )
        self.assertEqual(
            _cpp_findings(check_style.check_consecutive_if_blocks, source),
            [(7, "CPP-IF-BLANK-LINE"), (12, "CPP-IF-BLANK-LINE")],
        )

    def test_separated_blocks_and_other_blocks_are_not_reported(self) -> None:
        """A blank line, an `else`, a non-`if` block before the `if`, and `#if` are all accepted."""
        source = (
            "void Run()\n"
            "{\n"
            "\tif (bFirst)\n"
            "\t{\n"
            "\t}\n"
            "\n"
            "\tif (bSecond)\n"
            "\t{\n"
            "\t}\n"
            "\telse\n"
            "\t{\n"
            "\t}\n"
            "\n"
            "\tfor (int32 Index = 0; Index < Count; Index++)\n"
            "\t{\n"
            "\t}\n"
            "\tif (bThird)\n"
            "\t{\n"
            "\t}\n"
            "#if WITH_EDITOR\n"
            "\tRunEditor();\n"
            "#endif\n"
            "}\n"
        )
        self.assertEqual(_cpp_findings(check_style.check_consecutive_if_blocks, source), [])


class PrefixIncrementTests(unittest.TestCase):
    """unreal-cpp 15: a step whose value is not used is written postfix."""

    def test_prefix_step_statements_are_reported(self) -> None:
        """A prefix step as a statement or as the step of a `for` header is reported."""
        source = (
            "void Run()\n"
            "{\n"
            "\tfor (int32 RecordIndex = Records.Num() - 1; RecordIndex >= 0; --RecordIndex)\n"
            "\t{\n"
            "\t}\n"
            "\t++CandidateClearedCount;\n"
            "}\n"
        )
        self.assertEqual(
            _cpp_findings(check_style.check_prefix_increment, source),
            [(3, "UE-PREFIX-INCREMENT"), (6, "UE-PREFIX-INCREMENT")],
        )

    def test_used_values_and_iterators_are_not_reported(self) -> None:
        """A prefix step whose value is used, a postfix step, and iterator steps are accepted."""
        source = (
            "void Run()\n"
            "{\n"
            "\tconst int32 NextId = ++LastId;\n"
            "\tCount++;\n"
            "\tfor (TActorIterator<AActor> Actors(World); Actors; ++Actors)\n"
            "\t{\n"
            "\t}\n"
            "\tfor (auto Entries = Map.CreateIterator(); Entries; ++Entries)\n"
            "\t{\n"
            "\t}\n"
            "\t++WindowIterator;\n"
            "}\n"
        )
        self.assertEqual(_cpp_findings(check_style.check_prefix_increment, source), [])


class ComparisonParenthesesTests(unittest.TestCase):
    """unreal-cpp 16: a comparison that is an operand of `&&` / `||` sits in its own parentheses."""

    def test_bare_comparisons_in_compound_conditions_are_reported(self) -> None:
        """One-line, expanded and returned compound conditions each report their bare comparisons."""
        source = (
            "bool Run()\n"
            "{\n"
            "\tif (InReach >= MinimumReach && InReach <= MaximumReach)\n"
            "\t{\n"
            "\t}\n"
            "\n"
            "\tif (\n"
            "\t\t!CanUseTarget(TargetActor) ||\n"
            "\t\tNextRecordId > TNumericLimits<int32>::Max()\n"
            "\t)\n"
            "\t{\n"
            "\t}\n"
            "\n"
            "\tconst float Alpha = (\n"
            "\t\t(bReachesEnd && StepIndex == StepCount) ?\n"
            "\t\t1.0f :\n"
            "\t\t0.0f\n"
            "\t);\n"
            "\treturn Id == Other.Id && Interactor.HasSameIndexAndSerialNumber(Other.Interactor);\n"
            "\treturn (bReady && Items.Num() > 0 ? First : Second);\n"
            "}\n"
        )
        self.assertEqual(
            _cpp_findings(check_style.check_comparison_parentheses, source),
            [
                (3, "UE-COMPARE-PARENS"),
                (3, "UE-COMPARE-PARENS"),
                (9, "UE-COMPARE-PARENS"),
                (15, "UE-COMPARE-PARENS"),
                (19, "UE-COMPARE-PARENS"),
                (20, "UE-COMPARE-PARENS"),
            ],
        )

    def test_parenthesized_and_lone_comparisons_are_not_reported(self) -> None:
        """Wrapped comparisons, lone comparisons, arguments, templates and shifts are accepted."""
        source = (
            "bool Run()\n"
            "{\n"
            "\tif ((PieceRigidParticle == nullptr) || !PieceRigidParticle->IsDynamic())\n"
            "\t{\n"
            "\t}\n"
            "\n"
            "\tif (Count > 0)\n"
            "\t{\n"
            "\t}\n"
            "\n"
            "\tTestTrue(TEXT(\"a && b\"), Count == 2, bReady && bValid);\n"
            "\tconst TArray<TPair<int32, int32>> Pairs = MakePairs(bFirst && bSecond);\n"
            "\tStream << Value && bFlush;\n"
            "\tconst bool bInside = (Value >= Minimum);\n"
            "}\n"
        )
        self.assertEqual(_cpp_findings(check_style.check_comparison_parentheses, source), [])


if __name__ == "__main__":
    unittest.main()
