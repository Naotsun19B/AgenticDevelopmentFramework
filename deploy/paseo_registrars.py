"""Check the generated Paseo plugins and make the Paseo daemon run them.

Paseo runs a plugin from the folder it was installed from, so the generated
folder is the installed plugin. Two things follow.

- A plugin is checked before its files are written: its sources are laid out
  in a scratch folder and type-checked there, and the daemon is asked whether
  it can take plugins at all. A failure leaves the running plugins untouched.
- Whether the daemon runs the current content cannot be read from Paseo, so
  the tool remembers the content hash it last made the daemon load.

The installed dependencies of a plugin are not part of the generated files.
They are installed next to them and reused until the package file changes.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Final

from desired_states import REGISTRATION_PASEO_PLUGIN, DesiredState, Registration
from environments import PACKAGE_FILE
from locations import (
    PASEO_CHECK_DIRECTORY,
    PASEO_LOADED_PATH,
    PASEO_PLUGINS_DIRECTORY,
    ROOT_ADF,
    ROOT_PASEO,
    Locations,
)
from planners import ACTION_ADD, Plan
from registrars import CommandRunner, RegistrationError, is_same_path, read_json_object, run_command

# Name under which the selection file gives the command line of the Paseo CLI.
PASEO_COMMAND: Final = "paseo"

# Name under which the selection file gives the command line of the package manager.
PACKAGE_MANAGER_COMMAND: Final = "npm"

# Paseo configuration, relative to its home directory.
_PASEO_CONFIG_FILE: Final = "config.json"

# The CLI the Paseo desktop application ships, relative to the per-user program folder on Windows.
_BUNDLED_CLI: Final = "Programs/Paseo/resources/bin/paseo.cmd"

# Folder in which the package manager installs a plugin's dependencies.
_DEPENDENCIES_DIRECTORY: Final = "node_modules"

# Lock file of the package manager. A plugin without one must not gain one from an install.
_LOCK_FILE: Final = "package-lock.json"

# Script of the package file that type-checks a plugin.
_CHECK_SCRIPT: Final = "typecheck"

# Status the daemon reports for a plugin that loaded.
_STATUS_RUNNING: Final = "running"

# Number of plugins checked at the same time. A check waits for the package manager and then keeps one
# compiler busy, so a few at once shorten the deploy without taking over the computer.
_CHECK_WORKERS: Final = 6

# Longest excerpt of a failed command's output shown to the user, in characters.
_OUTPUT_EXCERPT_LENGTH: Final = 4000


class PaseoRegistrar:
    """Inspects and changes which generated plugins the Paseo daemon runs."""

    def __init__(
        self,
        locations: Locations,
        commands: dict[str, tuple[str, ...]],
        command_runner: CommandRunner = run_command,
    ) -> None:
        # Where the generated plugins and the Paseo home are.
        self._locations = locations

        # Command lines of the Paseo CLI and the package manager, for those the user configured.
        self._commands = commands

        # Runs a command line. Replaced in tests.
        self._command_runner = command_runner

    def is_current(self, registration: Registration) -> bool:
        """Return whether the daemon runs the plugin from the generated folder with the described content."""
        plugin_directory = _plugin_directory(self._locations, registration.name)
        configured_path = self._configured_plugins().get(registration.name, {}).get("path", "")
        return (
            is_same_path(str(configured_path), str(plugin_directory)) and
            self._loaded_plugins().get(registration.name, {}).get("content") == registration.detail and
            (plugin_directory / _DEPENDENCIES_DIRECTORY).is_dir()
        )

    def is_present(self, registration: Registration) -> bool:
        """Return whether the daemon has a plugin configured under the registration's ID."""
        return registration.name in self._configured_plugins()

    def check(self, plan: Plan, desired_state: DesiredState) -> list[str]:
        """Return why the plugins the plan is about to load cannot be loaded, one sentence each.

        Nothing the daemon runs is touched: each plugin is laid out and
        type-checked in a scratch folder of its own.
        """
        plugin_ids = [
            operation.registration.name
            for operation in plan.registration_operations
            if operation.action == ACTION_ADD and operation.registration.kind == REGISTRATION_PASEO_PLUGIN
        ]
        if not plugin_ids:
            return []

        try:
            self._require_daemon()
        except RegistrationError as error:
            return [str(error)]

        # Every plugin has a scratch folder of its own, so the checks do not touch each other's files.
        with ThreadPoolExecutor(max_workers=_CHECK_WORKERS) as executor:
            outcomes = executor.map(lambda plugin_id: self._check_failure(plugin_id, desired_state), plugin_ids)
            return [failure for failure in outcomes if failure is not None]

    def add(self, registration: Registration) -> None:
        """Make the daemon load the generated plugin, and check that it runs."""
        plugin_id = registration.name
        plugin_directory = _plugin_directory(self._locations, plugin_id)
        self._install_dependencies(plugin_id, plugin_directory)
        self._require_daemon()
        configured_path = self._configured_plugins().get(plugin_id, {}).get("path")
        if configured_path is not None and is_same_path(str(configured_path), str(plugin_directory)):
            self._run_paseo(["plugin", "reload", plugin_id])
        else:
            # Paseo refuses to install under an ID it already has, so a plugin that was
            # installed from another folder is removed first.
            if configured_path is not None:
                self._run_paseo(["plugin", "remove", plugin_id])

            self._run_paseo(["plugin", "install", str(plugin_directory), "--id", plugin_id])

        self._require_running(plugin_id)
        loaded_plugins = self._loaded_plugins()
        loaded_plugins[plugin_id] = {
            "content": registration.detail,
            "package": _file_hash(plugin_directory / PACKAGE_FILE),
        }
        self._save_loaded_plugins(loaded_plugins)

    def remove(self, registration: Registration) -> None:
        """Take the plugin out of the daemon and delete what the generated files do not account for."""
        plugin_id = registration.name
        if plugin_id in self._configured_plugins():
            self._run_paseo(["plugin", "remove", plugin_id])

        _discard(_plugin_directory(self._locations, plugin_id) / _DEPENDENCIES_DIRECTORY)
        loaded_plugins = self._loaded_plugins()
        if loaded_plugins.pop(plugin_id, None) is not None:
            self._save_loaded_plugins(loaded_plugins)

    def _check_failure(self, plugin_id: str, desired_state: DesiredState) -> str | None:
        """Check one plugin and return why it cannot be loaded, or None when it can."""
        try:
            self._check_plugin(plugin_id, desired_state)
        except RegistrationError as error:
            _discard(_check_directory(self._locations, plugin_id))
            return f"Paseo plugin '{plugin_id}': {error}"

        return None

    def _check_plugin(self, plugin_id: str, desired_state: DesiredState) -> None:
        """Lay a plugin out in its scratch folder and type-check it there."""
        check_directory = _check_directory(self._locations, plugin_id)
        _discard(check_directory)
        plugin_prefix = f"{PASEO_PLUGINS_DIRECTORY}/{plugin_id}/"
        has_lock_file = False
        for (root_key, relative_path), content in desired_state.files.items():
            if root_key != ROOT_ADF or not relative_path.startswith(plugin_prefix):
                continue

            file_path = check_directory / relative_path.removeprefix(plugin_prefix)
            file_path.parent.mkdir(parents=True, exist_ok=True)
            file_path.write_bytes(content)
            has_lock_file = has_lock_file or file_path.name == _LOCK_FILE

        if not (check_directory / PACKAGE_FILE).is_file():
            raise RegistrationError("the generated plugin has no package file")

        installed_directory = _plugin_directory(self._locations, plugin_id)
        if self._has_current_dependencies(plugin_id, installed_directory, check_directory / PACKAGE_FILE):
            _link_directory(installed_directory / _DEPENDENCIES_DIRECTORY, check_directory / _DEPENDENCIES_DIRECTORY)
        else:
            self._run_package_manager(_install_arguments(check_directory, has_lock_file))

        self._run_package_manager(["run", _CHECK_SCRIPT, "--prefix", str(check_directory)])
        if _is_link(check_directory / _DEPENDENCIES_DIRECTORY):
            _discard(check_directory)

    def _install_dependencies(self, plugin_id: str, plugin_directory: Path) -> None:
        """Give the generated plugin its dependencies, reusing what the check installed when it did."""
        check_directory = _check_directory(self._locations, plugin_id)
        checked_dependencies = check_directory / _DEPENDENCIES_DIRECTORY
        package_path = plugin_directory / PACKAGE_FILE
        is_checked_install_usable = (
            checked_dependencies.is_dir() and
            not _is_link(checked_dependencies) and
            _file_hash(check_directory / PACKAGE_FILE) == _file_hash(package_path)
        )
        if is_checked_install_usable:
            _discard(plugin_directory / _DEPENDENCIES_DIRECTORY)
            os.replace(checked_dependencies, plugin_directory / _DEPENDENCIES_DIRECTORY)
        elif not self._has_current_dependencies(plugin_id, plugin_directory, package_path):
            has_lock_file = (plugin_directory / _LOCK_FILE).is_file()
            self._run_package_manager(_install_arguments(plugin_directory, has_lock_file))

        _discard(check_directory)

    def _has_current_dependencies(self, plugin_id: str, plugin_directory: Path, package_path: Path) -> bool:
        """Return whether the installed dependencies of a plugin were installed for the given package file."""
        loaded_package = self._loaded_plugins().get(plugin_id, {}).get("package")
        return (
            (plugin_directory / _DEPENDENCIES_DIRECTORY).is_dir() and
            loaded_package is not None and
            loaded_package == _file_hash(package_path)
        )

    def _require_daemon(self) -> None:
        """Raise unless the local daemon is running and takes plugins."""
        _exit_code, output = self._command_runner([*self._paseo_command(), "daemon", "status", "--json", *self._home()])
        daemon_status = _parsed_json(output)
        if not isinstance(daemon_status, dict) or daemon_status.get("localDaemon") != _STATUS_RUNNING:
            raise RegistrationError("the Paseo daemon is not running; start Paseo, then run 'apply' again")

        config_path = self._locations.path_of(ROOT_PASEO, _PASEO_CONFIG_FILE)
        if read_json_object(config_path).get("pluginsEnabled") is not True:
            raise RegistrationError(
                f"plugins are turned off on the Paseo daemon ({config_path}: 'pluginsEnabled' is not true); "
                "turn them on in Paseo, then run 'apply' again"
            )

    def _require_running(self, plugin_id: str) -> None:
        """Raise unless the daemon reports that the plugin loaded."""
        _exit_code, output = self._command_runner(
            [*self._paseo_command(), "plugin", "ls", plugin_id, "--json", *self._home()]
        )
        listed_plugins = _parsed_json(output)
        plugin_entries = (listed_plugins if isinstance(listed_plugins, list) else [])
        plugin_entry = next(
            (entry for entry in plugin_entries if isinstance(entry, dict) and entry.get("id") == plugin_id),
            {},
        )
        if plugin_entry.get("status") != _STATUS_RUNNING:
            reason = plugin_entry.get("error") or plugin_entry.get("status") or "the daemon does not list it"
            raise RegistrationError(f"Paseo plugin '{plugin_id}' did not load: {reason}")

    def _run_paseo(self, paseo_arguments: list[str]) -> None:
        """Run a Paseo command and raise when it fails."""
        self._run([*self._paseo_command(), *paseo_arguments, *self._home()])

    def _run_package_manager(self, manager_arguments: list[str]) -> None:
        """Run a package manager command and raise when it fails."""
        command = self._commands.get(PACKAGE_MANAGER_COMMAND)
        if command is None:
            executable_path = shutil.which(PACKAGE_MANAGER_COMMAND)
            if executable_path is None:
                raise RegistrationError(
                    f"the '{PACKAGE_MANAGER_COMMAND}' command was not found; "
                    f"set commands.{PACKAGE_MANAGER_COMMAND} in the selection file"
                )

            command = (executable_path,)

        self._run([*command, *manager_arguments])

    def _run(self, command_line: list[str]) -> None:
        """Run a command line and raise with the end of its output when it fails."""
        exit_code, output = self._command_runner(command_line)
        if exit_code != 0:
            excerpt = output.strip()[-_OUTPUT_EXCERPT_LENGTH:]
            raise RegistrationError(f"{' '.join(command_line)} failed with exit code {exit_code}:\n{excerpt}")

    def _paseo_command(self) -> tuple[str, ...]:
        """Return the command line that starts the Paseo CLI."""
        command = self._commands.get(PASEO_COMMAND)
        if command is not None:
            return command

        executable_path = shutil.which(PASEO_COMMAND)
        if executable_path is not None:
            return (executable_path,)

        # The desktop application ships the CLI without putting it on the search path.
        program_directory = os.environ.get("LOCALAPPDATA", "")
        bundled_cli = Path(program_directory) / _BUNDLED_CLI
        if program_directory and bundled_cli.is_file():
            return (str(bundled_cli),)

        raise RegistrationError(
            f"the '{PASEO_COMMAND}' command was not found; set commands.{PASEO_COMMAND} in the selection file"
        )

    def _home(self) -> list[str]:
        """Return the option that points a Paseo command at a redirected home, or nothing for the usual one."""
        if self._locations.is_default_root(ROOT_PASEO):
            return []

        return ["--home", str(self._locations.roots[ROOT_PASEO])]

    def _configured_plugins(self) -> dict[str, Any]:
        """Return the plugins the daemon has configured, keyed by ID."""
        configured_plugins = read_json_object(self._locations.path_of(ROOT_PASEO, _PASEO_CONFIG_FILE)).get("plugins")
        if not isinstance(configured_plugins, dict):
            return {}

        return {
            plugin_id: plugin_entry
            for plugin_id, plugin_entry in configured_plugins.items()
            if isinstance(plugin_entry, dict)
        }

    def _loaded_plugins(self) -> dict[str, Any]:
        """Return what the tool last made the daemon load, keyed by plugin ID."""
        loaded_plugins = read_json_object(self._locations.adf_path(PASEO_LOADED_PATH)).get("plugins")
        if not isinstance(loaded_plugins, dict):
            return {}

        return {
            plugin_id: plugin_entry
            for plugin_id, plugin_entry in loaded_plugins.items()
            if isinstance(plugin_entry, dict)
        }

    def _save_loaded_plugins(self, loaded_plugins: dict[str, Any]) -> None:
        """Write what the tool last made the daemon load."""
        loaded_path = self._locations.adf_path(PASEO_LOADED_PATH)
        loaded_path.parent.mkdir(parents=True, exist_ok=True)
        loaded_text = json.dumps({"plugins": dict(sorted(loaded_plugins.items()))}, indent=2) + "\n"
        loaded_path.write_text(loaded_text, encoding="utf-8", newline="\n")


