"""Package the generated VS Code extensions and install them into a profile.

VS Code takes an extension as a package file, so a generated extension is
packaged with the packager VS Code documents and then installed through the
VS Code command line. Three things follow.

- An extension is packaged before its files are written: its sources are laid
  out in a scratch folder and packaged there. A failure leaves the installed
  extensions untouched.
- VS Code keeps running the copy it has when the version does not move, so the
  version of a package is counted up from what is installed. The version in
  the sources stays as it is.
- Which content an installed version carries cannot be read from VS Code, so
  the tool remembers the content hash and the version it last installed.

An extension from the marketplace is installed when the profile does not have
it and is never removed.
"""

from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Any, Final

from desired_states import (
    REGISTRATION_VSCODE_EXTENSION,
    REGISTRATION_VSCODE_MARKETPLACE_EXTENSION,
    DesiredState,
    Registration,
    split_vscode_registration_name,
)
from environments import PACKAGE_FILE
from locations import (
    ROOT_ADF,
    ROOT_VSCODE,
    VSCODE_CHECK_DIRECTORY,
    VSCODE_EXTENSIONS_DIRECTORY,
    VSCODE_INSTALLED_PATH,
    Locations,
)
from planners import ACTION_ADD, Plan
from registrars import CommandRunner, RegistrationError, read_json_object, run_command

# Name under which the selection file gives the command line of the VS Code CLI.
VSCODE_COMMAND: Final = "code"

# Name under which the selection file gives the command line of the extension packager.
PACKAGER_COMMAND: Final = "vsce"

# Program that runs the packager when the selection file names none.
_PACKAGE_RUNNER: Final = "npx"

# Arguments with which that program runs the packager without asking whether to fetch it.
_PACKAGER_ARGUMENTS: Final = ("--yes", "@vscode/vsce")

# Packager arguments that build a package from the current folder. The generated extensions
# carry no dependencies, no repository address and no license file of their own. Without that
# address the packager cannot rewrite the relative links of a README and would stop at the first.
_PACKAGE_ARGUMENTS: Final = (
    "package",
    "--no-dependencies",
    "--allow-missing-repository",
    "--skip-license",
    "--no-rewrite-relative-links",
)

# Folder of a scratch folder that holds the laid-out sources of an extension.
_STAGED_SOURCES_DIRECTORY: Final = "source"

# File of a scratch folder that says which content the package next to it was built from.
_PACKAGED_FILE: Final = "packaged.json"

# Ending of a VS Code extension package.
_PACKAGE_SUFFIX: Final = ".vsix"

# A line with which VS Code lists an installed extension: its ID and its version.
_LISTED_EXTENSION_PATTERN: Final = re.compile(r"([A-Za-z0-9][A-Za-z0-9._-]*)@(\S+)")

# Form of an extension version the tool can count up: three numbers.
_VERSION_PATTERN: Final = re.compile(r"(\d+)\.(\d+)\.(\d+)")

# Longest excerpt of a failed command's output shown to the user, in characters.
_OUTPUT_EXCERPT_LENGTH: Final = 4000

# Indentation of the package file the tool rewrites in a scratch folder.
_PACKAGE_FILE_INDENT: Final = "\t"


