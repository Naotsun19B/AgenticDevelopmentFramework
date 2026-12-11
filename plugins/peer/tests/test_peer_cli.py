"""Tests of the command line of peer.py, end to end, with fake peers.

Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path

from peer_fixtures import IsolatedTestCase, initialize_repository, read_launcher_calls

import peer_settings  # noqa: E402


class SettingsCommandTests(IsolatedTestCase):
    """init, status, use, enable, disable and same-harness."""

    def test_choose_without_settings_asks_for_init(self) -> None:
        """Before init, every request has no peer, and the exit code is still 0."""
        exit_code, output_text, _error_text = self.run_peer_command(
            ["choose", "--use", "opinion", "--mode", "read", "--host", "claude"],
        )
        self.assertEqual((exit_code, output_text.strip()), (0, "none (no settings: run 'peer.py init')"))

    def test_init_writes_the_template_once(self) -> None:
        """init writes the template's peers and no use, and never overwrites the file afterwards."""
        exit_code, output_text, _error_text = self.run_peer_command(["init"])
        self.assertEqual(exit_code, 0)
        self.assertIn("created", output_text)
        stored_settings = self.read_settings()
        self.assertEqual(stored_settings, {"peers": peer_settings.load_template(), "uses": {}})

        stored_settings["peers"]["codex"]["command"] = ["node", "D:/Tools/codex.js"]
        del stored_settings["peers"]["claude"]
        self.write_settings(stored_settings)
        settings_text = self.settings_path.read_text(encoding="utf-8")
        exit_code, output_text, _error_text = self.run_peer_command(["init"])
        self.assertEqual(exit_code, 0)
        self.assertIn("nothing was written", output_text)
        self.assertIn("missing from the settings: claude", output_text)
        self.assertIn("differs from the template: codex", output_text)
        self.assertEqual(self.settings_path.read_text(encoding="utf-8"), settings_text)

    def test_init_leaves_a_broken_file_alone(self) -> None:
        """A file that cannot be read is not replaced by the template."""
        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_text("{ broken", encoding="utf-8")
        exit_code, output_text, _error_text = self.run_peer_command(["init"])
        self.assertEqual(exit_code, 0)
        self.assertIn("cannot be read", output_text)
        self.assertEqual(self.settings_path.read_text(encoding="utf-8"), "{ broken")

    def test_status_shows_peers_uses_and_records(self) -> None:
        """The status names each peer with what it can do, each use with its switches, and the records."""
        self.run_peer_command(["init"])
        self.run_peer_command(["use", "opinion", "codex"])
        self.run_peer_command(["disable", "workflow-test"])
        _exit_code, output_text, _error_text = self.run_peer_command(["status"])
        self.assertIn(f"settings : {self.settings_path}\n", output_text)
        self.assertIn("peer     : codex (harness codex; command 'codex' ", output_text)
        self.assertIn("read arguments yes; write arguments yes; last message file)", output_text)
        self.assertIn("use      : opinion -> codex (same harness denied; on)", output_text)
        self.assertIn("use      : workflow-test -> none (same harness denied; off)", output_text)
        self.assertIn("template : the settings have every peer of the template as it is", output_text)
        self.assertIn(f"runs     : {self.runs_directory}", output_text)

    def test_status_without_settings(self) -> None:
        """Before init the status says where the settings will be."""
        _exit_code, output_text, _error_text = self.run_peer_command(["status"])
        self.assertIn("(not created yet)", output_text)
        self.assertIn("(written by init)", output_text)

    def test_status_shows_a_command_from_the_install_selection(self) -> None:
        """A command line the install selection names for a peer's command is shown."""
        self.run_peer_command(["init"])
        selection_path = self.user_data_directory / "config" / "deploy.json"
        selection_path.write_text(json.dumps({"commands": {"codex": ["node", "D:/Tools/codex.js"]}}), encoding="utf-8")
        _exit_code, output_text, _error_text = self.run_peer_command(["status"])
        self.assertIn("command  : codex is started with: node D:/Tools/codex.js", output_text)

    def test_use_keeps_the_other_keys(self) -> None:
        """Choosing a peer keeps the other keys of the use and of the file; 'none' clears the peer."""
        self.run_peer_command(["init"])
        stored_settings = self.read_settings()
        stored_settings["keepRuns"] = 7
        stored_settings["uses"] = {"opinion": {"note": "kept", "enabled": False}}
        self.write_settings(stored_settings)
        self.assertEqual(self.run_peer_command(["use", "opinion", "claude"])[0], 0)
        stored_settings = self.read_settings()
        self.assertEqual(stored_settings["keepRuns"], 7)
        self.assertEqual(stored_settings["uses"]["opinion"], {"note": "kept", "enabled": False, "peer": "claude"})
        self.run_peer_command(["use", "opinion", "none"])
        self.assertIsNone(self.read_settings()["uses"]["opinion"]["peer"])

    def test_use_refuses_an_unknown_peer(self) -> None:
        """A peer the settings do not define is refused, and the file is not touched."""
        self.run_peer_command(["init"])
        settings_text = self.settings_path.read_text(encoding="utf-8")
        exit_code, _output_text, error_text = self.run_peer_command(["use", "opinion", "nobody"])
        self.assertEqual(exit_code, 2)
        self.assertIn("unknown peer 'nobody'", error_text)
        self.assertEqual(self.settings_path.read_text(encoding="utf-8"), settings_text)

    def test_use_with_several_peers_stores_them_in_order(self) -> None:
        """Several names are stored as a list in the given order, shown in that order, and one name as a name."""
        self.run_peer_command(["init"])
        self.assertEqual(self.run_peer_command(["use", "opinion", "codex", "claude"])[0], 0)
        self.assertEqual(self.read_settings()["uses"]["opinion"]["peer"], ["codex", "claude"])
        _exit_code, output_text, _error_text = self.run_peer_command(["status"])
        self.assertIn("use      : opinion -> codex then claude (same harness denied; on)", output_text)
        self.run_peer_command(["use", "opinion", "claude"])
        self.assertEqual(self.read_settings()["uses"]["opinion"]["peer"], "claude")

    def test_use_refuses_a_bad_list(self) -> None:
        """'none' among peers, a repeated name, and an unknown name in a list are refused without writing."""
        self.run_peer_command(["init"])
        settings_text = self.settings_path.read_text(encoding="utf-8")
        for peer_names, message in (
            (["codex", "none"], "'none' cannot be named together with peers"),
            (["codex", "codex"], "a peer is named more than once"),
            (["codex", "nobody"], "unknown peer 'nobody'"),
        ):
            with self.subTest(peer_names=peer_names):
                exit_code, _output_text, error_text = self.run_peer_command(["use", "opinion", *peer_names])
                self.assertEqual(exit_code, 2)
                self.assertIn(message, error_text)
                self.assertEqual(self.settings_path.read_text(encoding="utf-8"), settings_text)

    def test_switches_survive_a_change_of_peer(self) -> None:
        """Clearing the peer of a use and setting it again brings back the same switch."""
        self.write_settings({"peers": {"fake": self.fake_peer("stdout")}, "uses": {}})
        for area in ("build", "test", "fix"):
            self.run_peer_command(["use", f"workflow-{area}", "fake"])

        self.run_peer_command(["disable", "workflow-fix"])
        for area in ("build", "test", "fix"):
            self.run_peer_command(["use", f"workflow-{area}", "none"])

        none_answer = self.run_peer_command(
            ["choose", "--mode", "write", "--host", "claude", "--use", "workflow-build"],
        )[1].strip()
        self.assertEqual(none_answer, "none (no peer is set for 'workflow-build')")
        for area in ("build", "test", "fix"):
            self.run_peer_command(["use", f"workflow-{area}", "fake"])

        choose_arguments = ["choose", "--mode", "write", "--host", "claude"]
        build_answer = self.run_peer_command([*choose_arguments, "--use", "workflow-build"])[1].strip()
        fix_answer = self.run_peer_command([*choose_arguments, "--use", "workflow-fix"])[1].strip()
        self.assertEqual(build_answer, "external fake")
        self.assertEqual(fix_answer, "none (the use 'workflow-fix' is off)")
        self.assertEqual(self.run_peer_command(["enable", "workflow-fix"])[0], 0)
        fix_answer = self.run_peer_command([*choose_arguments, "--use", "workflow-fix"])[1]
        self.assertEqual(fix_answer.strip(), "external fake")

    def test_same_harness_switch(self) -> None:
        """Allowing the same harness lets a session ask its own kind, and denying takes it back."""
        self.write_settings({"peers": {"fake": self.fake_peer("stdout")}, "uses": {"opinion": {"peer": "fake"}}})
        choose_arguments = ["choose", "--use", "opinion", "--mode", "read", "--host", "fake"]
        same_harness_answer = self.run_peer_command(choose_arguments)[1]
        self.assertEqual(same_harness_answer.strip(), "none (fake is the harness that is asking)")
        self.run_peer_command(["same-harness", "opinion", "allow"])
        self.assertEqual(self.run_peer_command(choose_arguments)[1].strip(), "external fake")
        self.run_peer_command(["same-harness", "opinion", "deny"])
        self.assertEqual(self.read_settings()["uses"]["opinion"], {"peer": "fake", "allowSameHarness": False})

    def test_changes_are_refused_without_usable_settings(self) -> None:
        """Without settings, or with settings that cannot be read, nothing is written."""
        for command_line in (["use", "opinion", "none"], ["enable", "opinion"], ["same-harness", "opinion", "allow"]):
            with self.subTest(command_line=command_line):
                exit_code, _output_text, error_text = self.run_peer_command(command_line)
                self.assertEqual(exit_code, 2)
                self.assertIn("run 'peer.py init' first", error_text)
                self.assertFalse(self.settings_path.exists())

        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_text("{ broken", encoding="utf-8")
        exit_code, _output_text, error_text = self.run_peer_command(["disable", "opinion"])
        self.assertEqual(exit_code, 2)
        self.assertIn("cannot be read", error_text)
        self.assertEqual(self.settings_path.read_text(encoding="utf-8"), "{ broken")


