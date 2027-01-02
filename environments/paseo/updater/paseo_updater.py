"""Prepare, check and hand over an update of Paseo.

Usage, from the root of the main checkout:

    python environments/paseo/updater/paseo_updater.py prepare 0.23.3   # download, isolate, create the checkout
    python environments/paseo/updater/paseo_updater.py check            # run every check on the prepared copy
    python environments/paseo/updater/paseo_updater.py ready            # let the scheduled task switch over
    python environments/paseo/updater/paseo_updater.py status
    python environments/paseo/updater/paseo_updater.py cancel
    python environments/paseo/updater/paseo_updater.py cleanup

Everything is made next to the running Paseo: its own application folder, home folder, framework data area
and git worktree. Only `ready` leads to a change of the running Paseo, and it refuses unless every check
passed on the very commit that would be deployed.

README.md next to this file describes the procedure. The settings are in config/paseo-updater.json of the
framework's user data area.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import time
import urllib.request
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Final

from switch_paseo import PHASE_FAILED, PHASE_WAITING, SwitchPlan, parse_json, write_json

# Folder of this file, which also holds the other parts of the tool.
_TOOL_DIRECTORY: Final = Path(__file__).resolve().parent

# The same folder below the root of a checkout.
_TOOL_PATH: Final = "environments/paseo/updater"

# Where the releases are downloaded from.
_RELEASE_URL: Final = "https://github.com/getpaseo/paseo/releases/download"

# Checksums published with every release.
_CHECKSUM_FILE: Final = "SHA256SUMS-desktop-windows.txt"

# Name of the task that carries out the switch.
_TASK_NAME: Final = "ADF Paseo update"

# The form of a released version. It becomes part of paths, a branch name and a download address.
_VERSION_PATTERN: Final = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?")

# Files that are built from Paseo's sources and kept out of version control, relative to a checkout.
_BUILT_FILE_PATTERNS: Final = (
    "environments/paseo/patches/*/plugin/LICENSE",
    "environments/paseo/patches/*/plugin/THIRD-PARTY.txt",
    "environments/paseo/patches/*/plugin/icon.svg",
    "environments/paseo/patches/*/plugin/server/provider.js",
)

# The version that the check of the notices offers.
_REHEARSED_VERSION: Final = "99.0.0"

# Update settings of Paseo with which it installs nothing by itself.
_ALLOWED_UPDATE_MODES: Final = frozenset({"notify", "off"})

# Number of test targets that run at the same time, next to the other checks.
_TEST_JOBS: Final = 10

# How often the running Paseo is asked for its providers.
_STATUS_ATTEMPTS: Final = 10

# What the providers are asked to answer.
_CHAT_REPLY: Final = "PASEO-UPDATE-CHECK-OK"

# Names of the checks. `ready` requires a passed result of every one of them.
_CHECK_TESTS: Final = "tests"
_CHECK_PLUGINS: Final = "plugins"
_CHECK_WINDOW: Final = "window"
_CHECK_CHATS: Final = "chats"
_CHECK_DATABASE: Final = "database"
_CHECK_NAMES: Final = (_CHECK_TESTS, _CHECK_PLUGINS, _CHECK_WINDOW, _CHECK_CHATS, _CHECK_DATABASE)

# How long every chat must be at rest before the switch, and how long the switch waits for that, in seconds.
_IDLE_SECONDS: Final = 60
_DEADLINE_SECONDS: Final = 24 * 60 * 60

# Free space the switch needs beyond the copy of the home folder, in bytes.
_SPARE_BYTES: Final = 5 * 1024**3


class UpdateError(Exception):
    """The command cannot go on; the message tells why."""


@dataclass(frozen=True)
class CheckResult:
    """The outcome of one check."""

    # One of the names in _CHECK_NAMES.
    name: str

    # Whether everything the check looked at was in order.
    is_passed: bool

    # How many things were looked at. A check that looked at nothing has not passed.
    count: int

    # What was found, for the person to read.
    detail: str

    # How long the check took.
    seconds: float


@dataclass(frozen=True)
class UpdaterPaths:
    """Where the running Paseo, the framework and the prepared copy are."""

    # Main checkout of the framework.
    repository: Path

    # Framework's user data area.
    adf_home: Path

    # Home folder of the running daemon.
    paseo_home: Path

    # Folder the running application is installed in.
    application: Path

    # Folder that holds everything this tool prepares.
    work: Path

    @property
    def state(self) -> Path:
        """Return the state file the Paseo plugin shows."""
        return self.adf_home / "state" / "paseo" / "paseo-updater" / "state.json"

    @property
    def cancel(self) -> Path:
        """Return the file whose appearance stops a waiting switch."""
        return self.state.with_name("cancel.json")

    @property
    def report(self) -> Path:
        """Return the record of the last checks."""
        return self.work / "report.json"

    @property
    def prepared_application(self) -> Path:
        """Return the folder the new version is unpacked to."""
        return self.work / "app"

    @property
    def prepared_home(self) -> Path:
        """Return the home folder of the new version's daemon."""
        return self.work / "home"

    @property
    def prepared_adf_home(self) -> Path:
        """Return the framework data area that belongs to the prepared daemon."""
        return self.work / "adf"

    @property
    def downloads(self) -> Path:
        """Return the folder the releases are downloaded to."""
        return self.work / "download"

    @property
    def worktree(self) -> Path:
        """Return the checkout in which the framework is adapted to the new version."""
        return self.work / "repo"