class VscodeRegistrar:
    """Inspects and changes which extensions a VS Code profile has."""

    def __init__(
        self,
        locations: Locations,
        commands: dict[str, tuple[str, ...]],
        command_runner: CommandRunner = run_command,
    ) -> None:
        # Where the generated extensions and the VS Code user directory are.
        self._locations = locations

        # Command lines of the VS Code CLI and the packager, for those the user configured.
        self._commands = commands

        # Runs a command line. Replaced in tests.
        self._command_runner = command_runner

        # Version of every extension VS Code listed for a profile, keyed by profile name and lower-case ID.
        # A profile is asked once and again after the tool changed it.
        self._installed_versions: dict[str, dict[str, str]] = {}

    def is_current(self, registration: Registration) -> bool:
        """Return whether the profile has the extension, for a generated one with the described content."""
        extension_id, profile_name = split_vscode_registration_name(registration.name)
        installed_version = self._installed(profile_name).get(extension_id.lower())
        if registration.kind == REGISTRATION_VSCODE_MARKETPLACE_EXTENSION:
            return installed_version is not None

        recorded_extension = self._recorded_extensions().get(registration.name, {})
        return (
            installed_version is not None and
            recorded_extension.get("content") == registration.detail and
            recorded_extension.get("version") == installed_version
        )

    def is_present(self, registration: Registration) -> bool:
        """Return whether there is something of the registration that the tool may remove.

        A marketplace extension is never the tool's to remove.
        """
        if registration.kind == REGISTRATION_VSCODE_MARKETPLACE_EXTENSION:
            return False

        extension_id, profile_name = split_vscode_registration_name(registration.name)
        return extension_id.lower() in self._installed(profile_name)

    def check(self, plan: Plan, desired_state: DesiredState) -> list[str]:
        """Return why the extensions the plan is about to install cannot be installed, one sentence each.

        Nothing VS Code runs is touched: each generated extension is laid out
        and packaged in a scratch folder of its own, and the package is kept
        there for the installation.
        """
        vscode_kinds = (REGISTRATION_VSCODE_EXTENSION, REGISTRATION_VSCODE_MARKETPLACE_EXTENSION)
        added_registrations = [
            operation.registration
            for operation in plan.registration_operations
            if operation.action == ACTION_ADD and operation.registration.kind in vscode_kinds
        ]
        if not added_registrations:
            return []

        try:
            self._vscode_command()
        except RegistrationError as error:
            return [str(error)]

        failures: list[str] = []
        for registration in added_registrations:
            if registration.kind != REGISTRATION_VSCODE_EXTENSION:
                continue

            extension_name = _extension_name(registration)
            extension_prefix = f"{VSCODE_EXTENSIONS_DIRECTORY}/{extension_name}/"
            extension_files = {
                relative_path.removeprefix(extension_prefix): content
                for (root_key, relative_path), content in desired_state.files.items()
                if root_key == ROOT_ADF and relative_path.startswith(extension_prefix)
            }
            try:
                self._package(registration, extension_files)
            except RegistrationError as error:
                _discard(_check_directory(self._locations, extension_name))
                failures.append(f"VS Code extension '{extension_name}': {error}")

        return failures

    def add(self, registration: Registration) -> None:
        """Install the extension into the profile, and check that the profile has it."""
        extension_id, profile_name = split_vscode_registration_name(registration.name)
        if registration.kind == REGISTRATION_VSCODE_MARKETPLACE_EXTENSION:
            self._run_vscode(["--install-extension", extension_id], profile_name)
            if extension_id.lower() not in self._installed(profile_name):
                raise RegistrationError(f"VS Code extension '{extension_id}' is not listed after its installation")

            return

        extension_name = _extension_name(registration)
        check_directory = _check_directory(self._locations, extension_name)
        packaged_extension = read_json_object(check_directory / _PACKAGED_FILE)
        is_package_usable = (
            packaged_extension.get("registration") == registration.name and
            packaged_extension.get("content") == registration.detail and
            (check_directory / str(packaged_extension.get("package", ""))).is_file()
        )
        if not is_package_usable:
            generated_directory = self._locations.adf_path(f"{VSCODE_EXTENSIONS_DIRECTORY}/{extension_name}")
            packaged_extension = self._package(registration, _files_of(generated_directory))

        package_version = str(packaged_extension["version"])
        package_path = check_directory / str(packaged_extension["package"])
        self._run_vscode(["--install-extension", str(package_path), "--force"], profile_name)
        installed_version = self._installed(profile_name).get(extension_id.lower())
        if installed_version != package_version:
            raise RegistrationError(
                f"VS Code extension '{extension_id}' is listed as {installed_version or 'missing'} "
                f"after the installation of {package_version}"
            )

        recorded_extensions = self._recorded_extensions()
        recorded_extensions[registration.name] = {"content": registration.detail, "version": package_version}
        self._save_recorded_extensions(recorded_extensions)
        _discard(check_directory)

    def remove(self, registration: Registration) -> None:
        """Take a generated extension out of the profile. A marketplace extension stays."""
        if registration.kind == REGISTRATION_VSCODE_MARKETPLACE_EXTENSION:
            return

        extension_id, profile_name = split_vscode_registration_name(registration.name)
        recorded_extensions = self._recorded_extensions()
        # VS Code compares extension IDs without regard to case. When only the case of the ID changed,
        # the same extension was installed again under the new spelling, and uninstalling the old one
        # would take that out.
        is_installed_again = any(
            recorded_name != registration.name and
            _is_same_extension(recorded_name, registration.name)
            for recorded_name in recorded_extensions
        )
        if not is_installed_again and extension_id.lower() in self._installed(profile_name):
            self._run_vscode(["--uninstall-extension", extension_id], profile_name)

        if recorded_extensions.pop(registration.name, None) is not None:
            self._save_recorded_extensions(recorded_extensions)

    def _package(self, registration: Registration, extension_files: dict[str, bytes]) -> dict[str, Any]:
        """Lay an extension out in its scratch folder, package it there and return what was packaged."""
        extension_id, profile_name = split_vscode_registration_name(registration.name)
        extension_name = _extension_name(registration)
        check_directory = _check_directory(self._locations, extension_name)
        _discard(check_directory)
        staged_directory = check_directory / _STAGED_SOURCES_DIRECTORY
        for relative_path, content in extension_files.items():
            file_path = staged_directory / relative_path
            file_path.parent.mkdir(parents=True, exist_ok=True)
            file_path.write_bytes(content)

        package_file_path = staged_directory / PACKAGE_FILE
        package_content = read_json_object(package_file_path)
        source_version = package_content.get("version")
        if not isinstance(source_version, str) or _version_numbers(source_version) is None:
            raise RegistrationError("the generated extension has no package file with a version of three numbers")

        known_versions = (
            self._installed(profile_name).get(extension_id.lower()),
            self._recorded_extensions().get(registration.name, {}).get("version"),
        )
        package_version = _next_version(source_version, known_versions)
        package_content["version"] = package_version
        package_text = json.dumps(package_content, ensure_ascii=False, indent=_PACKAGE_FILE_INDENT) + "\n"
        package_file_path.write_text(package_text, encoding="utf-8", newline="\n")

        package_name = f"{extension_name}-{package_version}{_PACKAGE_SUFFIX}"
        package_path = check_directory / package_name
        self._run(
            [*self._packager_command(), *_PACKAGE_ARGUMENTS, "--out", str(package_path)],
            working_directory=staged_directory,
        )
        if not package_path.is_file():
            raise RegistrationError("the packager reported success but wrote no package")

        packaged_extension = {
            "registration": registration.name,
            "content": registration.detail,
            "version": package_version,
            "package": package_name,
        }
        packaged_text = json.dumps(packaged_extension, indent=2) + "\n"
        (check_directory / _PACKAGED_FILE).write_text(packaged_text, encoding="utf-8", newline="\n")
        return packaged_extension

    def _installed(self, profile_name: str) -> dict[str, str]:
        """Return the version of every extension VS Code lists for a profile, keyed by lower-case ID.

        When VS Code cannot be asked, nothing counts as installed; the
        installation then reports what is wrong with the command.
        """
        if profile_name not in self._installed_versions:
            installed_versions: dict[str, str] = {}
            try:
                command_line = [
                    *self._vscode_command(),
                    "--list-extensions",
                    "--show-versions",
                    *self._profile_arguments(profile_name),
                ]
                exit_code, output = self._command_runner(command_line)
            except RegistrationError:
                exit_code, output = (1, "")

            for line in (output.splitlines() if exit_code == 0 else []):
                listed_extension = _LISTED_EXTENSION_PATTERN.fullmatch(line.strip())
                if listed_extension is not None:
                    installed_versions[listed_extension.group(1).lower()] = listed_extension.group(2)

            self._installed_versions[profile_name] = installed_versions

        return self._installed_versions[profile_name]

    def _run_vscode(self, vscode_arguments: list[str], profile_name: str) -> None:
        """Run a VS Code command that changes a profile, and forget what was listed for that profile."""
        self._installed_versions.pop(profile_name, None)
        self._run([*self._vscode_command(), *vscode_arguments, *self._profile_arguments(profile_name)])

    def _run(self, command_line: list[str], working_directory: Path | None = None) -> None:
        """Run a command line and raise with the end of its output when it fails."""
        exit_code, output = self._command_runner(command_line, working_directory=working_directory)
        if exit_code != 0:
            excerpt = output.strip()[-_OUTPUT_EXCERPT_LENGTH:]
            raise RegistrationError(f"{' '.join(command_line)} failed with exit code {exit_code}:\n{excerpt}")

    def _profile_arguments(self, profile_name: str) -> list[str]:
        """Return the options that point a VS Code command at the profile and at a redirected user directory."""
        profile_arguments = (["--profile", profile_name] if profile_name else [])
        if not self._locations.is_default_root(ROOT_VSCODE):
            # VS Code names the folder above its user directory, not the user directory itself.
            profile_arguments.extend(["--user-data-dir", str(self._locations.roots[ROOT_VSCODE].parent)])

        return profile_arguments

    def _vscode_command(self) -> tuple[str, ...]:
        """Return the command line that starts the VS Code CLI."""
        command = self._commands.get(VSCODE_COMMAND)
        if command is not None:
            return command

        executable_path = shutil.which(VSCODE_COMMAND)
        if executable_path is None:
            raise RegistrationError(
                f"the '{VSCODE_COMMAND}' command was not found; set commands.{VSCODE_COMMAND} in the selection file"
            )

        return (executable_path,)

    def _packager_command(self) -> tuple[str, ...]:
        """Return the command line that starts the extension packager."""
        command = self._commands.get(PACKAGER_COMMAND)
        if command is not None:
            return command

        executable_path = shutil.which(_PACKAGE_RUNNER)
        if executable_path is None:
            raise RegistrationError(
                f"the '{_PACKAGE_RUNNER}' command, which runs the extension packager, was not found; "
                f"set commands.{PACKAGER_COMMAND} in the selection file"
            )

        return (executable_path, *_PACKAGER_ARGUMENTS)

    def _recorded_extensions(self) -> dict[str, Any]:
        """Return what the tool last installed, keyed by registration name."""
        recorded_extensions = read_json_object(self._locations.adf_path(VSCODE_INSTALLED_PATH)).get("extensions")
        if not isinstance(recorded_extensions, dict):
            return {}

        return {
            registration_name: recorded_extension
            for registration_name, recorded_extension in recorded_extensions.items()
            if isinstance(recorded_extension, dict)
        }

    def _save_recorded_extensions(self, recorded_extensions: dict[str, Any]) -> None:
        """Write what the tool last installed."""
        recorded_path = self._locations.adf_path(VSCODE_INSTALLED_PATH)
        recorded_path.parent.mkdir(parents=True, exist_ok=True)
        recorded_text = json.dumps({"extensions": dict(sorted(recorded_extensions.items()))}, indent=2) + "\n"
        recorded_path.write_text(recorded_text, encoding="utf-8", newline="\n")


