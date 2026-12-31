"""Check optional research queries with fixtures and an opt-in local ucg binary."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from typing import Final
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import unreal_code_graph as graph  # noqa: E402


_ITEM: Final = {"label": "Demo", "name": "Run"}
_TARGETS: Final = {"Demo": "game", "old": "old", "gap": "absent"}
_BINARY: Final = os.environ.get("ADF_TEST_UCG")


class QueryTests(unittest.TestCase):
    """Exercise conservative decisions without requiring the optional tool."""

    def test_mixed_partial_batch(self) -> None:
        """Retain clean siblings, including files recovered away from the match."""
        match = {"name": "Run", "kind": "function", "file": 0, "line": 3}
        variants = (
            {"recovered": True, "local_recovery": False},
            {"stale": True},
            {"kind": "macro_type"},
            {"local_recovery": True},
            {"conditions": ["FEATURE"]},
            {"file": -1},
            {"parameters": {"truncated": True}},
            {"unresolved": True},
        )
        results = [
            {"label": "game", "status": "candidate", "matches": [match | variant], "fallback": False}
            for variant in variants
        ]
        results.extend([results[0] | {"label": "old"}, None, results[0]])
        output = {"basis": "syntax", "files": ["Demo.cpp"], "results": results, "fallback": True}
        with patch.object(graph, "_invoke", return_value=output) as invoke:
            report = graph.query({"targets": _TARGETS}, "inspect", {"items": [_ITEM] * 12})
            invoke.assert_called_once()
        self.assertEqual(report["review"], [*range(1, 10), 11])
        self.assertEqual(report["evidence"]["results"], [*results, None])

    def test_disabled_missing_and_invalid(self) -> None:
        """No implicit installation, mutation or version guessing."""
        disabled = subprocess.check_output([sys.executable, graph.__file__], env=os.environ | {"ADF_UCG_CONFIG": ""})
        self.assertEqual(json.loads(disabled)["review"], "all")
        service = {"targets": _TARGETS, "executable": sys.executable, "database": "missing.db", "transport": "cli"}
        with patch.object(graph, "_execute") as execute:
            for items in ([], [_ITEM] * 13, [{"label": "Demo"}], [_ITEM | {"label": "5.10"}], [_ITEM]):
                self.assertEqual(graph.query(service, "inspect", {"items": items})["review"], "all")
            execute.assert_not_called()

        for failure in (subprocess.TimeoutExpired("ucg", 15), OSError(), ValueError()):
            with patch.object(graph, "_invoke", side_effect=failure):
                self.assertEqual(graph.query(service, "inspect", {"items": [_ITEM]})["review"], "all")

    def test_bad_payloads(self) -> None:
        """A successful process exit is insufficient evidence."""
        for transport, output in (("cli", "{"), ("cli", '{"basis":"other"}'), ("mcp", '{"error":true}')):
            service = {"targets": _TARGETS, "executable": sys.executable, "database": __file__, "transport": transport}
            with patch.object(graph, "_execute", return_value=output):
                self.assertEqual(graph.query(service, "inspect", {"items": [_ITEM]})["review"], "all")


@unittest.skipUnless(_BINARY, "Set ADF_TEST_UCG to a local executable for integration tests")
class BinaryTests(unittest.TestCase):
    """Create a private synthetic database per test, including spaces in paths."""

    def setUp(self) -> None:
        """Keep fixtures independent of installed engines and user configuration."""
        directory = tempfile.TemporaryDirectory(prefix="ucg test ")
        self.addCleanup(directory.cleanup)
        # Root for the synthetic project.
        self.root = Path(directory.name)

        # Connection shared by the two transports.
        self.service = {"targets": _TARGETS, "executable": _BINARY, "database": str(self.root / "demo data.db")}

    def _run(self, *arguments: str) -> dict:
        command = [_BINARY, "--db", self.service["database"], *arguments]
        return json.loads(subprocess.check_output(command, timeout=30))

    def _query(self, transport: str, tool: str, request: dict) -> dict:
        return graph.query(self.service | {"transport": transport}, tool, request)

    def test_batch_and_gap(self) -> None:
        """Check coordinates, source, conditions, missing labels and staleness."""
        source = self.root / "Sample File.cpp"
        source.write_text(
            "void Run(){}\nvoid Work(int){}\nvoid Work(float){}\n#if FEATURE\nvoid Guard(){}\n#endif\n",
            encoding="utf-8",
        )
        for label in ("game", "old"):
            self._run("index", label, str(source))

        items = [_ITEM, _ITEM | {"against": "old"}, _ITEM | {"name": "Work"}, _ITEM | {"name": "Guard"}]
        items.extend([_ITEM | {"label": "gap"}, _ITEM | {"name": "Absent"}, _ITEM | {"label": "unknown"}, _ITEM])
        for transport in ("cli", "mcp", "inspect-only"):
            report = self._query(transport, "inspect", {"items": items})
            self.assertEqual(report["review"], [2, 3, 4, 5, 6], report)
            output = report["evidence"]
            first, comparison, overload, guard, missing, absent, unmapped, last = output["results"]
            self.assertIsNone(unmapped)
            self.assertEqual(first, last)
            self.assertEqual(first["matches"][0]["line"], 1)
            self.assertEqual(Path(output["files"][first["matches"][0]["file"]]), source)
            self.assertEqual(comparison["after"]["label"], "old")
            self.assertEqual(overload["status"], "multiple")
            if transport != "cli":
                self.assertTrue(all(match["source"] for match in overload["matches"]))
            self.assertTrue(guard["matches"][0]["conditions"])
            self.assertEqual(missing["status"], "unverified")
            self.assertEqual(absent["status"], "not_found_in_scope")

        history = {"mode": "history", "label": "old,gap,Demo", "name": "Run"}
        for transport in ("cli", "mcp"):
            report = self._query(transport, "explore", history)
            self.assertEqual(report["evidence"]["versions"][1]["status"], "unverified")
            self.assertEqual(report["review"], "all")

        source.write_text("void Renamed(){}", encoding="utf-8")
        stale = self._query("mcp", "inspect", {"items": [_ITEM]})
        self.assertEqual(stale["review"], [0])
        self.assertTrue(stale["evidence"]["results"][0]["matches"][0]["stale"])

    def test_citations_and_comparison(self) -> None:
        """Round-trip the engine's URI and keep comparisons advisory on both transports."""
        source = self.root / "Demo.cpp"
        source.write_text("void Run(){}\n", encoding="utf-8")
        for label in ("old", "game"):
            self._run("index", label, str(source))

        command = [_BINARY, "--db", self.service["database"], "mcp", "--brief"]
        listing = b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'
        tools = json.loads(subprocess.check_output(command, input=listing, timeout=15))["result"]["tools"]
        has_comparison = any(tool["name"] == "graph_diff" for tool in tools)
        request = {"left": "old", "right": "Demo", "name": "Run"}
        self.assertNotIn("evidence", self._query("inspect-only", "graph_diff", request))
        for transport in ("cli", "mcp"):
            result = self._query(transport, "inspect", {"items": [_ITEM | {"link": True}]})
            link = result["evidence"]["results"][0]["matches"][0]["link"]
            replay = self._query(transport, "inspect", {"items": [_ITEM | {"name": link}]})
            self.assertEqual(replay["review"], [0])
            self.assertEqual(replay["evidence"]["results"][0]["linked_match"], 0)
            if has_comparison:
                comparison = self._query(transport, "graph_diff", request)
                self.assertEqual(comparison["review"], "all")
                self.assertEqual(comparison["evidence"]["right"]["label"], "game")

        source.write_text("\n\nvoid Run(){}\n", encoding="utf-8")
        self._run("index", "game", str(source))
        replay = self._query("mcp", "inspect", {"items": [_ITEM | {"name": link}]})
        result = replay["evidence"]["results"][0]
        if "&identity=" in link:
            self.assertEqual(result["resolution"], "moved")
            self.assertEqual(result["matches"][result["linked_match"]]["line"], 3)
        else:
            self.assertEqual(result["status"], "missing_reference")

    def test_corrupt_database(self) -> None:
        """A broken index is never refreshed as part of a query."""
        database = Path(self.service["database"])
        database.write_bytes(b"not a database")
        for transport in ("cli", "mcp"):
            report = self._query(transport, "inspect", {"items": [_ITEM]})
            self.assertEqual(report["review"], "all")
            self.assertNotIn("evidence", report)
            self.assertEqual(database.read_bytes(), b"not a database")

    def test_protocol_retry(self) -> None:
        """Send a bad request and a valid one to the same server under both tool policies."""
        source = self.root / "Demo.cpp"
        source.write_text("void Run(){}", encoding="utf-8")
        self._run("index", "game", str(source))
        for options in ([], ["--inspect-only"]):
            command = [_BINARY, "--db", self.service["database"], "mcp", "--brief", *options]
            requests = [{"id": 1, "method": "tools/list"}]
            for index, item in enumerate(({"label": "game"}, {"label": "game", "name": "Run"}), 2):
                parameters = {"name": "inspect", "arguments": {"items": [item]}}
                requests.append({"id": index, "method": "tools/call", "params": parameters})
            data = "".join(json.dumps({"jsonrpc": "2.0", **message}) + "\n" for message in requests)
            lines = subprocess.check_output(command, input=data, encoding="utf-8", timeout=15).splitlines()
            listing, invalid, valid = map(json.loads, lines)
            names = {tool["name"] for tool in listing["result"]["tools"]}
            full = {"inspect", "explore", "trace", "unit", "query", "compare", "path"}
            if options:
                self.assertEqual(names, {"inspect"})
            else:
                self.assertIn(names, (full, full | {"graph_diff"}))
            self.assertEqual(invalid["error"]["code"], -32602)
            self.assertFalse(json.loads(valid["result"]["content"][0]["text"])["fallback"])

    def test_configuration(self) -> None:
        """A fingerprint must select the exact analyzed path."""
        source = self.root / "Branches.cpp"
        source.write_text("void End(){} void Start(){\n#if FEATURE\nEnd();\n#endif\n}", encoding="utf-8")
        self._run("index", "game", str(source))
        enabled, disabled = [
            self._run("analyze", "game", str(source), "--", f"-DFEATURE={flag}")["configuration"]
            for flag in (1, 0)
        ]
        route = {"label": "Demo", "from": "Start", "to": "End"}
        for transport in ("cli", "mcp"):
            self.assertEqual(len(self._query(transport, "trace", route)["evidence"]["skipped"]), 2)
            for fingerprint, expected in ((enabled, "static_path"), (disabled, "not_found_in_scope")):
                report = self._query(transport, "trace", route | {"configuration": fingerprint})
                self.assertEqual(report["evidence"]["status"], expected, report)
                flow = {"label": "Demo", "mode": "flow", "name": "Start", "configuration": fingerprint}
                self.assertEqual(self._query(transport, "explore", flow)["evidence"]["configuration_filter"], fingerprint)

    def test_unity(self) -> None:
        """Two Unity members call the same function. Only the selected member contributes calls."""
        project = self.root / "Demo"
        build = project / "Intermediate/Build/Win64/Editor/Development"
        build.mkdir(parents=True)
        (self.root / "Engine/Source").mkdir(parents=True)
        (self.root / "Engine/Build").mkdir()
        (self.root / "Engine/Build/Build.version").write_text("{}", encoding="utf-8")
        (project / "Demo.uproject").write_text("{}", encoding="utf-8")
        sibling = project / "Sibling.cpp"
        selected = project / "Selected.cpp"
        sibling.write_text("void End(){} void Other(){ End(); }", encoding="utf-8")
        selected.write_text("void Start(){ End(); }", encoding="utf-8")
        wrapper = build / "Module.Demo.cpp"
        wrapper.write_text(''.join(f'#include "{path.as_posix()}"\n' for path in (sibling, selected)), encoding="utf-8")
        (build / "Module.Demo.cpp.obj.rsp").write_text(f'"{wrapper}"', encoding="utf-8")
        self._run("index", "game", str(selected))
        analysis = self._run("analyze", "game", str(selected), "--auto", "--engine-root", str(self.root))
        self.assertEqual(Path(analysis["unity"]), wrapper)
        self.assertEqual([Path(call["location"]["path"]) for call in analysis["calls"]], [selected])
        report = self._query("mcp", "inspect", {"items": [_ITEM | {"name": "End", "calls": True}]})
        self.assertEqual(report["review"], [0])
        self.assertEqual(len(report["evidence"]["results"][0]["matches"]), 1)
        self.assertEqual(list(map(Path, report["evidence"]["files"])), [selected])