class HarnessOverrideCommandTests(IsolatedTestCase):
    """use and same-harness with --host, and how the status shows the overrides."""

    def setUp(self) -> None:
        """Write settings with a fake peer of each of two harnesses, and the use "opinion" going to the first."""
        super().setUp()
        self.write_settings(
            {
                "peers": {
                    "alpha": self.fake_peer("stdout", harness="alpha"),
                    "beta": self.fake_peer("stdout", harness="beta"),
                },
                "uses": {"opinion": {"peer": "alpha"}},
            },
        )

    def _answer(self, host_harness: str) -> str:
        """Return who takes a read request of the use "opinion" asked from the given harness."""
        choose_arguments = ["choose", "--use", "opinion", "--mode", "read", "--host", host_harness]
        return self.run_peer_command(choose_arguments)[1].strip()

    def test_host_peers_change_one_harness_only(self) -> None:
        """Peers set with --host go to the override of that harness; other harnesses keep the use's peers."""
        self.assertEqual(self._answer("alpha"), "none (alpha is the harness that is asking)")
        self.assertEqual(self.run_peer_command(["use", "opinion", "beta", "alpha", "--host", "alpha"])[0], 0)
        self.assertEqual(
            self.read_settings()["uses"]["opinion"],
            {"peer": "alpha", "byHarness": {"alpha": {"peer": ["beta", "alpha"]}}},
        )
        self.assertEqual(self._answer("alpha"), "external beta")
        self.assertEqual(self._answer("beta"), "external alpha")

    def test_host_permission_and_default(self) -> None:
        """same-harness with --host sets the override's permission, and 'default' takes each value back."""
        self.run_peer_command(["same-harness", "opinion", "allow", "--host", "alpha"])
        self.assertEqual(self._answer("alpha"), "external alpha")
        self.run_peer_command(["use", "opinion", "none", "--host", "beta"])
        self.assertEqual(self._answer("beta"), "none (no peer is set for 'opinion')")
        self.assertEqual(
            self.read_settings()["uses"]["opinion"]["byHarness"],
            {"alpha": {"allowSameHarness": True}, "beta": {"peer": None}},
        )
        self.assertEqual(self.run_peer_command(["use", "opinion", "default", "--host", "beta"])[0], 0)
        self.assertEqual(self.run_peer_command(["same-harness", "opinion", "default", "--host", "alpha"])[0], 0)
        self.assertEqual(self.read_settings()["uses"]["opinion"], {"peer": "alpha"})
        self.assertEqual(self._answer("beta"), "external alpha")

    def test_status_shows_the_overrides(self) -> None:
        """Each override is shown under its use, naming the values it leaves to the use."""
        self.run_peer_command(["use", "opinion", "beta", "--host", "alpha"])
        _exit_code, output_text, _error_text = self.run_peer_command(
            ["same-harness", "opinion", "deny", "--host", "beta"],
        )
        self.assertIn("use      : opinion -> alpha (same harness denied; on)\n", output_text)
        self.assertIn("from     : opinion asked from alpha -> beta (same harness as the use)\n", output_text)
        self.assertIn("from     : opinion asked from beta -> the use's peers (same harness denied)\n", output_text)

    def test_default_is_refused_where_it_means_nothing(self) -> None:
        """'default' without --host, or beside peers, and an unknown peer with --host, are refused without writing."""
        settings_text = self.settings_path.read_text(encoding="utf-8")
        for command_line, message in (
            (["use", "opinion", "default"], "'default' needs --host"),
            (["same-harness", "opinion", "default"], "'default' needs --host"),
            (["use", "opinion", "alpha", "default", "--host", "beta"], "'default' cannot be named together with peers"),
            (["use", "opinion", "nobody", "--host", "beta"], "unknown peer 'nobody'"),
            (["same-harness", "opinion", "allow", "--host", ""], "'' is not a name of a harness"),
        ):
            with self.subTest(command_line=command_line):
                exit_code, _output_text, error_text = self.run_peer_command(command_line)
                self.assertEqual(exit_code, 2)
                self.assertIn(message, error_text)
                self.assertEqual(self.settings_path.read_text(encoding="utf-8"), settings_text)


