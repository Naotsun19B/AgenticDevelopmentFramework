"""Replace the running Paseo with a tested version, and put the old one back when that fails.

Usage: switch_paseo.py <plan.json>

Paseo's own agents end when Paseo stops, so they cannot do this. The `ready` command copies this file next
to its plan and has the Windows task scheduler start it, outside Paseo's process tree. It uses nothing but
the standard library and decides nothing by itself: what was tested, and how to install, start and restore,
is all in the plan.

The steps are: wait until no chat is working, stop Paseo, copy its home folder, install, start, deploy the
framework from the tested checkout, check the plugins, and bring the tested commit into the main checkout.
A failure after Paseo was stopped puts the home folder and the old version back.
"""

from __future__ import annotations

import ctypes
import json
import logging
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, fields
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Final

_LOGGER: Final = logging.getLogger("switch_paseo")

# Chat states in which nothing is being worked on.
_SETTLED_CHAT_STATES: Final = frozenset({"idle", "closed", "error"})

# How often the chats are looked at while waiting, in seconds.
_IDLE_POLL_SECONDS: Final = 15

# Longest time the application may take to leave by itself before it is ended, in seconds.
_CLOSE_SECONDS: Final = 30

# Longest time a started daemon may take to answer, in seconds. The first start of a version can migrate
# a database of several gigabytes.
_START_SECONDS: Final = 300

# Longest time a single command may take, in seconds.
_COMMAND_SECONDS: Final = 1800

# Exit codes of robocopy from this one on mean that something was not copied.
_ROBOCOPY_FAILURE: Final = 8

# Phases of the state file. The Paseo plugin reads them.
PHASE_WAITING: Final = "waiting"
PHASE_SWITCHING: Final = "switching"
PHASE_DONE: Final = "done"
PHASE_FAILED: Final = "failed"
PHASE_CANCELLED: Final = "cancelled"


class SwitchError(Exception):
    """A step of the switch failed."""


class SwitchCancelled(Exception):
    """The person cancelled the update before it began."""


@dataclass(frozen=True)
class SwitchPlan:
    """Everything the switch needs to know, as the `ready` command wrote it."""

    # Version that is installed by the switch.
    version: str

    # Version that runs now and is put back on a failure.
    previous_version: str

    # Folder Paseo is installed in.
    application_directory: str

    # Home folder of the Paseo daemon.
    paseo_home: str

    # Folder the home folder is copied to before the new version touches it.
    backup_directory: str

    # Command line that installs the new version.
    install_command: list[str]

    # Command line that installs the previous version again.
    restore_command: list[str]

    # Command line that starts Paseo.
    start_command: list[str]

    # Main checkout of the framework.
    repository: str

    # Checkout the new version was tested with.
    worktree: str

    # Commit the checks passed on.
    tested_commit: str

    # Files outside version control to copy from the tested checkout, relative to it.
    built_files: list[str]

    # Command line that runs the deploy tool, without the path of the tool.
    python_command: list[str]

    # Chat that is told the result, or None.
    agent_id: str | None

    # State file that the Paseo plugin shows.
    state_path: str

    # File whose appearance cancels the wait.
    cancel_path: str

    # How long every chat must have been at rest, in seconds.
    idle_seconds: int

    # How long to wait for that before giving up, in seconds.
    deadline_seconds: int

    # Variables that point the commands at other homes. Empty for the real switch.
    environment: dict[str, str]

    @property
    def paseo_command(self) -> str:
        """Return the command line program of the installed Paseo."""
        return str(Path(self.application_directory) / "resources" / "bin" / "paseo.cmd")


def load_plan(plan_path: Path) -> SwitchPlan:
    """Read a plan and refuse one that lacks a field or has an unknown one."""
    plan_values = json.loads(plan_path.read_text(encoding="utf-8"))
    expected_names = {field.name for field in fields(SwitchPlan)}
    if set(plan_values) != expected_names:
        raise SwitchError(f"the plan does not match: {sorted(expected_names ^ set(plan_values))}")

    return SwitchPlan(**plan_values)