def _plugin_directory(locations: Locations, plugin_id: str) -> Path:
    """Return the folder a generated plugin is written to and run from."""
    return locations.adf_path(f"{PASEO_PLUGINS_DIRECTORY}/{plugin_id}")


def _check_directory(locations: Locations, plugin_id: str) -> Path:
    """Return the scratch folder a plugin is checked in."""
    return locations.adf_path(f"{PASEO_CHECK_DIRECTORY}/{plugin_id}")


def _install_arguments(package_directory: Path, has_lock_file: bool) -> list[str]:
    """Return the package manager arguments that install the dependencies of a folder.

    Without a lock file among the sources none is written, because a file the
    generated plugin does not account for would be in the way of a later deploy.
    """
    install_arguments = ["install", "--no-audit", "--no-fund", "--prefix", str(package_directory)]
    if not has_lock_file:
        install_arguments.append("--no-package-lock")

    return install_arguments


def _file_hash(file_path: Path) -> str | None:
    """Return the SHA-256 of a file, or None when it cannot be read."""
    try:
        return hashlib.sha256(file_path.read_bytes()).hexdigest()
    except OSError:
        return None


def _parsed_json(output: str) -> Any:
    """Return the JSON value a command printed, or None.

    Commands print notices in front of their JSON, so the value is looked for
    from the first line that opens an object or a list.
    """
    output_lines = output.splitlines()
    for line_index, line in enumerate(output_lines):
        if not line.startswith(("{", "[")):
            continue

        try:
            return json.loads("\n".join(output_lines[line_index:]))
        except json.JSONDecodeError:
            continue

    return None


def _link_directory(target_directory: Path, link_path: Path) -> None:
    """Make a folder appear at a second path without copying it.

    Windows needs no special right for a junction, which a symbolic link would need.
    """
    if sys.platform == "win32":
        # The module exists on Windows only, so it cannot be imported at the top.
        import _winapi

        _winapi.CreateJunction(str(target_directory), str(link_path))
    else:
        os.symlink(target_directory, link_path, target_is_directory=True)


def _is_link(directory: Path) -> bool:
    """Return whether a path is a link to a folder rather than a folder of its own."""
    return directory.is_symlink() or directory.is_junction()


def _discard(directory: Path) -> None:
    """Delete a folder with its content, leaving alone whatever a link inside it points at."""
    if _is_link(directory):
        _remove_link(directory)
        return

    if not directory.is_dir():
        return

    for child_path in directory.iterdir():
        if _is_link(child_path):
            _remove_link(child_path)

    shutil.rmtree(directory)


def _remove_link(link_path: Path) -> None:
    """Remove a link to a folder without touching the folder."""
    if link_path.is_junction():
        os.rmdir(link_path)
    else:
        link_path.unlink()