class FieldCommandTests(IsolatedTestCase):
    """The commands on a field of the second opinion, which inherits from "opinion"."""

    def setUp(self) -> None:
        """Write settings with a fake peer of each of two harnesses, and only the use "opinion"."""
        super().setUp()
        self.write_settings(
            {
                "peers": {
                    "alpha": self.fake_peer("stdout", harness="alpha"),
                    "beta": self.fake_peer("stdout", harness="beta"),
                },
                "uses": {"opinion": {"peer": "alpha", "byHarness": {"alpha": {"peer": "beta"}}}},
            },
        )

    def _answer(self, use_name: str, host_harness: str) -> str:
        """Return who takes a read request of a use asked from the given harness."""
        choose_arguments = ["choose", "--use", use_name, "--mode", "read", "--host", host_harness]
        return self.run_peer_command(choose_arguments)[1].strip()

    def test_field_follows_opinion_until_it_is_set(self) -> None:
        """A field answers as "opinion" until it gets its own peers, which leave "opinion" as it is."""
        self.assertEqual(self._answer("opinion-code-review", "alpha"), "external beta")
        self.assertEqual(self._answer("opinion-code-review", "beta"), "external alpha")
        self.assertEqual(self.run_peer_command(["use", "opinion-code-review", "beta"])[0], 0)
        self.assertEqual(self._answer("opinion-code-review", "alpha"), "external beta")
        self.assertEqual(self._answer("opinion-code-review", "beta"), "none (beta is the harness that is asking)")
        self.assertEqual(self._answer("opinion-writing", "beta"), "external alpha")
        self.assertEqual(self._answer("opinion", "beta"), "external alpha")

    def test_default_without_host_gives_a_field_value_back(self) -> None:
        """'default' without --host removes the field's own value; the field leaves the settings when it is empty."""
        self.run_peer_command(["use", "opinion-code-review", "none"])
        self.run_peer_command(["same-harness", "opinion-code-review", "allow"])
        self.assertEqual(self._answer("opinion-code-review", "beta"), "none (no peer is set for 'opinion-code-review')")
        self.assertEqual(
            self.read_settings()["uses"]["opinion-code-review"],
            {"peer": None, "allowSameHarness": True},
        )
        self.assertEqual(self.run_peer_command(["use", "opinion-code-review", "default"])[0], 0)
        self.assertEqual(self._answer("opinion-code-review", "beta"), "external alpha")
        self.assertEqual(self.run_peer_command(["same-harness", "opinion-code-review", "default"])[0], 0)
        self.assertNotIn("opinion-code-review", self.read_settings()["uses"])

    def test_host_overrides_of_a_field(self) -> None:
        """--host on a field changes the field's override only, and 'default' takes it back."""
        self.assertEqual(self.run_peer_command(["use", "opinion-writing", "alpha", "--host", "alpha"])[0], 0)
        self.run_peer_command(["same-harness", "opinion-writing", "allow", "--host", "alpha"])
        self.assertEqual(self._answer("opinion-writing", "alpha"), "external alpha")
        self.assertEqual(self._answer("opinion-code-review", "alpha"), "external beta")
        self.run_peer_command(["use", "opinion-writing", "default", "--host", "alpha"])
        self.run_peer_command(["same-harness", "opinion-writing", "default", "--host", "alpha"])
        self.assertNotIn("opinion-writing", self.read_settings()["uses"])
        self.assertEqual(self._answer("opinion-writing", "alpha"), "external beta")

    def test_switch_of_a_field(self) -> None:
        """A field may be turned off on its own; turning "opinion" off reaches a field without a switch."""
        self.run_peer_command(["disable", "opinion-writing"])
        self.assertEqual(self._answer("opinion-writing", "beta"), "none (the use 'opinion-writing' is off)")
        self.assertEqual(self._answer("opinion-code-review", "beta"), "external alpha")
        self.run_peer_command(["disable", "opinion"])
        self.assertEqual(
            self._answer("opinion-code-review", "beta"),
            "none (the use 'opinion-code-review' is off (inherited from 'opinion'))",
        )

    def test_status_shows_what_a_field_inherits(self) -> None:
        """The status names the values a field inherits, and the known fields the settings do not hold."""
        _exit_code, output_text, _error_text = self.run_peer_command(["same-harness", "opinion-code-review", "deny"])
        self.assertIn(
            "use      : opinion-code-review -> alpha (same harness denied; on; peers, switch as opinion)\n",
            output_text,
        )
        self.assertIn("use      : opinion-writing -> everything as opinion\n", output_text)
        self.assertIn("use      : opinion -> alpha (same harness denied; on)\n", output_text)

    def test_default_is_still_refused_for_uses_that_inherit_nothing(self) -> None:
        """'default' without --host on a use that inherits nothing is refused without writing."""
        settings_text = self.settings_path.read_text(encoding="utf-8")
        for command_line in (["use", "work", "default"], ["same-harness", "opinion", "default"]):
            with self.subTest(command_line=command_line):
                exit_code, _output_text, error_text = self.run_peer_command(command_line)
                self.assertEqual(exit_code, 2)
                self.assertIn("'default' needs --host, or a use that inherits", error_text)
                self.assertEqual(self.settings_path.read_text(encoding="utf-8"), settings_text)