def write_json(file_path: Path, value: Any) -> None:
    """Replace a JSON file in one step, so that a reader never sees half of it."""
    file_path.parent.mkdir(parents=True, exist_ok=True)
    pending_path = file_path.with_name(f"{file_path.name}.{os.getpid()}.pending")
    pending_path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(pending_path, file_path)


def parse_json(output: str) -> Any:
    """Return the JSON value a Paseo command printed after any notices, or None."""
    output_lines = output.splitlines()
    for line_index, line in enumerate(output_lines):
        if not line.startswith(("{", "[")):
            continue

        try:
            return json.loads("\n".join(output_lines[line_index:]))
        except json.JSONDecodeError:
            continue

    return None


def working_chats(chats: list[dict[str, Any]]) -> list[str]:
    """Return the IDs of the chats that a stop of Paseo would interrupt."""
    return [
        str(chat.get("id"))
        for chat in chats
        if (
            chat.get("status") not in _SETTLED_CHAT_STATES or
            ((chat.get("backgroundWork") or {}).get("count") or 0) > 0
        )
    ]


def folder_contents(directory: Path) -> tuple[int, int]:
    """Return how many files a folder holds and their total size."""
    file_sizes = [file_path.stat().st_size for file_path in directory.rglob("*") if file_path.is_file()]
    return len(file_sizes), sum(file_sizes)


