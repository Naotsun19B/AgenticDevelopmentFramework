"""Exercise workspace setup with isolated client files and an optional real UCG."""

import ctypes
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import tomllib
from typing import Final
import unittest

_SCRIPTS: Final = Path(__file__).resolve().parents[1] / "scripts"
_BINARY: Final = os.environ.get("ADF_TEST_UCG")


class ProjectTests(unittest.TestCase):
    """Check a first registration, a replay and failure before mutation."""

    def setUp(self) -> None:
        """Use separate user, daemon and workspace directories."""
        temporary = tempfile.TemporaryDirectory(prefix="project graph ")
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        # Disposable repository.
        self.root = base / "Game"

        # Isolated user configuration.
        self.home = base / "adf"

        # Child-only settings.
        self.environment = os.environ | {"ADF_HOME": str(self.home), "PASEO_HOME": str(base / "paseo")}

        self.root.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        (self.root / "Game.uproject").write_text("{}", encoding="utf-8")
        (self.root / "Source").mkdir()
        (self.root / "Source/Demo.h").write_text("class FSetupDemo {};\n", encoding="utf-8")
        (self.home / "dist").mkdir(parents=True)
        settings = {"one": {"projectMcp": ".mcp.json"}, "two": {"projectMcp": ".codex/config.toml"}}
        (self.home / "dist/harnesses.json").write_text(json.dumps({"harnesses": settings}), encoding="utf-8")
        (self.root / ".mcp.json").write_bytes(b'{"mcpServers":{"existing":{"command":"other"}}}\r\n')
        (self.root / ".codex").mkdir()
        (self.root / ".codex/config.toml").write_bytes(b'# preserve\r\n[mcp_servers.other]\r\ncommand="existing"\r\n')

    def run_setup(self, *arguments: str) -> subprocess.CompletedProcess:
        """Use the deployed script's command line."""
        return subprocess.run(
            [sys.executable, str(_SCRIPTS / "setup_code_graph.py"), *arguments],
            cwd=self.root,
            env=self.environment,
            capture_output=True,
            timeout=60,
        )

    def test_identity(self) -> None:
        """Use a verified agent across reconnects, never its title or an ambient thread."""
        # Limit the script import path to this test to avoid collisions across plugins.
        sys.path.insert(0, str(_SCRIPTS))
        try:
            from code_graph_server import _activity_environment
        finally:
            sys.path.pop(0)

        paseo = Path(self.environment["PASEO_HOME"])
        folder = paseo / "agents" / "local"
        folder.mkdir(parents=True)
        (paseo / "server-id").write_text("local", encoding="utf-8")
        target = {"root": str(self.root), "daemon": "local", "workspace": "work"}
        for number in (1, 2):
            agent = f"12345678-aaaa-aaaa-aaaa-{number:012}"
            path = folder / f"{agent}.json"
            source = {
                "PASEO_HOME": str(paseo),
                "PASEO_AGENT_CWD": str(self.root),
                "PASEO_WORKSPACE_ID": "work",
                "PASEO_AGENT_ID": agent,
                "UCG_SESSION_NAME": "private",
                "UCG_SESSION_ID": "global",
                "CODEX_THREAD_ID": "ambient",
            }
            record = {"id": agent, "workspaceId": "work", "cwd": str(self.root), "provider": "codex-custom"}
            for title in ("same", "renamed"):
                path.write_text(json.dumps(record | {"title": title}), encoding="utf-8")
                child = _activity_environment(target, source)
                self.assertEqual(child["UCG_SESSION_ID"], agent)
                self.assertEqual(child["PASEO_AGENT_ID"], agent)
                self.assertNotIn("UCG_SESSION_NAME", child)
                self.assertEqual(source["UCG_SESSION_ID"], "global")

            for change in ({"workspace": "other"}, {"daemon": "remote"}, {"root": str(paseo)}):
                self.assertNotIn("PASEO_AGENT_ID", _activity_environment(target | change, source))

            for change in ({"provider": "shared"}, {"archivedAt": 1}, {"id": None}):
                path.write_text(json.dumps(record | change), encoding="utf-8")
                self.assertEqual(_activity_environment(target, source), {"PASEO_HOME": str(paseo)})

            self.assertEqual(_activity_environment(target, {}), {})

    def write_database(self, table: str, records: list[dict]) -> None:
        """Store records the way Paseo 0.23 and later do, as JSON in a column of its database."""
        paseo = Path(self.environment["PASEO_HOME"])
        paseo.mkdir(parents=True, exist_ok=True)
        (paseo / "server-id").write_text("daemon", encoding="utf-8")
        connection = sqlite3.connect(paseo / "paseo.db")
        try:
            identity = {"agents": "id", "workspaces": "workspace_id"}[table]
            connection.execute(f"DROP TABLE IF EXISTS {table}")
            connection.execute(f"CREATE TABLE {table} ({identity} TEXT, record_json TEXT)")
            for record in records:
                row = (record.get("id") or record.get("workspaceId"), json.dumps(record))
                connection.execute(f"INSERT INTO {table} VALUES (?, ?)", row)
            connection.commit()
        finally:
            connection.close()

    def test_identity_database(self) -> None:
        """Verify an agent against the database that replaced the agent files."""
        sys.path.insert(0, str(_SCRIPTS))
        try:
            from code_graph_server import _activity_environment
        finally:
            sys.path.pop(0)

        agent = "12345678-aaaa-aaaa-aaaa-000000000001"
        target = {"root": str(self.root), "daemon": "daemon", "workspace": "work"}
        source = {
            "PASEO_HOME": self.environment["PASEO_HOME"],
            "PASEO_AGENT_CWD": str(self.root),
            "PASEO_WORKSPACE_ID": "work",
            "PASEO_AGENT_ID": agent,
        }
        record = {"id": agent, "workspaceId": "work", "cwd": str(self.root), "provider": "codex-custom"}
        self.write_database("agents", [record])
        self.assertEqual(_activity_environment(target, source).get("UCG_SESSION_ID"), agent)

        self.write_database("agents", [record | {"archivedAt": "2026-01-01"}])
        self.assertNotIn("UCG_SESSION_ID", _activity_environment(target, source))

        self.write_database("agents", [])
        self.assertNotIn("UCG_SESSION_ID", _activity_environment(target, source))

        # A database without the table must not stop an ordinary search either.
        self.write_database("workspaces", [])
        connection = sqlite3.connect(Path(self.environment["PASEO_HOME"]) / "paseo.db")
        try:
            connection.execute("DROP TABLE agents")
            connection.commit()
        finally:
            connection.close()
        self.assertNotIn("UCG_SESSION_ID", _activity_environment(target, source))

    def test_workspace_database(self) -> None:
        """Bind to the open workspace of the database, not to an archived one of the same folder."""
        self.write_database("workspaces", [
            {"workspaceId": "old", "cwd": str(self.root), "archivedAt": "2026-01-01"},
            {"workspaceId": "work", "cwd": str(self.root), "archivedAt": None},
            {"workspaceId": "other", "cwd": str(self.home), "archivedAt": None},
        ])
        sys.path.insert(0, str(_SCRIPTS))
        try:
            from setup_code_graph import _workspace
        finally:
            sys.path.pop(0)

        identity = _workspace(self.root.resolve(), Path(self.environment["PASEO_HOME"]))
        self.assertEqual(identity, {"daemon": "daemon", "workspace": "work"})

    def test_conflict(self) -> None:
        """Do not touch the first client when the second already owns the name."""
        executable = self.home / "ucg.exe"
        executable.touch()
        (self.root / ".codex/config.toml").write_text('[mcp_servers.ucg]\ncommand="other"', encoding="utf-8")
        result = self.run_setup("--executable", str(executable), "--apply")
        self.assertIn(b"Conflicting project", result.stderr)
        self.assertNotIn(b"ucg", (self.root / ".mcp.json").read_bytes())
        self.assertFalse((self.root / ".agents").exists())

    @unittest.skipUnless(os.name == "nt", "Windows short paths")
    def test_short_project_path(self) -> None:
        """A short working directory must not look like a linked settings directory."""
        buffer = ctypes.create_unicode_buffer(32768)
        length = ctypes.windll.kernel32.GetShortPathNameW(str(self.root), buffer, len(buffer))
        self.assertTrue(0 < length < len(buffer))
        if Path(buffer.value) == self.root.resolve():
            self.skipTest("Short names are disabled on this volume")

        executable = self.home / "ucg.exe"
        executable.touch()
        self.root = Path(buffer.value)
        length = ctypes.windll.kernel32.GetShortPathNameW(str(executable), buffer, len(buffer))
        self.assertTrue(0 < length < len(buffer))
        self.assertNotEqual(Path(buffer.value), executable.resolve())
        preview = self.run_setup("--executable", buffer.value)
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertEqual(Path(json.loads(preview.stdout)["target"]["bin"]), self.home.resolve())
        self.assertEqual(Path(json.loads(preview.stdout)["target"]["root"]), self.root.resolve())
        self.assertFalse((self.root / ".agents").exists())

    @unittest.skipUnless(_BINARY, "Set ADF_TEST_UCG to a portable installation")
    def test_round_trip(self) -> None:
        """Create the index and preserve other servers and line endings on repeat."""
        paseo = Path(self.environment["PASEO_HOME"])
        (paseo / "projects").mkdir(parents=True)
        (paseo / "server-id").write_text("daemon", encoding="utf-8")
        projects = [{"workspaceId": "workspace", "cwd": str(self.root)}]
        (paseo / "projects/workspaces.v2.json").write_text(json.dumps(projects), encoding="utf-8")
        preview = self.run_setup("--executable", str(_BINARY))
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertFalse((self.root / ".agents").exists())
        applied = self.run_setup("--executable", str(_BINARY), "--apply")
        self.assertEqual(applied.returncode, 0, applied.stderr)
        repeat = self.run_setup("--apply")
        self.assertEqual(repeat.returncode, 0, repeat.stderr)
        self.assertIn(b'"changed": 0', repeat.stdout)
        config = (self.root / ".codex/config.toml").read_bytes()
        self.assertTrue(config.startswith(b"# preserve\r\n"))
        self.assertNotIn(b"\n", config.replace(b"\r\n", b""))
        legacy = b"".join(line for line in config.splitlines(True) if not line.startswith(b"env_vars ="))
        (self.root / ".codex/config.toml").write_bytes(legacy)
        upgrade = self.run_setup("--apply")
        self.assertEqual(upgrade.returncode, 0, upgrade.stderr)
        restored = (self.root / ".codex/config.toml").read_bytes()
        self.assertEqual(tomllib.loads(restored.decode()), tomllib.loads(config.decode()))
        servers = tomllib.loads(config.decode())["mcp_servers"]
        other = json.loads((self.root / ".mcp.json").read_bytes())["mcpServers"]
        self.assertEqual(
            servers["ucg"].pop("env_vars"),
            ["PASEO_AGENT_ID", "PASEO_AGENT_CWD", "PASEO_WORKSPACE_ID", "PASEO_HOME"],
        )
        self.assertEqual(servers["ucg"], other["ucg"])
        self.assertEqual(other["existing"]["command"], "other")
        self.assertEqual(servers["other"]["command"], "existing")
        status = subprocess.check_output(["git", "status", "--short"], cwd=self.root)
        self.assertNotIn(b".agents", status)
        self.assertNotIn(b".mcp.json", status)
        self.assertNotIn(b".codex", status)
        self.assertTrue((self.root / ".agents/unreal-code-graph/setup.json").exists())
        entry, = json.loads((self.home / "config/unreal-code-graph.json").read_bytes())
        self.assertEqual(entry["workspace"], "workspace")

    @unittest.skipUnless(_BINARY and os.environ.get("ADF_TEST_UCG_OLD"), "Requires both portable builds")
    def test_update(self) -> None:
        """Preserve all other settings and undo an interrupted replacement."""
        old = os.environ["ADF_TEST_UCG_OLD"]
        first = self.run_setup("--executable", old, "--apply")
        self.assertEqual(first.returncode, 0, first.stderr)
        registry = self.home / "config/unreal-code-graph-local.json"
        receipt = self.root / ".agents/unreal-code-graph/setup.json"
        original = receipt.read_bytes()
        self.assertTrue(json.loads(original)["symbolLinks"])
        self.assertFalse(json.loads(original)["graphDiff"])
        entry, = json.loads(registry.read_bytes())
        entry["allowIndex"] = False
        other = entry | {"root": str(self.home), "label": "other", "allowIndex": True}
        registry.write_text(json.dumps([entry, other]), encoding="utf-8")
        before = registry.read_bytes()
        arguments = ("--executable", str(_BINARY), "--update-executable")
        mismatch = self.run_setup(*arguments, "--sha256", "0" * 64, "--apply")
        self.assertIn(b"Unexpected executable SHA-256", mismatch.stderr)
        self.assertNotEqual(self.run_setup(*arguments[:2], "--apply").returncode, 0)
        preview = self.run_setup(*arguments)
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertEqual(json.loads(preview.stdout)["previousBin"], entry["bin"])
        self.assertEqual(registry.read_bytes(), before)

        # Force the launcher to fail after registration without touching either binary.
        injection = (
            "import sys, unittest.mock as mock; "
            f"sys.path.insert(0, {str(_SCRIPTS)!r}); "
            "import setup_code_graph as setup; "
            "setup._probe = mock.Mock(side_effect=ValueError('probe failed')); setup.main()"
        )
        failure = subprocess.run(
            [sys.executable, "-c", injection, *arguments, "--apply"],
            cwd=self.root,
            env=self.environment,
            capture_output=True,
            timeout=60,
        )
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn(b"ValueError: probe failed", failure.stderr)
        self.assertEqual(registry.read_bytes(), before)
        self.assertEqual(receipt.read_bytes(), original)
        result = self.run_setup(*arguments, "--apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(registry.read_bytes()), [entry | {"bin": str(Path(_BINARY).parent)}, other])
        proof = json.loads(receipt.read_bytes())
        self.assertTrue(proof["symbolLinks"])
        self.assertTrue(proof["graphDiff"])