def main(arguments: list[str]) -> int:
    """Run the command named on the command line."""
    parser = argparse.ArgumentParser(description="Prepare, check and hand over an update of Paseo.")
    commands = parser.add_subparsers(dest="command", required=True)
    prepare_parser = commands.add_parser("prepare", help="download a version and set up its isolated copy")
    prepare_parser.add_argument("version", help="version to prepare, such as 0.23.3")
    check_parser = commands.add_parser("check", help="run the checks on the prepared copy")
    check_parser.add_argument("--only", choices=_CHECK_NAMES, action="append", help="run this check only; repeatable")
    for name, summary in (
        ("ready", "register the switch, which starts once every chat is at rest"),
        ("status", "show how far the update has come"),
        ("cancel", "stop a switch that has not begun"),
        ("cleanup", "remove the prepared copy"),
    ):
        commands.add_parser(name, help=summary)

    options = parser.parse_args(arguments)
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        if sys.platform != "win32":
            raise UpdateError("the updater replaces the Windows application only")

        paths = find_paths()
        if options.command == "prepare":
            prepare(paths, options.version)
        elif options.command == "check":
            return check(paths, tuple(options.only or _CHECK_NAMES))
        elif options.command == "ready":
            ready(paths)
        elif options.command == "status":
            print(paths.state.read_text(encoding="utf-8") if paths.state.is_file() else "no update is under way")
        elif options.command == "cancel":
            cancel(paths)
        else:
            cleanup(paths)
    except (UpdateError, OSError, sqlite3.Error) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    return 0


def find_paths() -> UpdaterPaths:
    """Return where everything is, as the settings and the usual locations say."""
    adf_home = Path(os.environ.get("ADF_HOME") or Path.home() / ".adf")
    settings_path = adf_home / "config" / "paseo-updater.json"
    settings = (json.loads(settings_path.read_text(encoding="utf-8-sig")) if settings_path.is_file() else {})
    repository = settings.get("repository")
    if not repository or not (Path(repository) / "deploy" / "adf_deploy.py").is_file():
        raise UpdateError(f"{settings_path} must name the framework's main checkout as 'repository'")

    default_work = adf_home / "state" / "paseo" / "paseo-updater" / "work"
    return UpdaterPaths(
        repository=Path(repository).resolve(),
        adf_home=adf_home.resolve(),
        paseo_home=Path(os.environ.get("PASEO_HOME") or Path.home() / ".paseo").resolve(),
        application=Path(settings.get("application") or Path(os.environ["LOCALAPPDATA"]) / "Programs" / "Paseo"),
        work=Path(settings.get("workDirectory") or default_work),
    )


def prepare(paths: UpdaterPaths, version: str) -> None:
    """Set up the isolated copy of a version. Steps that are already done are left alone."""
    if _VERSION_PATTERN.fullmatch(version) is None:
        raise UpdateError(f"'{version}' is not a version")

    prepared_version = _prepared_version(paths)
    if prepared_version not in (None, version):
        raise UpdateError(f"v{prepared_version} is still prepared in {paths.work}; run 'cleanup' first")

    _require_no_automatic_updates()
    current_version = _application_version(paths.application)
    print(f"running: v{current_version}, preparing: v{version} in {paths.work}")
    paths.work.mkdir(parents=True, exist_ok=True)
    write_json(paths.work / "update.json", {"version": version, "previousVersion": current_version})

    # The old installer is fetched now, so that going back does not depend on the network.
    with ThreadPoolExecutor(max_workers=3) as executor:
        downloads = [
            executor.submit(_download, paths, version, f"Paseo-Setup-{version}-x64.zip"),
            executor.submit(_download, paths, version, f"Paseo-Setup-{version}-x64.exe"),
            executor.submit(_download, paths, current_version, f"Paseo-Setup-{current_version}-x64.exe"),
        ]
        archive_path = [download.result() for download in downloads][0]

    if not (paths.prepared_application / "Paseo.exe").is_file():
        with zipfile.ZipFile(archive_path) as archive:
            archive.extractall(paths.prepared_application)

    _prepare_worktree(paths, version)
    _prepare_homes(paths)
    _start_daemon(paths, paths.prepared_home)
    print(f"prepared. Checkout to adapt: {paths.worktree}")


