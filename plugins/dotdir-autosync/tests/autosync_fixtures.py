"""Shared fixtures of the tests of the dotdir-autosync pack: an isolated environment and throwaway repositories.

Every test runs with the user data area, the git configuration outside the repository, and the
coordinator's launcher pointed away from the machine's own: nothing a test does reaches the real
home, the real user data area, or a session coordinator that is running.

Importing this module puts the pack's scripts on the import path, so a test module imports it before
any script.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final
from unittest import mock

# Scripts of the pack under test.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

from sync_settings import SyncTarget  # noqa: E402

# Name of the repository folder the tests keep. The default commit message is made from it.
REPOSITORY_NAME: Final = "dotdir"

# Branch every test repository and its remote use.
BRANCH_NAME: Final = "main"

# Bytes in a megabyte.
BYTES_PER_MEGABYTE: Final = 1024 * 1024

# Largest newly added file a test target commits, unless a test says otherwise.
DEFAULT_MAXIMUM_FILE_BYTES: Final = 50 * BYTES_PER_MEGABYTE

# Variables that would point git or the scripts at something outside the test, removed from every test.
_REMOVED_VARIABLES: Final = ("ADF_LAUNCHER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES")

# Identity and signing settings written into every test repository.
_LOCAL_SETTINGS: Final = (
    ("user.name", "Tester"),
    ("user.email", "tester@example.com"),
    ("commit.gpgsign", "false"),
)


def fake_github_token() -> str:
    """Return a value shaped like a code host's token, built at run time so no scanner finds it in the source."""
    return "gh" + "p_" + "a" * 36


def run_git(directory: Path, *git_arguments: str) -> str:
    """Run git in the given folder, fail the test when it fails, and return what it printed."""
    completed_process = subprocess.run(
        ["git", "-C", str(directory), *git_arguments],
        capture_output=True,
        check=False,
    )
    if completed_process.returncode != 0:
        command_text = " ".join(git_arguments)
        error_text = completed_process.stderr.decode("utf-8", "replace")
        raise AssertionError(f"git {command_text} failed ({completed_process.returncode}): {error_text}")

    return completed_process.stdout.decode("utf-8", "replace")


def initialize_repository(work_tree: Path) -> ScratchRepository:
    """Create an empty repository on the test branch, with the test identity and no signing."""
    work_tree.mkdir(parents=True, exist_ok=True)
    run_git(work_tree, "init", "--quiet", f"--initial-branch={BRANCH_NAME}")
    for setting_name, setting_value in _LOCAL_SETTINGS:
        run_git(work_tree, "config", setting_name, setting_value)

    return ScratchRepository(work_tree=work_tree, remote=None)


def create_nested_repository(parent_repository: ScratchRepository, name: str, file_content: str) -> None:
    """Create a repository with one commit inside the given one's working tree."""
    nested_repository = initialize_repository(parent_repository.work_tree / name)
    nested_repository.write("notes.txt", file_content)
    nested_repository.commit_all("Nested commit")


@dataclass(frozen=True)
class ScratchRepository:
    """A throwaway repository, and the bare repository it pushes to when it has one."""

    # Top of the working tree.
    work_tree: Path

    # The bare repository the branch's upstream is in, or None when there is no remote.
    remote: Path | None

    def git(self, *git_arguments: str) -> str:
        """Run git in the working tree and return what it printed."""
        return run_git(self.work_tree, *git_arguments)

    def write(self, relative_path: str, content: str | bytes) -> Path:
        """Write a file of the working tree, creating its folders, and return its path."""
        file_path = self.work_tree / relative_path
        file_path.parent.mkdir(parents=True, exist_ok=True)
        content_bytes = (content.encode("utf-8") if isinstance(content, str) else content)
        file_path.write_bytes(content_bytes)
        return file_path

    def commit_all(self, message: str) -> None:
        """Stage everything and commit it by hand, without any guard."""
        self.git("add", "-A")
        self.git("commit", "--quiet", "--message", message)

    def commit_count(self) -> int:
        """Return how many commits the branch has."""
        return int(self.git("rev-list", "--count", "HEAD").strip())

    def head(self) -> str:
        """Return the identifier of the branch's newest commit."""
        return self.git("rev-parse", "HEAD").strip()

    def remote_head(self) -> str:
        """Return the identifier of the newest commit of the branch in the remote."""
        assert self.remote is not None
        return run_git(self.remote, "rev-parse", BRANCH_NAME).strip()

    def remote_subject(self) -> str:
        """Return the first line of the message of the remote's newest commit."""
        assert self.remote is not None
        return run_git(self.remote, "log", "-1", "--format=%s", BRANCH_NAME).strip()

    def staged_names(self) -> list[str]:
        """Return the paths the real index holds that differ from the last commit."""
        return self.git("diff", "--cached", "--name-only").splitlines()

    def tracked_names(self) -> list[str]:
        """Return every path the last commit holds."""
        return self.git("ls-tree", "-r", "--name-only", "HEAD").splitlines()