class PaseoSwitch:
    """Carries out one plan."""

    def __init__(self, plan: SwitchPlan) -> None:
        # What to do.
        self._plan = plan

        # Environment of every command: this process's own, without what a Paseo chat may have left in it.
        self._environment = {
            name: value for name, value in os.environ.items() if not name.upper().startswith("PASEO_")
        } | plan.environment

        # Whether the home folder was copied completely, so that it can be put back.
        self._has_backup = False

        # Whether the installer was started, so that the old version has to be installed again.
        self._has_install_started = False

    def run(self) -> str:
        """Carry out the plan, tell the person, and return the phase it ended in."""
        try:
            self._require_tested_sources()
            running_plugins = self._wait_until_idle()
        except SwitchCancelled:
            self._write_state(PHASE_CANCELLED)
            return PHASE_CANCELLED
        # Whatever went wrong, Paseo still runs untouched and the person has to learn about it.
        except Exception as error:
            _LOGGER.exception("gave up before stopping Paseo")
            self._write_state(PHASE_FAILED, str(error))
            self._tell_chat(f"更新を始める前に止めました。本番の Paseo には触れていません。\n\n理由: {error}")
            return PHASE_FAILED

        try:
            self._replace()
            self._check_new_version(running_plugins)
        # A bug in this script must lead to the old version being put back as well.
        except Exception as error:
            _LOGGER.exception("the switch failed")
            return self._recover(str(error), running_plugins)

        merge_problem = self._merge()
        self._write_state(PHASE_DONE, merge_problem)
        self._tell_chat(
            f"本番を v{self._plan.version} に更新しました。"
            f"プラグイン {len(running_plugins)} 件は更新前と同じく動いています。"
            + (f"\n\n残った問題: {merge_problem}" if merge_problem else "")
            + "\n\nREADME の「切替の後にすること」に沿って、結果の報告と片付けを行ってください。"
        )
        return PHASE_DONE

    def _require_tested_sources(self) -> None:
        """Raise unless the tested commit is what would be deployed and can become the main checkout."""
        if self._git(self._plan.worktree, "rev-parse", "HEAD") != self._plan.tested_commit:
            raise SwitchError("the prepared checkout has moved on since it was checked; run 'check' and 'ready' again")

        if self._git(self._plan.worktree, "status", "--porcelain"):
            raise SwitchError("the prepared checkout has changes that were not checked")

        main_commit = self._git(self._plan.repository, "rev-parse", "HEAD")
        exit_code, _output = self._execute(
            ["git", "-C", self._plan.repository, "merge-base", "--is-ancestor", main_commit, self._plan.tested_commit]
        )
        if exit_code != 0:
            raise SwitchError(
                "the main checkout has commits the prepared one lacks; rebase the prepared one, then run 'check' "
                "and 'ready' again"
            )

    def _wait_until_idle(self) -> set[str]:
        """Return the running plugins once every chat has been at rest for long enough.

        The phase has changed by then, so that the plugin no longer offers to cancel.
        """
        deadline = time.monotonic() + self._plan.deadline_seconds
        idle_since: float | None = None
        while True:
            if Path(self._plan.cancel_path).exists():
                raise SwitchCancelled

            now = time.monotonic()
            busy_chats = self._busy_chats()
            # An unreachable daemon tells nothing about its chats, so it counts as busy.
            if busy_chats is None or busy_chats:
                idle_since = None
            elif idle_since is None:
                idle_since = now

            if idle_since is not None and now - idle_since >= self._plan.idle_seconds:
                self._write_state(PHASE_SWITCHING)
                self._require_tested_sources()
                running_plugins = self._running_plugins()
                # The last look and the stop are as close together as they can be.
                if not Path(self._plan.cancel_path).exists() and self._busy_chats() == []:
                    _LOGGER.info("no chat is working")
                    return running_plugins

                idle_since = None

            if now >= deadline:
                raise SwitchError("the chats did not come to rest in time")

            self._write_state(PHASE_WAITING)
            time.sleep(min(_IDLE_POLL_SECONDS, max(1, self._plan.idle_seconds)))

    def _busy_chats(self) -> list[str] | None:
        """Return the chats that are working, or None when Paseo does not answer."""
        _exit_code, output = self._paseo("ls", "-g", "--background", "--json")
        chats = parse_json(output)
        return (working_chats(chats) if isinstance(chats, list) else None)

    def _replace(self) -> None:
        """Stop Paseo, copy its home folder, install the new version and start it."""
        self._stop()
        self._copy_folder(Path(self._plan.paseo_home), Path(self._plan.backup_directory))
        self._has_backup = True
        self._has_install_started = True
        self._run(self._plan.install_command)
        self._start(self._plan.version)

    def _check_new_version(self, running_plugins: set[str]) -> None:
        """Deploy the tested framework and raise unless every plugin that ran before runs again."""
        self._deploy(self._plan.worktree)
        self._require_plugins(running_plugins)

    def _merge(self) -> str:
        """Bring the tested commit into the main checkout and return why that failed, or an empty text.

        The new version runs by now, so a problem here is reported rather than undone.
        """
        try:
            self._git(self._plan.repository, "merge", "--ff-only", self._plan.tested_commit)
            for relative_path in self._plan.built_files:
                target_path = Path(self._plan.repository) / relative_path
                target_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(Path(self._plan.worktree) / relative_path, target_path)
        except (SwitchError, OSError) as error:
            _LOGGER.exception("the tested commit was not merged")
            return f"the tested commit {self._plan.tested_commit} was not merged into the main checkout: {error}"

        return ""

    def _recover(self, reason: str, running_plugins: set[str]) -> str:
        """Put the old version back and report both the reason and how that went."""
        try:
            self._stop()
            if self._has_backup:
                self._restore_home()

            if self._has_install_started:
                self._run(self._plan.restore_command)

            self._start(self._plan.previous_version)
            if self._has_install_started:
                self._deploy(self._plan.repository)

            self._require_plugins(running_plugins)
        # Nothing is left to fall back to, so every kind of failure has to reach the person.
        except Exception as error:
            _LOGGER.exception("the old version was not restored")
            message = f"{reason}\n\nv{self._plan.previous_version} was not fully restored: {error}"
            self._write_state(PHASE_FAILED, message)
            self._tell_chat(f"更新に失敗し、元の版への復元も完了していません。\n\n{message}")
            self._alert(message)
            return PHASE_FAILED

        self._write_state(PHASE_FAILED, reason)
        self._tell_chat(
            f"v{self._plan.version} への更新に失敗したため、v{self._plan.previous_version} に戻しました。"
            f"プラグインも更新前と同じく動いています。\n\n理由: {reason}"
        )
        return PHASE_FAILED

    def _stop(self) -> None:
        """Close the window, stop the daemon, and end whatever of Paseo is still running."""
        self._powershell(
            f"{self._process_filter()} | ForEach-Object {{ Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }}"
            " | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }"
        )
        if Path(self._plan.paseo_command).is_file():
            self._paseo("daemon", "stop", "--timeout", "60", "--force")

        deadline = time.monotonic() + _CLOSE_SECONDS
        while self._process_count() > 0 and time.monotonic() < deadline:
            time.sleep(1)

        if self._process_count() > 0:
            _LOGGER.warning("ending the remaining Paseo processes")
            self._powershell(
                f"{self._process_filter()} | ForEach-Object "
                "{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
            )
            time.sleep(2)

        if self._process_count() > 0:
            raise SwitchError("Paseo could not be stopped")

    def _start(self, version: str) -> None:
        """Start Paseo and wait until its daemon answers with the expected version."""
        # The window belongs to the person from here on, so nothing waits for the program to end.
        subprocess.Popen(
            self._plan.start_command,
            env=self._environment,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        deadline = time.monotonic() + _START_SECONDS
        running_version: object = None
        while time.monotonic() < deadline:
            _exit_code, output = self._paseo("daemon", "status", "--json")
            daemon_status = parse_json(output)
            if isinstance(daemon_status, dict) and daemon_status.get("connectedDaemon") == "reachable":
                running_version = daemon_status.get("daemonVersion")
                if running_version == version:
                    return

            time.sleep(2)

        raise SwitchError(f"Paseo v{version} did not start (the daemon reports {running_version})")

    def _deploy(self, checkout: str) -> None:
        """Deploy the framework from a checkout."""
        self._run([*self._plan.python_command, str(Path(checkout) / "deploy" / "adf_deploy.py"), "apply"])

    def _running_plugins(self) -> set[str]:
        """Return the IDs of the plugins that are running."""
        _exit_code, output = self._paseo("plugin", "ls", "--json")
        plugins = parse_json(output)
        if not isinstance(plugins, list):
            raise SwitchError("Paseo did not list its plugins")

        return {str(plugin.get("id")) for plugin in plugins if plugin.get("status") == "running"}

    def _require_plugins(self, expected_plugins: set[str]) -> None:
        """Raise unless every expected plugin runs. They load after the daemon answers, so wait for them."""
        deadline = time.monotonic() + 60
        missing_plugins = expected_plugins
        while time.monotonic() < deadline:
            missing_plugins = expected_plugins - self._running_plugins()
            if not missing_plugins:
                return

            time.sleep(2)

        raise SwitchError(f"these plugins no longer run: {', '.join(sorted(missing_plugins))}")

    def _restore_home(self) -> None:
        """Put the copied home folder back. The one the new version used is kept next to it."""
        home_directory = Path(self._plan.paseo_home)
        timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        if home_directory.exists():
            home_directory.rename(home_directory.with_name(f"{home_directory.name}.failed-{timestamp}"))

        self._copy_folder(Path(self._plan.backup_directory), home_directory)

    def _copy_folder(self, source_directory: Path, target_directory: Path) -> None:
        """Copy a folder into a new one and raise unless the copy holds as much as the source."""
        if target_directory.exists():
            raise SwitchError(f"{target_directory} already exists")

        exit_code, output = self._execute(
            [
                "robocopy", str(source_directory), str(target_directory),
                "/E", "/COPY:DAT", "/DCOPY:DAT", "/XJ", "/MT:16", "/R:3", "/W:2", "/NFL", "/NDL", "/NP",
            ]
        )
        if exit_code >= _ROBOCOPY_FAILURE:
            raise SwitchError(f"copying {source_directory} failed with exit code {exit_code}:\n{output[-2000:]}")

        source_contents = folder_contents(source_directory)
        if source_contents != folder_contents(target_directory):
            raise SwitchError(f"the copy of {source_directory} is not complete")

        _LOGGER.info("copied %d files, %d bytes from %s", *source_contents, source_directory)

    def _process_filter(self) -> str:
        """Return the PowerShell expression that lists the processes of this installation."""
        directory_prefix = str(Path(self._plan.application_directory)).replace("'", "''") + "\\"
        return (
            "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and "
            f"$_.ExecutablePath.StartsWith('{directory_prefix}', 'OrdinalIgnoreCase') }}"
        )

    def _process_count(self) -> int:
        """Return how many processes of this installation run."""
        output = self._powershell(f"@({self._process_filter()}).Count").strip()
        if not output.isdigit():
            raise SwitchError(f"the Paseo processes could not be counted: {output}")

        return int(output)

    def _powershell(self, script: str) -> str:
        """Run a PowerShell expression and return what it printed."""
        _exit_code, output = self._execute(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script])
        return output

    def _paseo(self, *paseo_arguments: str) -> tuple[int, str]:
        """Run a command of the installed Paseo on the planned home folder."""
        return self._execute([self._plan.paseo_command, *paseo_arguments, "--home", self._plan.paseo_home])

    def _git(self, checkout: str, *git_arguments: str) -> str:
        """Run git in a checkout and return what it printed, without the surrounding blanks."""
        return self._run(["git", "-C", checkout, *git_arguments]).strip()

    def _run(self, command_line: list[str]) -> str:
        """Run a command, raise when it fails, and return what it printed."""
        exit_code, output = self._execute(command_line)
        if exit_code != 0:
            raise SwitchError(f"{command_line[0]} failed with exit code {exit_code}:\n{output.strip()[-2000:]}")

        return output

    def _execute(self, command_line: list[str]) -> tuple[int, str]:
        """Run a command without showing a window, and return its exit code and output."""
        started_at = time.monotonic()
        try:
            completed_process = subprocess.run(
                command_line,
                env=self._environment,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                timeout=_COMMAND_SECONDS,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise SwitchError(f"{command_line[0]} could not be run: {error}") from error

        _LOGGER.info(
            "%s -> %d in %.1f s",
            " ".join(command_line[:5]),
            completed_process.returncode,
            time.monotonic() - started_at,
        )
        return completed_process.returncode, completed_process.stdout.decode("utf-8", errors="replace")

    def _write_state(self, phase: str, message: str = "") -> None:
        """Write how far the update has come, for the Paseo plugin to show."""
        write_json(
            Path(self._plan.state_path),
            {
                "phase": phase,
                "version": self._plan.version,
                "agentId": self._plan.agent_id,
                "message": message,
                "updatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )

    def _tell_chat(self, message: str) -> None:
        """Send the result to the chat that prepared the update. The state file holds it either way."""
        if self._plan.agent_id is None:
            return

        message_path = Path(self._plan.backup_directory).parent / "result-message.md"
        try:
            message_path.write_text(f"[Paseo 更新の切替スクリプト] {message}\n", encoding="utf-8", newline="\n")
            send_arguments = ("--prompt-file", str(message_path), "--no-wait")
            exit_code, output = self._paseo("send", self._plan.agent_id, *send_arguments)
            if exit_code != 0:
                _LOGGER.error("the chat was not told: %s", output)
        except (SwitchError, OSError):
            _LOGGER.exception("the chat was not told")

    def _alert(self, message: str) -> None:
        """Show a message box, for when there is no Paseo left to show anything in."""
        if self._plan.environment:
            return

        text = f"{message}\n\nLog: {Path(self._plan.backup_directory).parent}"
        ctypes.windll.user32.MessageBoxW(None, text, "Paseo update", 0x10 | 0x10000)


def guarded_run(plan: SwitchPlan, run_switch: Callable[[], str]) -> int:
    """Run the switch and return the exit code: 0 when the new version runs, 1 otherwise."""
    _LOGGER.info("switching from v%s to v%s", plan.previous_version, plan.version)
    phase = run_switch()
    _LOGGER.info("ended: %s", phase)
    return (0 if phase == PHASE_DONE else 1)


def main(arguments: list[str]) -> int:
    """Read the plan named on the command line and carry it out."""
    plan_path = Path(arguments[0]).resolve()
    logging.basicConfig(
        filename=plan_path.with_name("switch.log"),
        encoding="utf-8",
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    try:
        plan = load_plan(plan_path)
        return guarded_run(plan, PaseoSwitch(plan).run)
    # The task scheduler shows no output, so the log is the only trace of a bug.
    except Exception:
        _LOGGER.exception("the switch ended unexpectedly")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