def check(paths: UpdaterPaths, names: tuple[str, ...]) -> int:
    """Run the checks at the same time where they do not depend on each other, and record the results."""
    version = _require_prepared(paths)
    commit = _git(paths.worktree, "rev-parse", "HEAD")
    is_clean = not _git(paths.worktree, "status", "--porcelain")

    def after_plugins() -> list[CheckResult]:
        # The window and the chats use the deployed plugins, so the three run one after another.
        return [
            _timed(name, operation, paths)
            for name, operation in (
                (_CHECK_PLUGINS, _check_plugins),
                (_CHECK_WINDOW, _check_window),
                (_CHECK_CHATS, _check_chats),
            )
            if name in names
        ]

    with ThreadPoolExecutor(max_workers=3) as executor:
        groups = [executor.submit(after_plugins)]
        if _CHECK_TESTS in names:
            groups.append(executor.submit(lambda: [_timed(_CHECK_TESTS, _check_tests, paths)]))

        if _CHECK_DATABASE in names:
            groups.append(executor.submit(lambda: [_timed(_CHECK_DATABASE, _check_database, paths)]))

        results = [check_result for group in groups for check_result in group.result()]

    recorded = _recorded_results(paths, version, commit) | {result.name: asdict(result) for result in results}
    # Results of changed files belong to no commit, so they are shown but not recorded.
    if is_clean and not _git(paths.worktree, "status", "--porcelain"):
        write_json(
            paths.report,
            {
                "version": version,
                "commit": commit,
                "checkedAt": datetime.now(timezone.utc).isoformat(),
                "results": recorded,
            },
        )
    else:
        print("the checkout has uncommitted changes, so these results do not count for 'ready'")

    for result in results:
        label = ("ok  " if result.is_passed else "FAIL")
        print(f"{label} {result.name}: {result.count} checked in {result.seconds:.0f} s. {result.detail}")

    return (0 if results and all(result.is_passed for result in results) else 1)


def ready(paths: UpdaterPaths) -> None:
    """Register the switch outside Paseo and start it. It waits by itself until no chat is working."""
    version = _require_prepared(paths)
    commit = _git(paths.worktree, "rev-parse", "HEAD")
    if _git(paths.worktree, "status", "--porcelain"):
        raise UpdateError("the prepared checkout has uncommitted changes")

    results = _recorded_results(paths, version, commit)
    missing_checks = [name for name in _CHECK_NAMES if not results.get(name, {}).get("is_passed")]
    if missing_checks:
        raise UpdateError(f"not passed on commit {commit[:10]}: {', '.join(missing_checks)}")

    _require_no_switch(paths)
    _require_no_automatic_updates()
    previous_version = json.loads((paths.work / "update.json").read_text(encoding="utf-8"))["previousVersion"]
    if _application_version(paths.application) != previous_version:
        raise UpdateError("the running Paseo has changed since it was prepared; run 'prepare' again")

    new_installer = _download(paths, version, f"Paseo-Setup-{version}-x64.exe")
    old_installer = _download(paths, previous_version, f"Paseo-Setup-{previous_version}-x64.exe")
    run_directory = paths.work / "runs" / datetime.now().strftime("%Y%m%d-%H%M%S")
    run_directory.mkdir(parents=True)
    plan = SwitchPlan(
        version=version,
        previous_version=previous_version,
        application_directory=str(paths.application),
        paseo_home=str(paths.paseo_home),
        backup_directory=str(run_directory / "paseo-home"),
        install_command=[str(new_installer), "--updated", "/S"],
        restore_command=[str(old_installer), "--updated", "/S"],
        # Started through the shell, so that Paseo does not belong to the task.
        start_command=["explorer.exe", str(paths.application / "Paseo.exe")],
        repository=str(paths.repository),
        worktree=str(paths.worktree),
        tested_commit=commit,
        built_files=_built_files(paths.worktree),
        python_command=[sys.executable],
        agent_id=_agent_id(paths),
        state_path=str(paths.state),
        cancel_path=str(paths.cancel),
        idle_seconds=_IDLE_SECONDS,
        deadline_seconds=_DEADLINE_SECONDS,
        environment={},
    )
    _require_space(paths, run_directory)
    plan_path = run_directory / "plan.json"
    write_json(plan_path, asdict(plan))
    script_path = run_directory / "switch_paseo.py"
    shutil.copy2(_TOOL_DIRECTORY / "switch_paseo.py", script_path)
    paths.cancel.unlink(missing_ok=True)
    _write_state(paths, PHASE_WAITING, version)
    try:
        _start_task(script_path, plan_path)
    except UpdateError as error:
        _write_state(paths, PHASE_FAILED, version, str(error))
        raise

    print(f"registered. Paseo is replaced once every chat is at rest; log: {run_directory / 'switch.log'}")


def cancel(paths: UpdaterPaths) -> None:
    """Ask a waiting switch to stop."""
    if _read_state(paths).get("phase") != PHASE_WAITING:
        raise UpdateError("no switch is waiting")

    write_json(paths.cancel, {"requestedAt": datetime.now(timezone.utc).isoformat()})
    print("asked the switch to stop; 'status' shows when it has")


