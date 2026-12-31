"""Exercise the deployed launcher and native Windows job controls in isolated processes."""

from __future__ import annotations

import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any, Final

_ROOT: Final = Path(__file__).resolve().parents[2]
_SOURCE: Final = _ROOT / "environments/paseo/plugins/resource-control/resource_control.py"
_LAUNCHER: Final = _ROOT / "deploy/launchers/adf_launch.py"

# Sample the OS, independently of the status the controller publishes.
_SAMPLE: Final = """
import ctypes
import sys
import time

kernel = ctypes.windll.kernel32
process = ctypes.c_void_p(-1)
while not sys.stdin.readline().startswith("stop"):
    rate = (ctypes.c_uint32 * 2)()
    assert kernel.QueryInformationJobObject(None, 15, ctypes.byref(rate), 8, None)
    print(rate[1], kernel.GetPriorityClass(process), flush=True)
"""
_BUILD: Final = """
import subprocess
import sys

subprocess.run([sys.executable, "-c", %r], check=True)
""" % _SAMPLE


@unittest.skipUnless(os.name == "nt", "Windows Job Objects")
class ResourceControlTests(unittest.TestCase):
    """Exercise the time and application rules and the isolation of concurrent tasks."""

    def test_process_choices(self) -> None:
        """Group equal image names, hide the helper and match a restarted process by name."""
        module = runpy.run_path(str(_SOURCE))
        select = module["_choices"]
        first = os.getpid() + 1
        second = first + 1
        entries = [("Game.exe", first), ("GAME.EXE", second), ("System", 4), ("python.exe", os.getpid())]
        choices = select(entries)
        self.assertEqual(choices, [{"name": "Game.exe", "pids": [first, second]}])
        settings = {"apps": [choices[0]["name"]], "presets": [20, 30, 50, 80, 100]}
        self.assertEqual(module["_policy"](settings, "12:00", 1, set()), (100, "manual"))
        restarted = select([("game.exe", second + 1)])
        self.assertEqual(module["_policy"](settings, "12:00", 1, {restarted[0]["name"]}), (30, "game"))

    def test_picker_lists_parent(self) -> None:
        """Check the actual command consumed by Paseo without depending on unrelated running apps."""
        output = subprocess.check_output([sys.executable, "-I", str(_SOURCE), "--processes"], encoding="utf-8")
        matches = [item for item in json.loads(output) if os.getpid() in item["pids"]]
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["name"].casefold(), Path(sys.executable).name.casefold())

    def test_policy(self) -> None:
        """Automatic rules only lower the ceiling and a temporary override expires exactly on time."""
        module = runpy.run_path(str(_SOURCE))
        policy = module["_policy"]
        settings = {
            "night": True,
            "presets": [20, 30, 50, 80, 100],
            "apps": ["Python.EXE"],
            "temporary": 45,
            "until": 500,
            "limit": 70,
        }
        names = module["_applications"]()
        self.assertIn(Path(sys.executable).name.casefold(), names)
        self.assertEqual(policy(settings, "23:00", 499, {"python.exe"}), (45, "temporary"))
        self.assertEqual(policy(settings, "23:00", 500, {"python.exe"}), (20, "night"))
        self.assertEqual(policy(settings, "06:59", 500, set()), (20, "night"))
        self.assertEqual(policy(settings, "07:00", 500, {"python.exe"}), (30, "game"))
        self.assertEqual(policy(settings, "07:00", 500, set()), (70, "manual"))
        settings.update(start="09:00", end="17:00", limit=10)
        self.assertEqual(policy(settings, "10:00", 500, set()), (10, "manual"))

    def test_job_children(self) -> None:
        """Query each launched child for its actual CPU ceiling and priority class."""
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            (home / "bin").mkdir()
            launcher = home / "bin/adf_launch.py"
            shutil.copyfile(_LAUNCHER, launcher)
            shutil.copyfile(_SOURCE, home / "bin/resource_control.py")
            script = home / "dist/packs/unreal-toolbox/scripts/build.py"
            script.parent.mkdir(parents=True)
            script.write_text(_BUILD, encoding="utf-8")
            directory = home / "state/resource-control"
            directory.mkdir(parents=True)
            command = [sys.executable, str(launcher), "unreal-toolbox", "scripts/build.py"]
            options: dict[str, Any] = {
                "stdin": subprocess.PIPE,
                "stdout": subprocess.PIPE,
                "text": True,
                "cwd": home,
                "env": {key: value for key, value in os.environ.items() if key != "ADF_CPU_JOB"},
            }

            def configure(**values: Any) -> None:
                pending = directory / "pending"
                pending.write_text(json.dumps(values), encoding="utf-8")
                pending.replace(directory / "settings.json")

            def expect(process: subprocess.Popen, expected: str) -> None:
                for _ in range(35):
                    process.stdin.write("inspect\n")
                    process.stdin.flush()
                    observed = process.stdout.readline().strip()
                    if observed == expected:
                        return

                    time.sleep(0.1)

                self.fail(f"Expected {expected}, observed {observed}")

            with subprocess.Popen(command, **options) as first, subprocess.Popen(command, **options) as second:
                try:
                    configure(limit=40, low=True)
                    expect(first, "2000 16384")
                    expect(second, "2000 16384")
                    tasks = runpy.run_path(str(_SOURCE))["_snapshot"](directory)["tasks"]
                    self.assertEqual(len(tasks), 2)
                    identifier = next(task["id"] for task in tasks if f"({first.pid})" in task["name"])
                    configure(limit=40, low=True, excluded=[identifier])
                    expect(first, "10000 32")
                    expect(second, "4000 16384")
                    configure(limit=100, low=False)
                    expect(second, "10000 32")
                finally:
                    for process in (first, second):
                        process.communicate("stop\n", timeout=10)

            self.assertEqual(list(directory.glob("task-*.json")), [])