class RoutingJsonCommandTests(IsolatedTestCase):
    """routing and set-routing: the JSON a settings screen reads and the changes it writes."""

    def setUp(self) -> None:
        """Write settings with a fake peer of each of two harnesses and a key the changes must keep."""
        super().setUp()
        self.write_settings(
            {
                "peers": {
                    "alpha": self.fake_peer("stdout", harness="alpha"),
                    "beta": self.fake_peer("stdout", harness="beta"),
                },
                "uses": {"opinion": {"peer": "alpha", "note": "kept"}},
                "keepRuns": 7,
            },
        )

    def _set_routing(self, input_text: str) -> tuple[int, str, str]:
        """Run set-routing with the given text on standard input."""
        return self.run_peer_command(["set-routing"], input_text)

    def test_routing_prints_the_settings_as_json(self) -> None:
        """routing prints the peers, the harnesses and the uses, the known ones first."""
        exit_code, output_text, _error_text = self.run_peer_command(["routing"])
        self.assertEqual(exit_code, 0)
        document = json.loads(output_text)
        self.assertEqual(document["settings"]["path"], str(self.settings_path))
        self.assertTrue(document["settings"]["canBeWritten"])
        self.assertEqual([peer_entry["name"] for peer_entry in document["peers"]], ["alpha", "beta"])
        self.assertTrue(document["peers"][0]["isFound"])
        self.assertEqual(document["harnesses"], ["alpha", "beta"])
        self.assertEqual(
            [use_entry["name"] for use_entry in document["uses"]],
            [known_use.name for known_use in peer_settings.KNOWN_USES],
        )
        self.assertEqual(document["uses"][0]["peer"], ["alpha"])

    def test_routing_describes_the_named_harnesses_and_the_template_peers(self) -> None:
        """--harness adds an asking harness, and the template's peers the settings lack are listed apart."""
        exit_code, output_text, _error_text = self.run_peer_command(
            ["routing", "--harness", "copilot", "--harness", "alpha"],
        )
        self.assertEqual(exit_code, 0)
        document = json.loads(output_text)
        self.assertEqual(document["harnesses"], ["alpha", "beta", "copilot"])
        self.assertIn("copilot", document["uses"][0]["effectiveByHarness"])
        self.assertEqual(
            sorted(peer_entry["name"] for peer_entry in document["availablePeers"]),
            sorted(peer_settings.load_template()),
        )

    def test_set_routing_adds_the_definition_of_a_template_peer(self) -> None:
        """Choosing a peer only the template defines copies its definition, and leaves the other peers alone."""
        stored_peers = self.read_settings()["peers"]
        exit_code, output_text, error_text = self.run_peer_command(
            ["set-routing", "--harness", "gamma"],
            json.dumps({"changes": [{"use": "work", "peer": ["copilot"]}]}),
        )
        self.assertEqual((exit_code, error_text), (0, ""))
        self.assertEqual(
            self.read_settings()["peers"],
            {**stored_peers, "copilot": peer_settings.load_template()["copilot"]},
        )
        document = json.loads(output_text)
        self.assertIn("gamma", document["harnesses"])
        self.assertNotIn("copilot", [peer_entry["name"] for peer_entry in document["availablePeers"]])

    def test_set_routing_writes_every_change_and_prints_the_result(self) -> None:
        """The changes are written together, the other keys are kept, and the new routing is printed."""
        changes = {
            "changes": [
                {"use": "opinion", "harness": "alpha", "peer": ["beta"], "allowSameHarness": False},
                {"use": "work", "peer": ["beta", "alpha"], "enabled": True},
            ],
        }
        exit_code, output_text, error_text = self._set_routing(json.dumps(changes))
        self.assertEqual((exit_code, error_text), (0, ""))
        stored_settings = self.read_settings()
        self.assertEqual(stored_settings["keepRuns"], 7)
        self.assertEqual(
            stored_settings["uses"],
            {
                "opinion": {
                    "peer": "alpha",
                    "note": "kept",
                    "byHarness": {"alpha": {"peer": "beta", "allowSameHarness": False}},
                },
                "work": {"peer": ["beta", "alpha"], "enabled": True},
            },
        )
        opinion_entry = json.loads(output_text)["uses"][0]
        self.assertEqual(opinion_entry["byHarness"], {"alpha": {"peer": ["beta"], "allowSameHarness": False}})
        self.assertEqual(
            self.run_peer_command(["choose", "--use", "opinion", "--mode", "read", "--host", "alpha"])[1].strip(),
            "external beta",
        )
        exit_code, _output_text, _error_text = self._set_routing(
            json.dumps({"changes": [{"use": "opinion", "harness": "alpha", "inherit": True}]}),
        )
        self.assertEqual(exit_code, 0)
        self.assertEqual(self.read_settings()["uses"]["opinion"], {"peer": "alpha", "note": "kept"})

    def test_set_routing_gives_a_field_back_to_opinion(self) -> None:
        """A field set through set-routing is marked as its own, and "inherit" gives it back to "opinion"."""
        exit_code, output_text, error_text = self._set_routing(
            json.dumps({"changes": [{"use": "opinion-code-review", "peer": ["beta"], "enabled": False}]}),
        )
        self.assertEqual((exit_code, error_text), (0, ""))
        field_entry = next(
            use_entry for use_entry in json.loads(output_text)["uses"] if use_entry["name"] == "opinion-code-review"
        )
        self.assertEqual(
            field_entry["valueFrom"],
            {"peer": "use", "allowSameHarness": "inherited", "enabled": "use"},
        )
        exit_code, output_text, _error_text = self._set_routing(
            json.dumps({"changes": [{"use": "opinion-code-review", "inherit": True}]}),
        )
        self.assertEqual(exit_code, 0)
        self.assertNotIn("opinion-code-review", self.read_settings()["uses"])
        field_entry = next(
            use_entry for use_entry in json.loads(output_text)["uses"] if use_entry["name"] == "opinion-code-review"
        )
        self.assertEqual(
            (field_entry["isStored"], field_entry["peer"], field_entry["inheritsFrom"]),
            (False, ["alpha"], "opinion"),
        )

    def test_set_routing_refuses_bad_input_without_writing(self) -> None:
        """Input that is not JSON, malformed changes, and a change that cannot be made write nothing at all."""
        settings_text = self.settings_path.read_text(encoding="utf-8")
        cases = (
            ("{ not json", "the input is not JSON"),
            ("[]", "the input is not a JSON object"),
            (json.dumps({"changes": [{"use": "opinion", "peers": ["beta"]}]}), "unknown key 'peers'"),
            (
                json.dumps(
                    {
                        "changes": [
                            {"use": "work", "peer": ["beta"]},
                            {"use": "opinion", "harness": "alpha", "peer": ["nobody"]},
                        ],
                    },
                ),
                "unknown peer 'nobody'",
            ),
        )
        for input_text, message in cases:
            with self.subTest(input_text=input_text):
                exit_code, output_text, error_text = self._set_routing(input_text)
                self.assertEqual((exit_code, output_text), (2, ""))
                self.assertIn(message, error_text)
                self.assertIn("nothing was written", error_text)
                self.assertEqual(self.settings_path.read_text(encoding="utf-8"), settings_text)

    def test_set_routing_needs_usable_settings(self) -> None:
        """Without settings, or with settings that cannot be read, set-routing writes nothing."""
        valid_input = json.dumps({"changes": [{"use": "opinion", "enabled": False}]})
        self.settings_path.unlink()
        exit_code, _output_text, error_text = self._set_routing(valid_input)
        self.assertEqual(exit_code, 2)
        self.assertIn("run 'peer.py init' first", error_text)
        self.assertFalse(self.settings_path.exists())
        self.settings_path.write_text("{ broken", encoding="utf-8")
        exit_code, _output_text, error_text = self._set_routing(valid_input)
        self.assertEqual(exit_code, 2)
        self.assertIn("cannot be read", error_text)
        self.assertEqual(self.settings_path.read_text(encoding="utf-8"), "{ broken")

    def test_routing_without_settings(self) -> None:
        """Before init, routing still prints the known uses, and says the settings cannot be written."""
        self.settings_path.unlink()
        exit_code, output_text, _error_text = self.run_peer_command(["routing"])
        self.assertEqual(exit_code, 0)
        document = json.loads(output_text)
        self.assertEqual((document["settings"]["exists"], document["settings"]["canBeWritten"]), (False, False))
        self.assertEqual(len(document["uses"]), len(peer_settings.KNOWN_USES))