def cleanup(paths: UpdaterPaths) -> None:
    """Remove the prepared copy and the task. The copy of the running home folder in runs/ is kept."""
    version = _require_prepared(paths)
    _require_no_switch(paths)
    _remove_task()
    _stop_daemon(paths, paths.prepared_home)
    _stop_daemon(paths, paths.work / "database-check" / "home")
    if paths.worktree.is_dir():
        # Git refuses when the checkout has changes that were not committed.
        built_files = _built_files(paths.worktree)
        for relative_path in built_files:
            (paths.worktree / relative_path).unlink()

        _git(paths.repository, "worktree", "remove", str(paths.worktree))

    branch = f"paseo-update/{version}"
    if _git(paths.repository, "branch", "--list", branch):
        # Git refuses to delete a branch whose commits are not merged.
        _git(paths.repository, "branch", "-d", branch)

    for directory in ("app", "home", "adf", "userdata", "download", "upstream", "database-check"):
        target_directory = paths.work / directory
        if target_directory.is_dir():
            _remove_tree(target_directory)

    paths.report.unlink(missing_ok=True)
    (paths.work / "update.json").unlink()
    print(f"removed the prepared copy of v{version}; kept: {paths.work / 'runs'}")


def _remove_tree(directory: Path) -> None:
    """Remove a folder with all it holds, such as the read-only files of a Git repository."""

    def remove_read_only(operation: Callable[[str], None], failed_path: str, _error: BaseException) -> None:
        os.chmod(failed_path, stat.S_IWRITE)
        operation(failed_path)

    # Long paths below node_modules are beyond what the usual form of a path can name.
    shutil.rmtree(f"\\\\?\\{directory.resolve()}", onexc=remove_read_only)


def _prepare_worktree(paths: UpdaterPaths, version: str) -> None:
    """Create the checkout in which the framework is adapted, with the files version control leaves out."""
    if paths.worktree.is_dir():
        return

    branch = f"paseo-update/{version}"
    # A branch that an earlier attempt left behind is taken up again.
    branch_arguments = ([branch] if _git(paths.repository, "branch", "--list", branch) else ["-b", branch, "HEAD"])
    if len(branch_arguments) == 1:
        _git(paths.repository, "worktree", "add", str(paths.worktree), branch)
    else:
        _git(paths.repository, "worktree", "add", "-b", branch, str(paths.worktree), "HEAD")

    for relative_path in _built_files(paths.repository):
        target_path = paths.worktree / relative_path
        target_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(paths.repository / relative_path, target_path)


def _prepare_homes(paths: UpdaterPaths) -> None:
    """Create the home folder of the new daemon and the framework data area it is given."""
    running_config = json.loads((paths.paseo_home / "config.json").read_text(encoding="utf-8"))
    config_path = paths.prepared_home / "config.json"
    if not config_path.is_file():
        write_json(
            config_path,
            {
                "version": running_config.get("version", 1),
                "daemon": {
                    "listen": f"127.0.0.1:{_free_port()}",
                    "mcp": {"injectIntoAgents": False},
                    "relay": {"enabled": False},
                },
                "pluginsEnabled": True,
                "agents": {"providers": running_config.get("agents", {}).get("providers", {})},
            },
        )

    plugin_ids = [
        plugin_id for plugin_id in running_config.get("plugins", {})
        if (paths.adf_home / "dist" / "paseo" / "plugins" / plugin_id).is_dir()
    ]
    # paseo-updater is needed for the check of the notice even where the person does not use it yet.
    write_json(
        paths.prepared_adf_home / "config" / "deploy.json",
        {
            "harnesses": [],
            "packs": [],
            "skills": [],
            "commands": {"paseo": [str(_paseo_command(paths.prepared_application))]},
            "environments": {"paseo": {"plugins": sorted({*plugin_ids, "paseo-updater"})}},
        },
    )
    write_json(
        paths.prepared_adf_home / "config" / "paseo-updater.json",
        {"repository": str(paths.worktree), "isRehearsal": True, "rehearsedOffer": _REHEARSED_VERSION},
    )
    # By default the application would download an update and run its installer on leaving. The installer
    # replaces the running Paseo, whichever copy started it.
    write_json(
        paths.work / "userdata" / "desktop-settings.json",
        {"version": 1, "settings": {"updates": {"mode": "notify"}}},
    )


def _check_tests(paths: UpdaterPaths) -> tuple[int, int, str]:
    """Run every test of the prepared checkout."""
    environment = {name: value for name, value in os.environ.items() if not name.startswith("PASEO_")}
    command_line = [sys.executable, "tests/run_all.py", "--jobs", str(_TEST_JOBS)]
    exit_code, output = _execute(command_line, environment, paths.worktree)
    (paths.work / "tests.log").write_text(output, encoding="utf-8")
    summary = re.search(r"^Summary: .*?(\d+) test case\(s\) ran.*$", output, flags=re.MULTILINE)
    if summary is None:
        return 0, 1, f"the tests did not run to their end ({paths.work / 'tests.log'})"

    return int(summary.group(1)), (0 if exit_code == 0 else 1), f"{summary.group()} ({paths.work / 'tests.log'})"