class IsolatedTestCase(unittest.TestCase):
    """A test with a scratch folder, an empty user data area, and git settings of its own."""

    def setUp(self) -> None:
        """Create the scratch folder and point the environment into it until the test ends."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Scratch folder everything of the test lives in, with its long name.
        self.scratch_directory = Path(temporary_directory.name).resolve()

        # User data area the settings and the log of the sync are kept in.
        self.user_data_directory = self.scratch_directory / "user-data"

        # Folder that stands in for the home directory.
        self.home_directory = self.scratch_directory / "home"
        self.home_directory.mkdir()

        global_settings = self.scratch_directory / "gitconfig"
        global_settings.write_text("", encoding="utf-8")
        environment_patch = mock.patch.dict(
            os.environ,
            {
                "ADF_HOME": str(self.user_data_directory),
                "GIT_CONFIG_GLOBAL": str(global_settings),
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_TERMINAL_PROMPT": "0",
                "HOME": str(self.home_directory),
                "USERPROFILE": str(self.home_directory),
            },
        )
        environment_patch.start()
        self.addCleanup(environment_patch.stop)
        for variable_name in _REMOVED_VARIABLES:
            os.environ.pop(variable_name, None)

    def create_repository(self, name: str = REPOSITORY_NAME, has_remote: bool = True) -> ScratchRepository:
        """Create a repository with one commit, and, when asked, a bare remote its branch tracks."""
        work_tree = self.scratch_directory / name
        scratch_repository = initialize_repository(work_tree)
        scratch_repository.write("README.md", "Settings kept in git.\n")
        scratch_repository.commit_all("Initial commit")
        if not has_remote:
            return scratch_repository

        remote = self.scratch_directory / f"{name}-remote.git"
        run_git(self.scratch_directory, "init", "--quiet", "--bare", f"--initial-branch={BRANCH_NAME}", str(remote))
        scratch_repository.git("remote", "add", "origin", str(remote))
        scratch_repository.git("push", "--quiet", "--set-upstream", "origin", BRANCH_NAME)
        return ScratchRepository(work_tree=work_tree, remote=remote)

    def write_settings(self, repositories: list[dict[str, Any]]) -> None:
        """Write the person's settings with the given repository entries."""
        settings_file = self.user_data_directory / "config" / "dotdir-autosync.json"
        settings_file.parent.mkdir(parents=True, exist_ok=True)
        settings_file.write_text(json.dumps({"repositories": repositories}), encoding="utf-8")

    def read_log(self) -> str:
        """Return the sync's log, or an empty text when nothing was logged."""
        log_file = self.user_data_directory / "state" / "dotdir-autosync" / "autosync.log"
        return (log_file.read_text(encoding="utf-8") if log_file.is_file() else "")


def make_target(
    repository_path: Path,
    is_pushed: bool = True,
    message: str = f"Auto-sync {REPOSITORY_NAME}",
    maximum_file_bytes: int = DEFAULT_MAXIMUM_FILE_BYTES,
) -> SyncTarget:
    """Return a target for the given repository."""
    return SyncTarget(
        path=repository_path,
        is_pushed=is_pushed,
        message=message,
        maximum_file_bytes=maximum_file_bytes,
    )