class RunCommandTests(IsolatedTestCase):
    """run, from the choice to the report."""

    def setUp(self) -> None:
        """Create a project folder for the runs."""
        super().setUp()

        # Folder the peers work in.
        self.project_root = self.temporary_root / "project"
        self.project_root.mkdir()

    def _use_fake_peer(self, behaviour: str, last_message: str = "stdout", **settings: object) -> None:
        """Write settings whose uses "opinion" and "work" go to a fake peer that behaves as told."""
        stored_peer = self.fake_peer(behaviour, last_message=last_message)
        self.write_settings(
            {
                "peers": {"fake": stored_peer},
                "uses": {"opinion": {"peer": "fake"}, "work": {"peer": "fake"}},
                **settings,
            },
        )

    def _run(self, use_name: str, mode: str, prompt: str = "日本語の問い", *extra: str) -> tuple[int, str, str]:
        """Run peer.py run for the project root; return the exit code and both outputs."""
        arguments = [
            "run",
            "--use",
            use_name,
            "--mode",
            mode,
            "--host",
            "claude",
            "--project-root",
            str(self.project_root),
        ]
        return self.run_peer_command([*arguments, *extra], prompt)

    def _run_folder(self, output_text: str) -> Path:
        """Return the run folder the report names."""
        log_line = next(line for line in output_text.splitlines() if line.startswith("log: "))
        return Path(log_line[len("log: "):])

    def test_read_request_reports_the_last_message(self) -> None:
        """A read request prints the header, the log folder and the last message, and no changes."""
        self._use_fake_peer("file", last_message="file")
        exit_code, output_text, _error_text = self._run("opinion", "read")
        self.assertEqual(exit_code, 0)
        output_lines = output_text.splitlines()
        self.assertEqual(output_lines[0], "peer: fake (read, exit 0)")
        self.assertTrue(output_lines[1].startswith("log: "))
        self.assertEqual(output_lines[2:], ["--- last message ---", "answer from file: 日本語の問い"])
        run_folder = self._run_folder(output_text)
        self.assertEqual(run_folder.parent, self.runs_directory)
        self.assertEqual((run_folder / "prompt.md").read_text(encoding="utf-8"), "日本語の問い")
        run_record = json.loads((run_folder / "run.json").read_text(encoding="utf-8"))
        self.assertEqual(
            (run_record["use"], run_record["peer"], run_record["mode"], run_record["exitCode"], run_record["stopped"]),
            ("opinion", "fake", "read", 0, False),
        )
        self.assertEqual(
            run_record["changes"],
            {"tracked": False, "note": "(not a git work tree: changes were not tracked)"},
        )
        self.assertIsNone(run_record["changedDuringRead"])
        self.assertIn(str(run_folder / "last-message.md"), run_record["command"])
        self.assertNotIn("日本語の問い", json.dumps(run_record["command"], ensure_ascii=False))

    def test_exit_code_of_the_peer_is_passed_on(self) -> None:
        """The exit code of the peer is the exit code of the request, and the answer is still shown."""
        stored_peer = self.fake_peer("stream-json", last_message="stream-json", extra_arguments=("--exit-code", "7"))
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"opinion": {"peer": "fake"}}})
        exit_code, output_text, _error_text = self._run("opinion", "read")
        self.assertEqual(exit_code, 7)
        self.assertIn("peer: fake (read, exit 7)", output_text)
        self.assertIn("final answer: 日本語の問い", output_text)

    def test_missing_last_message_is_said(self) -> None:
        """A peer that wrote no last message is reported as such."""
        self._use_fake_peer("stdout", last_message="file")
        _exit_code, output_text, _error_text = self._run("opinion", "read")
        self.assertIn("--- last message ---\n(no last message; see output.log)", output_text)

    def test_run_without_a_peer_is_refused(self) -> None:
        """A request without a peer starts nothing and says why."""
        self.write_settings({"peers": {}, "uses": {}})
        exit_code, output_text, error_text = self._run("opinion", "read")
        self.assertEqual((exit_code, output_text), (2, ""))
        self.assertIn("error: no peer to run: no peer is set for 'opinion'", error_text)
        self.assertEqual(self.run_folders(), [])

    def test_empty_prompt_is_refused(self) -> None:
        """Nothing is started without a prompt."""
        self._use_fake_peer("stdout")
        exit_code, _output_text, error_text = self._run("opinion", "read", "  \n")
        self.assertEqual(exit_code, 2)
        self.assertIn("the prompt on standard input is empty", error_text)

    def test_silent_peer_is_stopped_with_exit_code_124(self) -> None:
        """A peer that stays silent is stopped, and the report and the record say so."""
        self._use_fake_peer("silent", idleTimeoutSeconds=1)
        exit_code, output_text, _error_text = self._run("opinion", "read")
        self.assertEqual(exit_code, 124)
        self.assertIn("peer: fake (read, exit 124, stopped after 1 s without output)", output_text)
        run_record = json.loads((self._run_folder(output_text) / "run.json").read_text(encoding="utf-8"))
        self.assertTrue(run_record["stopped"])

    def test_record_of_a_finished_run_has_a_heartbeat(self) -> None:
        """The record of a run that ended carries the heartbeat it wrote while running."""
        self._use_fake_peer("stdout")
        _exit_code, output_text, _error_text = self._run("opinion", "read")
        run_record = json.loads((self._run_folder(output_text) / "run.json").read_text(encoding="utf-8"))
        self.assertIsInstance(run_record["heartbeatAt"], str)
        self.assertIsNotNone(run_record["endedAt"])

    def test_record_left_open_by_a_killed_run_is_closed_by_the_next(self) -> None:
        """A record that never ended and shows no recent heartbeat is closed as interrupted by the next run."""
        self._use_fake_peer("stdout")
        abandoned_folder = self.runs_directory / "20260101-120000-work-fake-99999"
        abandoned_folder.mkdir(parents=True)
        abandoned_record = {
            "startedAt": "2026-01-01T12:00:00+00:00",
            "heartbeatAt": "2026-01-01T12:00:30+00:00",
            "endedAt": None,
            "exitCode": None,
        }
        (abandoned_folder / "run.json").write_text(json.dumps(abandoned_record), encoding="utf-8")
        self.assertEqual(self._run("opinion", "read")[0], 0)
        closed_record = json.loads((abandoned_folder / "run.json").read_text(encoding="utf-8"))
        self.assertEqual(
            (closed_record["endedAt"], closed_record["interrupted"], closed_record["abandoned"]),
            ("2026-01-01T12:00:30+00:00", True, True),
        )
        self.assertIsNone(closed_record["exitCode"])

    def test_old_records_are_pruned(self) -> None:
        """Only the configured number of run folders is kept."""
        self._use_fake_peer("stdout", keepRuns=2)
        for _ in range(3):
            self.assertEqual(self._run("opinion", "read")[0], 0)

        self.assertEqual(len(self.run_folders()), 2)

    def test_project_root_defaults_to_the_git_root(self) -> None:
        """Without a project root, the peer works in the root of the repository of this directory."""
        initialize_repository(self.project_root, {"src/code.txt": "code\n"})
        self._use_fake_peer("stdout")
        previous_directory = Path.cwd()
        os.chdir(self.project_root / "src")
        self.addCleanup(os.chdir, previous_directory)
        exit_code, output_text, _error_text = self.run_peer_command(
            ["run", "--use", "opinion", "--mode", "read", "--host", "claude"],
            "question",
        )
        self.assertEqual(exit_code, 0)
        output_log = (self._run_folder(output_text) / "output.log").read_text(encoding="utf-8")
        peer_report = json.loads(output_log.splitlines()[0])
        self.assertEqual(Path(peer_report["cwd"]).resolve(), self.project_root.resolve())

    def test_peer_started_through_the_install_selection(self) -> None:
        """A peer whose command is a name is started with the command line the install selection gives it."""
        stored_peer = self.fake_peer("stdout")
        stored_peer["command"] = "fakepeer"
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"opinion": {"peer": "fake"}}})
        selection_path = self.user_data_directory / "config" / "deploy.json"
        selection_path.write_text(
            json.dumps({"commands": {"fakepeer": [sys.executable, str(self.fake_peer_path)]}}),
            encoding="utf-8",
        )
        exit_code, output_text, _error_text = self._run("opinion", "read")
        self.assertEqual(exit_code, 0)
        self.assertIn("plain answer: 日本語の問い", output_text)

    def test_write_request_summarizes_the_changes(self) -> None:
        """A write request holds the lease, and reports what the peer changed and what lies outside the scope."""
        initialize_repository(self.project_root, {"src/code.txt": "code\n", "docs/guide.txt": "guide\n"})
        log_path = self.install_fake_launcher()
        stored_peer = self.fake_peer(
            "edit",
            extra_arguments=("--write", "src/code.txt=new|lines|", "--write", "docs/guide.txt=changed|"),
        )
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"work": {"peer": "fake"}}})
        exit_code, output_text, _error_text = self._run("work", "write", "change the code", "--scope", "src")
        self.assertEqual(exit_code, 0)
        changes_text = output_text.split("--- changes ---\n", 1)[1]
        self.assertEqual(
            changes_text.splitlines(),
            [
                "changed: 2 file(s)",
                "  M docs/guide.txt (+1/-1)",
                "  M src/code.txt (+2/-1)",
                "outside scope: 1",
                "  docs/guide.txt",
            ],
        )
        run_record = json.loads((self._run_folder(output_text) / "run.json").read_text(encoding="utf-8"))
        self.assertEqual(run_record["changes"]["outsideScope"], ["docs/guide.txt"])
        commands = [
            next(word for word in call if word in ("acquire", "release"))
            for call in read_launcher_calls(log_path)
        ]
        self.assertEqual(commands, ["acquire", "release"])

    def test_write_request_reports_a_commit(self) -> None:
        """A peer that commits is caught by the moved HEAD."""
        initialize_repository(self.project_root, {"code.txt": "code\n"})
        stored_peer = self.fake_peer("edit", extra_arguments=("--write", "code.txt=new|", "--commit"))
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"work": {"peer": "fake"}}})
        _exit_code, output_text, _error_text = self._run("work", "write", "change the code")
        self.assertIn("(the peer must not commit)", output_text)
        self.assertIn("  M code.txt (+1/-1)", output_text)

    def test_write_request_outside_git_is_not_tracked(self) -> None:
        """Outside a git work tree the changes are not tracked, and the report says so."""
        self._use_fake_peer("stdout")
        exit_code, output_text, _error_text = self._run("work", "write", "change something")
        self.assertEqual(exit_code, 0)
        self.assertTrue(output_text.endswith("--- changes ---\n(not a git work tree: changes were not tracked)\n"))

    def test_busy_repository_starts_nothing(self) -> None:
        """When another work request holds the repository, the peer is not started."""
        initialize_repository(self.project_root, {"code.txt": "code\n"})
        self.install_fake_launcher(acquire_exit_code=3)
        stored_peer = self.fake_peer("edit", extra_arguments=("--write", "code.txt=changed|"))
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"work": {"peer": "fake"}}})
        exit_code, output_text, error_text = self._run("work", "write", "change the code")
        self.assertEqual((exit_code, output_text), (3, ""))
        self.assertIn("error: another work request is running in this repository", error_text)
        self.assertEqual((self.project_root / "code.txt").read_text(encoding="utf-8"), "code\n")
        self.assertEqual(self.run_folders(), [])

    def test_read_request_warns_when_the_work_tree_changes(self) -> None:
        """A read request whose peer writes a file reports a warning and records it, and keeps the exit code."""
        initialize_repository(self.project_root, {"code.txt": "code\n"})
        (self.project_root / "code.txt").write_text("changed by the session before\n", encoding="utf-8")
        stored_peer = self.fake_peer(
            "edit",
            extra_arguments=("--write", "notes.txt=written by the peer|", "--exit-code", "5"),
        )
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"opinion": {"peer": "fake"}}})
        exit_code, output_text, _error_text = self._run("opinion", "read", "read the code")
        self.assertEqual(exit_code, 5)
        self.assertEqual(
            output_text.splitlines()[0],
            "peer: fake (read, exit 5; WARNING: the work tree changed, see the warning below)",
        )
        self.assertNotIn("--- changes ---", output_text)
        warning_text = output_text.split("--- warning: the work tree changed during a read-only request ---\n", 1)[1]
        warning_lines = warning_text.splitlines()
        self.assertIn("by the peer or by other work in the same work tree", warning_lines[0])
        self.assertIn("Nothing was undone.", warning_lines[0])
        self.assertEqual(warning_lines[1:], ["changed: 1 file(s)", "  A notes.txt"])
        run_record = json.loads((self._run_folder(output_text) / "run.json").read_text(encoding="utf-8"))
        self.assertTrue(run_record["changedDuringRead"])
        self.assertEqual([changed["path"] for changed in run_record["changes"]["changed"]], ["notes.txt"])
        self.assertEqual(run_record["exitCode"], 5)

    def test_read_request_warns_of_a_moved_head(self) -> None:
        """A commit made during a read request is in the warning, without blaming the peer alone."""
        initialize_repository(self.project_root, {"code.txt": "code\n"})
        stored_peer = self.fake_peer("edit", extra_arguments=("--write", "code.txt=new|", "--commit"))
        self.write_settings({"peers": {"fake": stored_peer}, "uses": {"opinion": {"peer": "fake"}}})
        _exit_code, output_text, _error_text = self._run("opinion", "read", "read the code")
        self.assertIn("--- warning: the work tree changed during a read-only request ---", output_text)
        self.assertIn("  M code.txt (+1/-1)", output_text)
        self.assertIn("(a commit by the peer, or by other work in the same work tree)", output_text)
        self.assertNotIn("(the peer must not commit)", output_text)

    def test_read_request_without_changes_has_no_warning(self) -> None:
        """A read request whose peer writes nothing reports no warning, even with changes made before it."""
        initialize_repository(self.project_root, {"code.txt": "code\n"})
        (self.project_root / "code.txt").write_text("changed by the session before\n", encoding="utf-8")
        (self.project_root / "draft.txt").write_text("untracked before\n", encoding="utf-8")
        self._use_fake_peer("file", last_message="file")
        exit_code, output_text, _error_text = self._run("opinion", "read")
        self.assertEqual(exit_code, 0)
        output_lines = output_text.splitlines()
        self.assertEqual(output_lines[0], "peer: fake (read, exit 0)")
        self.assertEqual(output_lines[2:], ["--- last message ---", "answer from file: 日本語の問い"])
        run_record = json.loads((self._run_folder(output_text) / "run.json").read_text(encoding="utf-8"))
        self.assertIs(run_record["changedDuringRead"], False)
        self.assertEqual(run_record["changes"]["changed"], [])

    def test_read_request_takes_no_lease(self) -> None:
        """Only a write request asks for the lease."""
        log_path = self.install_fake_launcher(acquire_exit_code=3)
        self._use_fake_peer("stdout")
        self.assertEqual(self._run("opinion", "read")[0], 0)
        self.assertEqual(read_launcher_calls(log_path), [])


if __name__ == "__main__":
    unittest.main()