def _check_plugins(paths: UpdaterPaths) -> tuple[int, int, str]:
    """Deploy the prepared checkout to the new daemon, which type-checks and loads every plugin."""
    _start_daemon(paths, paths.prepared_home)
    exit_code, output = _execute(
        [sys.executable, "deploy/adf_deploy.py", "apply"], _deploy_environment(paths), paths.worktree
    )
    (paths.work / "deploy.log").write_text(output, encoding="utf-8")
    if exit_code != 0:
        return 0, 1, f"the deploy failed ({paths.work / 'deploy.log'}):\n{output[-3000:]}"

    config_path = paths.prepared_adf_home / "config" / "deploy.json"
    expected_plugins = set(json.loads(config_path.read_text(encoding="utf-8"))["environments"]["paseo"]["plugins"])
    _exit_code, listing = _paseo(paths, paths.prepared_home, "plugin", "ls", "--json")
    statuses = {plugin["id"]: plugin for plugin in parse_json(listing) or []}
    problems = [
        f"{plugin_id}: {statuses.get(plugin_id, {}).get('error') or statuses.get(plugin_id, {}).get('status')}"
        for plugin_id in sorted(expected_plugins)
        if statuses.get(plugin_id, {}).get("status") != "running"
    ]
    return len(expected_plugins), len(problems), "; ".join(problems) or "every plugin is running"


def _check_window(paths: UpdaterPaths) -> tuple[int, int, str]:
    """Open the new desktop application and start an update from both notices."""
    # Windows has a single shortcut for all copies of the application, and a copy may claim it.
    shortcut_path = Path(os.environ["APPDATA"]) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Paseo.lnk"
    shortcut = (shortcut_path.read_bytes() if shortcut_path.is_file() else None)
    environment = _daemon_environment(paths, paths.prepared_home) | {
        "PASEO_ELECTRON_USER_DATA_DIR": str(paths.work / "userdata"),
    }
    _exit_code, output = _execute(
        [
            "node",
            str(paths.worktree / _TOOL_PATH / "ui_check.mjs"),
            str(paths.prepared_application / "Paseo.exe"),
            str(paths.prepared_adf_home / "state" / "paseo" / "paseo-updater" / "state.json"),
            str(paths.prepared_adf_home / "config" / "paseo-updater.json"),
        ],
        environment,
        paths.worktree,
    )
    if shortcut is not None and shortcut_path.read_bytes() != shortcut:
        shortcut_path.write_bytes(shortcut)

    results = parse_json(output) or []
    problems = [f"{result['name']}: {result['detail']}" for result in results if not result["isPassed"]]
    if not results:
        return 0, 1, f"the check printed no results:\n{output[-2000:]}"

    return len(results), len(problems), "; ".join(problems) or "the window draws and both notices start a chat"


def _check_chats(paths: UpdaterPaths) -> tuple[int, int, str]:
    """Let each provider in use answer a short message through the new daemon."""
    # A provider that the person uses and the new daemon lacks is a failure, not something to skip.
    providers = sorted(
        provider["provider"]
        for provider in _running_providers(paths)
        if provider.get("available")
    )
    if not providers:
        return 0, 1, "the running Paseo named no provider that is in use"

    chat_directory = paths.work / "chat"
    chat_directory.mkdir(exist_ok=True)
    with ThreadPoolExecutor(max_workers=len(providers)) as executor:
        answers = list(executor.map(lambda provider: _chat_answer(paths, provider, chat_directory), providers))

    problems = [f"{provider}: {answer[-500:]}" for provider, answer in zip(providers, answers) if answer]
    return len(providers), len(problems), "; ".join(problems) or f"answered: {', '.join(providers)}"


def _running_providers(paths: UpdaterPaths) -> list[dict[str, Any]]:
    """Return the providers of the running Paseo. Its answer lacks them while the computer is busy."""
    for attempt in range(_STATUS_ATTEMPTS):
        if attempt > 0:
            time.sleep(2)

        _exit_code, running_status = _running_paseo(paths, "daemon", "status", "--json")
        providers = (parse_json(running_status) or {}).get("providers")
        if providers:
            return providers

    return []


def _chat_answer(paths: UpdaterPaths, provider: str, chat_directory: Path) -> str:
    """Return an empty text when the provider answers as asked, else what was seen instead."""
    _exit_code, output = _paseo(
        paths, paths.prepared_home,
        "run", "--provider", provider, "--cwd", str(chat_directory), "--title", "Update check",
        "--wait-timeout", "3m", "--json",
        f"Reply with the two parts joined by a hyphen and nothing else: {_CHAT_REPLY[:12]} {_CHAT_REPLY[13:]}",
    )
    started_chat = parse_json(output)
    agent_id = (started_chat.get("agentId") or started_chat.get("id") if isinstance(started_chat, dict) else None)
    if agent_id is None:
        return f"no chat was created: {output}"

    _exit_code, timeline = _paseo(paths, paths.prepared_home, "logs", str(agent_id), "--filter", "text")
    return ("" if _CHAT_REPLY in timeline else f"unexpected answer: {timeline}")