def _extension_name(registration: Registration) -> str:
    """Return the name of a generated extension, which is its ID without the publisher and its folder name."""
    extension_id, _profile_name = split_vscode_registration_name(registration.name)
    _publisher, _separator, extension_name = extension_id.partition(".")
    return extension_name


def _is_same_extension(first_name: str, second_name: str) -> bool:
    """Return whether two registration names are one extension of one profile, as VS Code compares them."""
    first_id, first_profile = split_vscode_registration_name(first_name)
    second_id, second_profile = split_vscode_registration_name(second_name)
    return (first_id.lower() == second_id.lower() and first_profile == second_profile)


def _check_directory(locations: Locations, extension_name: str) -> Path:
    """Return the scratch folder an extension is packaged in."""
    return locations.adf_path(f"{VSCODE_CHECK_DIRECTORY}/{extension_name}")


def _files_of(directory: Path) -> dict[str, bytes]:
    """Return the content of every file below a folder, keyed by its relative path with forward slashes."""
    return {
        file_path.relative_to(directory).as_posix(): file_path.read_bytes()
        for file_path in sorted(directory.rglob("*"))
        if file_path.is_file()
    }


def _next_version(source_version: str, known_versions: tuple[Any, ...]) -> str:
    """Return the version a new package gets: the one of the sources, or one past every version VS Code has seen."""
    candidate_numbers = [_version_numbers(source_version) or (0, 0, 0)]
    for known_version in known_versions:
        known_numbers = (_version_numbers(known_version) if isinstance(known_version, str) else None)
        if known_numbers is not None:
            candidate_numbers.append((known_numbers[0], known_numbers[1], known_numbers[2] + 1))

    return ".".join(str(number) for number in max(candidate_numbers))


def _version_numbers(version: str) -> tuple[int, int, int] | None:
    """Return the three numbers of a version, or None when it has another form."""
    version_match = _VERSION_PATTERN.fullmatch(version)
    if version_match is None:
        return None

    return (int(version_match.group(1)), int(version_match.group(2)), int(version_match.group(3)))


def _discard(directory: Path) -> None:
    """Delete a scratch folder with its content."""
    if directory.is_dir():
        shutil.rmtree(directory)
