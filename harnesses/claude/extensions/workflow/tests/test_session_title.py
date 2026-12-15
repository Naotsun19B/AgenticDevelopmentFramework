"""The session title hook names sessions after the item a workflow command works on.

The hook recognises the `/workflow:` command and leaves the title itself to the
pack's `work_item_title.py`, whose own tests cover which arguments give which
title. These tests check what the hook adds: the command recognition, the
output Claude Code reads, and that it no longer renames the Paseo agent.

The hook finds the pack script where the generated plugin puts it, in
`scripts/` beside `hooks/`. Each test therefore lays out that part of the
plugin in a temporary directory, from the hook and the pack script in this
repository, and runs the hook as Claude Code does: a subprocess that receives
the hook input on stdin and answers on stdout.

Run from the repository root:

    python -m unittest discover -s harnesses/claude/extensions/workflow/tests
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Final

# The repository root, five levels above this tests directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parents[5]

# The hook under test, in the extension's hooks directory beside this tests directory.
HOOK_SOURCE_PATH: Final = Path(__file__).resolve().parent.parent / "hooks" / "session_title.py"

# The pack's title script and its sibling dependencies.
PACK_SCRIPTS_DIRECTORY: Final = REPOSITORY_ROOT / "plugins" / "workflow" / "scripts"

# How long a test waits for a Paseo CLI the hook must not start, in seconds.
PASEO_WAIT_SECONDS: Final = 2.0

# Prompts with a workflow command that names an item, each with the title the hook must set.
TITLED_PROMPTS: Final = (
    ("/workflow:decide D-034", "D-034"),
    ("  /workflow:make-report B-015-EffectBadge\n", "B-015"),
    ("/workflow:discuss-draft B-078 / B-082", "B-078 / B-082"),
    ("/workflow:implement C:\\Projects\\Sample B-015-EffectBadgeUnification", "B-015"),
)

# Prompts the hook leaves alone: no workflow command at its head, or one that names no item.
UNTITLED_PROMPTS: Final = (
    "/workflow:discuss-draft make the export faster",
    "/workflow:status B-012",
    "/workflow:decide",
    "please run /workflow:decide D-034",
    "/workflow:decideD-034",
    "$workflow:decide D-034",
    "/git-workflow:commit B-012",
    "",
)


def hook_environment(extra_variables: dict[str, str] | None = None) -> dict[str, str]:
    """Return the current environment without Paseo variables, plus the given ones."""
    environment = {name: value for name, value in os.environ.items() if not name.startswith("PASEO_")}
    environment.update(extra_variables or {})
    return environment


class SessionTitleHookTestCase(unittest.TestCase):
    """Lays out the hook and the pack script as the generated plugin does, and runs the hook."""

    def setUp(self) -> None:
        """Copy the hook and the pack script into a temporary plugin directory."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory for the plugin layout and the files a test needs.
        self.work_directory = Path(temporary_directory.name).resolve()

        # Root of the plugin layout, holding hooks/ and scripts/.
        self.plugin_root = self.work_directory / "plugin"

        # The copy of the hook that the tests run.
        self.hook_path = self.plugin_root / "hooks" / "session_title.py"

        self.hook_path.parent.mkdir(parents=True)
        shutil.copyfile(HOOK_SOURCE_PATH, self.hook_path)

        scripts_directory = self.plugin_root / "scripts"
        scripts_directory.mkdir()
        for script_name in ("work_item_title.py", "workflow_paths.py"):
            shutil.copyfile(PACK_SCRIPTS_DIRECTORY / script_name, scripts_directory / script_name)

    def run_hook_raw(self, raw_input: bytes, extra_variables: dict[str, str] | None = None) -> bytes:
        """Run the hook with raw stdin and return its stdout."""
        completed_process = subprocess.run(
            [sys.executable, str(self.hook_path)],
            input=raw_input,
            capture_output=True,
            env=hook_environment(extra_variables),
            check=True,
        )
        return completed_process.stdout

    def run_hook(
        self,
        prompt: str,
        cwd: Path | None = None,
        extra_variables: dict[str, str] | None = None,
    ) -> str | None:
        """Run the hook for a prompt and return the session title it set, if any."""
        hook_input: dict[str, object] = {"hook_event_name": "UserPromptSubmit", "prompt": prompt}
        if cwd is not None:
            hook_input["cwd"] = str(cwd)

        output = self.run_hook_raw(json.dumps(hook_input).encode("utf-8"), extra_variables).decode("utf-8").strip()
        if not output:
            return None

        hook_output = json.loads(output)
        self.assertEqual(set(hook_output), {"hookSpecificOutput"})
        self.assertEqual(hook_output["hookSpecificOutput"]["hookEventName"], "UserPromptSubmit")
        return hook_output["hookSpecificOutput"]["sessionTitle"]


class TitleTests(SessionTitleHookTestCase):
    """The title the hook sets for a prompt."""

    def test_workflow_command_sets_the_title_the_pack_script_gives(self) -> None:
        """A `/workflow:` command at the head of the prompt is titled by the pack script."""
        for prompt, expected_title in TITLED_PROMPTS:
            with self.subTest(prompt=prompt):
                self.assertEqual(self.run_hook(prompt), expected_title)

    def test_session_directory_reaches_the_pack_script(self) -> None:
        """The cwd of the hook input lets the pack script find a feature directory."""
        (self.work_directory / ".ai-work" / "Features" / "ExportPanel").mkdir(parents=True)

        self.assertEqual(self.run_hook("/workflow:plan-tasks ExportPanel", cwd=self.work_directory), "ExportPanel")

    def test_title_is_kept_when_nothing_names_an_item(self) -> None:
        """Other commands, other notations and commands without an item leave the session name alone."""
        for prompt in UNTITLED_PROMPTS:
            with self.subTest(prompt=prompt):
                self.assertIsNone(self.run_hook(prompt, cwd=self.work_directory))

    def test_unreadable_input_is_ignored(self) -> None:
        """Input that is not a JSON object produces no output and no error."""
        for raw_input in (b"not json", b"[1, 2]", b'{"prompt": 3}'):
            with self.subTest(raw_input=raw_input):
                self.assertEqual(self.run_hook_raw(raw_input), b"")

    def test_missing_pack_script_leaves_the_title_alone(self) -> None:
        """Without the pack script beside the hook, the hook prints nothing and does not fail."""
        (self.plugin_root / "scripts" / "work_item_title.py").unlink()

        self.assertIsNone(self.run_hook("/workflow:decide D-034"))


class PaseoTests(SessionTitleHookTestCase):
    """The hook leaves the Paseo agent's name to Paseo."""

    @unittest.skipIf(sys.platform != "win32", "the fake Paseo CLI is a .cmd script")
    def test_paseo_cli_is_not_started(self) -> None:
        """Even inside Paseo, the hook only sets the session title and starts no Paseo CLI."""
        trace_path = self.work_directory / "paseo-arguments.txt"
        fake_cli_path = self.work_directory / "paseo.cmd"
        fake_cli_path.write_text(f'@echo %*> "{trace_path}"\r\n', encoding="utf-8")
        paseo_variables = {"PASEO_CLI": str(fake_cli_path), "PASEO_AGENT_ID": "agent-1234"}

        self.assertEqual(self.run_hook("/workflow:decide D-034", extra_variables=paseo_variables), "D-034")

        deadline = time.monotonic() + PASEO_WAIT_SECONDS
        while not trace_path.exists() and time.monotonic() < deadline:
            time.sleep(0.1)

        self.assertFalse(trace_path.exists())


if __name__ == "__main__":
    unittest.main()