def _check_database(paths: UpdaterPaths) -> tuple[int, int, str]:
    """Start the new version on a copy of the running database and compare what it lists.

    The copy has no plugins and no providers, so nothing in it can resume a chat or send anything. Chats
    of the providers that plugins add are not listed without them, and are left out of the comparison.
    """
    check_directory = paths.work / "database-check"
    home_directory = check_directory / "home"
    _stop_daemon(paths, home_directory)
    if check_directory.is_dir():
        shutil.rmtree(check_directory)

    home_directory.mkdir(parents=True)
    _copy_database(paths.paseo_home / "paseo.db", home_directory / "paseo.db")
    for relative_path in ("projects", "server-id"):
        source_path = paths.paseo_home / relative_path
        if source_path.is_dir():
            shutil.copytree(source_path, home_directory / relative_path)
        elif source_path.is_file():
            shutil.copy2(source_path, home_directory / relative_path)

    provider_ids = json.loads((paths.paseo_home / "config.json").read_text(encoding="utf-8")).get("agents", {})
    write_json(
        home_directory / "config.json",
        {
            "version": 1,
            "daemon": {
                "listen": f"127.0.0.1:{_free_port()}",
                "mcp": {"injectIntoAgents": False},
                "relay": {"enabled": False},
            },
            "pluginsEnabled": False,
            "agents": {"providers": {name: {"enabled": False} for name in provider_ids.get("providers", {})}},
        },
    )
    list_arguments = ("ls", "-g", "-a", "--background", "--json")
    _exit_code, running_listing = _running_paseo(paths, *list_arguments)
    plugin_providers = {
        json.loads(path.read_text(encoding="utf-8")).get("customProviderId")
        for path in _TOOL_DIRECTORY.parent.glob("patches/*/patch.json")
    }
    running_chats = parse_json(running_listing) or []
    expected_agents = {
        chat["id"] for chat in running_chats if chat["provider"].split("/")[0] not in plugin_providers
    }
    try:
        _start_daemon(paths, home_directory)
        _exit_code, listing = _paseo(paths, home_directory, *list_arguments)
        listed_agents = {chat["id"] for chat in parse_json(listing) or []}
    finally:
        _stop_daemon(paths, home_directory)

    missing_agents = expected_agents - listed_agents
    shutil.rmtree(check_directory)
    left_out_count = len(running_chats) - len(expected_agents)
    detail = f"{left_out_count} chats of plugin providers left out; " + (
        f"missing: {', '.join(sorted(missing_agents)[:10])}" if missing_agents else "every other chat is listed"
    )
    return len(expected_agents), len(missing_agents), detail


def _copy_database(source_path: Path, target_path: Path) -> None:
    """Copy a database that is in use, in the state of one moment."""
    with (
        closing(sqlite3.connect(f"{source_path.as_uri()}?mode=ro", uri=True)) as source,
        closing(sqlite3.connect(target_path)) as target,
    ):
        source.backup(target)


def _timed(name: str, operation: Callable[[UpdaterPaths], tuple[int, int, str]], paths: UpdaterPaths) -> CheckResult:
    """Run one check. A check that breaks down has failed; the others still run."""
    print(f"checking {name} ...", flush=True)
    started_at = time.monotonic()
    try:
        count, problem_count, detail = operation(paths)
    # Whatever breaks a check is its result: the report must not lack it.
    except Exception as error:
        count, problem_count, detail = 0, 1, f"{type(error).__name__}: {error}"

    return CheckResult(name, count > 0 and problem_count == 0, count, detail, time.monotonic() - started_at)


def _recorded_results(paths: UpdaterPaths, version: str, commit: str) -> dict[str, Any]:
    """Return the recorded results, as far as they belong to this version and commit."""
    if not paths.report.is_file():
        return {}

    report = json.loads(paths.report.read_text(encoding="utf-8"))
    is_current = report.get("version") == version and report.get("commit") == commit
    return (report["results"] if is_current else {})


def _start_task(script_path: Path, plan_path: Path) -> None:
    """Have the task scheduler start the switch, so that it outlives Paseo."""
    # The windowless interpreter keeps a console from appearing.
    interpreter = Path(sys.executable).with_name("pythonw.exe")
    values = {
        "ADF_TASK_NAME": _TASK_NAME,
        "ADF_TASK_PROGRAM": str(interpreter if interpreter.is_file() else sys.executable),
        "ADF_TASK_ARGUMENTS": f'"{script_path}" "{plan_path}"',
    }
    script = (
        "$ErrorActionPreference = 'Stop'; "
        "$action = New-ScheduledTaskAction -Execute $env:ADF_TASK_PROGRAM -Argument $env:ADF_TASK_ARGUMENTS; "
        "$principal = New-ScheduledTaskPrincipal -UserId \"$env:USERDOMAIN\\$env:USERNAME\" "
        "-LogonType Interactive -RunLevel Limited; "
        "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries "
        "-ExecutionTimeLimit (New-TimeSpan -Days 2); "
        "Register-ScheduledTask -TaskName $env:ADF_TASK_NAME -Action $action -Principal $principal "
        "-Settings $settings -Force | Out-Null; "
        "Start-ScheduledTask -TaskName $env:ADF_TASK_NAME"
    )
    exit_code, output = _execute(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], dict(os.environ) | values
    )
    if exit_code != 0:
        raise UpdateError(f"the scheduled task was not started: {output.strip()}")


def _remove_task() -> None:
    """Remove the scheduled task of a switch that has ended, if there is one."""
    exit_code, output = _execute(
        [
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
            # A query that finds nothing would otherwise end PowerShell with an error code.
            f"$task = Get-ScheduledTask -TaskName '{_TASK_NAME}' -ErrorAction SilentlyContinue; "
            "if ($task) { $task | Unregister-ScheduledTask -Confirm:$false -ErrorAction Stop }; exit 0",
        ],
        dict(os.environ),
    )
    if exit_code != 0:
        raise UpdateError(f"the scheduled task was not removed: {output.strip()}")


def _require_no_switch(paths: UpdaterPaths) -> None:
    """Raise while the task of an earlier `ready` still runs."""
    _exit_code, output = _execute(
        [
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
            f"(Get-ScheduledTask -TaskName '{_TASK_NAME}' -ErrorAction SilentlyContinue).State",
        ],
        dict(os.environ),
    )
    if output.strip() == "Running":
        raise UpdateError(f"a switch is under way ({_read_state(paths).get('phase')})")


def _require_no_automatic_updates() -> None:
    """Raise when Paseo installs updates by itself, which would skip the checks and disturb the switch."""
    settings_path = Path(os.environ["APPDATA"]) / "Paseo" / "desktop-settings.json"
    settings = (json.loads(settings_path.read_text(encoding="utf-8")) if settings_path.is_file() else {})
    mode = settings.get("settings", {}).get("updates", {}).get("mode", "automatic")
    if mode not in _ALLOWED_UPDATE_MODES:
        raise UpdateError(
            f"Paseo's update setting is '{mode}', so it installs new versions on leaving, without any check; "
            "choose another one in Paseo's settings first"
        )


def _require_space(paths: UpdaterPaths, run_directory: Path) -> None:
    """Raise unless the home folder can be copied, and copied back, with room to spare."""
    home_bytes = sum(file_path.stat().st_size for file_path in paths.paseo_home.rglob("*") if file_path.is_file())
    for directory in (run_directory, paths.paseo_home):
        if shutil.disk_usage(directory).free < home_bytes + _SPARE_BYTES:
            raise UpdateError(f"not enough free space on the drive of {directory}")


def _download(paths: UpdaterPaths, version: str, file_name: str) -> Path:
    """Return a file of a release, downloaded when it is not there yet, after comparing its checksum."""
    target_path = paths.downloads / version / file_name
    target_path.parent.mkdir(parents=True, exist_ok=True)
    checksum_path = target_path.with_name(_CHECKSUM_FILE)
    for file_path in (checksum_path, target_path):
        if not file_path.is_file():
            pending_path = file_path.with_name(f"{file_path.name}.{file_name}.pending")
            with (
                urllib.request.urlopen(f"{_RELEASE_URL}/v{version}/{file_path.name}", timeout=60) as response,
                pending_path.open("wb") as pending_file,
            ):
                shutil.copyfileobj(response, pending_file, 1024 * 1024)

            os.replace(pending_path, file_path)

    checksums = {
        name.lstrip("*"): checksum
        for checksum, name in (
            line.split(maxsplit=1) for line in checksum_path.read_text(encoding="utf-8").splitlines() if line
        )
    }
    with target_path.open("rb") as downloaded_file:
        actual_checksum = hashlib.file_digest(downloaded_file, "sha256").hexdigest()

    if checksums.get(file_name, "").lower() != actual_checksum:
        raise UpdateError(f"{target_path} does not have the published checksum")

    return target_path


def _start_daemon(paths: UpdaterPaths, home_directory: Path) -> None:
    """Start the new version's daemon on a prepared home folder, unless it runs."""
    _exit_code, output = _paseo(paths, home_directory, "daemon", "status", "--json")
    if (parse_json(output) or {}).get("connectedDaemon") == "reachable":
        return

    exit_code, output = _paseo(paths, home_directory, "daemon", "start")
    if exit_code != 0:
        raise UpdateError(f"the prepared daemon did not start: {output}")

    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        _exit_code, output = _paseo(paths, home_directory, "daemon", "status", "--json")
        if (parse_json(output) or {}).get("connectedDaemon") == "reachable":
            return

        time.sleep(1)

    raise UpdateError("the prepared daemon did not answer")


def _stop_daemon(paths: UpdaterPaths, home_directory: Path) -> None:
    """Stop the daemon of a prepared home folder, if there is one."""
    if home_directory.is_dir() and _paseo_command(paths.prepared_application).is_file():
        _paseo(paths, home_directory, "daemon", "stop", "--force")


def _paseo(paths: UpdaterPaths, home_directory: Path, *arguments: str) -> tuple[int, str]:
    """Run a command of the new version on one of the prepared home folders, never on the running one."""
    if home_directory.resolve() == paths.paseo_home:
        raise UpdateError("the prepared version must not touch the running home folder")

    return _execute(
        [str(_paseo_command(paths.prepared_application)), *arguments, "--home", str(home_directory)],
        _daemon_environment(paths, home_directory),
    )


def _running_paseo(paths: UpdaterPaths, *arguments: str) -> tuple[int, str]:
    """Run a command that only reads on the running Paseo."""
    return _execute(
        [str(_paseo_command(paths.application)), *arguments, "--home", str(paths.paseo_home)], _clean_environment()
    )


def _clean_environment() -> dict[str, str]:
    """Return this process's environment without what the Paseo chat it runs in has added."""
    return {name: value for name, value in os.environ.items() if not name.upper().startswith("PASEO_")}


def _daemon_environment(paths: UpdaterPaths, home_directory: Path) -> dict[str, str]:
    """Return the environment of the prepared Paseo. The providers keep their own homes, to be signed in."""
    return _clean_environment() | {"PASEO_HOME": str(home_directory), "ADF_HOME": str(paths.prepared_adf_home)}


def _deploy_environment(paths: UpdaterPaths) -> dict[str, str]:
    """Return the environment of the isolated deploy, in which no home folder is the person's own."""
    other_homes = {
        "CLAUDE_CONFIG_DIR": "claude",
        "CODEX_HOME": "codex",
        "ADF_ANTIGRAVITY_HOME": "antigravity",
        "COPILOT_HOME": "copilot",
        "ADF_MUSE_HOME": "muse",
        "ADF_VSCODE_USER_DIRECTORY": "vscode",
    }
    return _daemon_environment(paths, paths.prepared_home) | {
        name: str(paths.prepared_adf_home / "homes" / directory) for name, directory in other_homes.items()
    }


def _paseo_command(application: Path) -> Path:
    """Return the command line program of an unpacked or installed Paseo."""
    return application / "resources" / "bin" / "paseo.cmd"


def _application_version(application: Path) -> str:
    """Return the version of an installed Paseo."""
    exit_code, output = _execute([str(_paseo_command(application)), "--version"], _clean_environment())
    version_match = _VERSION_PATTERN.search(output)
    if exit_code != 0 or version_match is None:
        raise UpdateError(f"the version of {application} could not be read: {output}")

    return version_match.group()


def _prepared_version(paths: UpdaterPaths) -> str | None:
    """Return the version that is prepared, or None."""
    update_path = paths.work / "update.json"
    return (json.loads(update_path.read_text(encoding="utf-8"))["version"] if update_path.is_file() else None)


def _require_prepared(paths: UpdaterPaths) -> str:
    """Return the version that is prepared, and raise when there is none."""
    version = _prepared_version(paths)
    if version is None:
        raise UpdateError("nothing is prepared; run 'prepare <version>' first")

    return version


def _built_files(checkout: Path) -> list[str]:
    """Return the built files a checkout holds, relative to it."""
    return sorted(
        file_path.relative_to(checkout).as_posix()
        for pattern in _BUILT_FILE_PATTERNS
        for file_path in checkout.glob(pattern)
    )


def _read_state(paths: UpdaterPaths) -> dict[str, Any]:
    """Return the tracked state, empty when there is none."""
    return (json.loads(paths.state.read_text(encoding="utf-8")) if paths.state.is_file() else {})


def _agent_id(paths: UpdaterPaths) -> str | None:
    """Return the chat to report to: the one that runs this command, else the one the plugin started."""
    return os.environ.get("PASEO_AGENT_ID") or _read_state(paths).get("agentId")


def _write_state(paths: UpdaterPaths, phase: str, version: str, message: str = "") -> None:
    """Write how far the update has come, for the Paseo plugin to show."""
    write_json(
        paths.state,
        {
            "phase": phase,
            "version": version,
            "agentId": _agent_id(paths),
            "message": message,
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        },
    )


def _free_port() -> int:
    """Return a TCP port nothing listens on."""
    with socket.socket() as probe_socket:
        probe_socket.bind(("127.0.0.1", 0))
        return probe_socket.getsockname()[1]


def _git(checkout: Path, *git_arguments: str) -> str:
    """Run git in a checkout, raise when it fails, and return what it printed."""
    exit_code, output = _execute(["git", "-C", str(checkout), *git_arguments], dict(os.environ))
    if exit_code != 0:
        raise UpdateError(f"git {' '.join(git_arguments)} failed: {output.strip()}")

    return output.strip()


def _execute(
    command_line: list[str],
    environment: dict[str, str],
    working_directory: Path | None = None,
) -> tuple[int, str]:
    """Run a command and return its exit code and output."""
    completed_process = subprocess.run(
        command_line,
        env=environment,
        cwd=working_directory,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    return completed_process.returncode, completed_process.stdout.decode("utf-8", errors="replace")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
