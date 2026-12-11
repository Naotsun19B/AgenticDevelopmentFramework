"""Tests of reading the settings, understanding a peer, and resolving its command line.

Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from typing import Final

from peer_fixtures import IsolatedTestCase

import peer_settings  # noqa: E402  (the fixtures put the scripts on the import path)

# A project root that stands for any project in the tests.
SAMPLE_PROJECT_ROOT: Final = Path("D:/Projects/Sample")


class LoadSettingsTests(IsolatedTestCase):
    """How the settings file is found and read."""

    def test_missing_file_is_reported_as_missing(self) -> None:
        """Without a file the settings are empty and nothing may be written back."""
        loaded_settings = peer_settings.load_settings()
        self.assertEqual((loaded_settings.exists, loaded_settings.problem, loaded_settings.content), (False, "", {}))
        self.assertFalse(loaded_settings.can_be_written)
        self.assertEqual(loaded_settings.path, self.settings_path)

    def test_broken_file_is_empty_and_not_writable(self) -> None:
        """A file that is not JSON is treated as empty, and the problem is kept for the status."""
        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_text("{ broken", encoding="utf-8")
        loaded_settings = peer_settings.load_settings()
        self.assertTrue(loaded_settings.exists)
        self.assertIn("not readable as JSON", loaded_settings.problem)
        self.assertEqual(loaded_settings.content, {})
        self.assertFalse(loaded_settings.can_be_written)

    def test_file_that_is_not_an_object_is_empty(self) -> None:
        """A JSON list at the top level is not settings."""
        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_text("[1, 2]", encoding="utf-8")
        self.assertEqual(peer_settings.load_settings().problem, "the top level is not an object")

    def test_file_with_a_byte_order_mark_is_read(self) -> None:
        """An editor that writes a byte order mark does not break the settings."""
        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_bytes(b"\xef\xbb\xbf" + json.dumps({"uses": {}}).encode("utf-8"))
        loaded_settings = peer_settings.load_settings()
        self.assertEqual((loaded_settings.problem, loaded_settings.content), ("", {"uses": {}}))
        self.assertTrue(loaded_settings.can_be_written)

    def test_numbers_fall_back_to_their_defaults(self) -> None:
        """Values that are not positive numbers give the defaults."""
        for stored_value in (None, 0, -5, "600", True):
            with self.subTest(stored_value=stored_value):
                content = {"idleTimeoutSeconds": stored_value, "keepRuns": stored_value}
                self.assertEqual(peer_settings.idle_timeout_seconds(content), 600.0)
                self.assertEqual(peer_settings.keep_runs(content), 50)

        self.assertEqual(peer_settings.idle_timeout_seconds({"idleTimeoutSeconds": 1.5}), 1.5)
        self.assertEqual(peer_settings.keep_runs({"keepRuns": 3}), 3)


class PeerDefinitionTests(unittest.TestCase):
    """How one stored peer is understood."""

    def test_full_definition_is_understood(self) -> None:
        """Every key of a complete definition is taken over."""
        peer = peer_settings.parse_peer(
            "codex",
            {
                "harness": "codex",
                "command": "codex",
                "readArguments": ["exec", "-"],
                "writeArguments": ["exec", "--write", "-"],
                "lastMessage": "file",
            },
        )
        self.assertIsNotNone(peer)
        assert peer is not None
        self.assertEqual(peer.harness, "codex")
        self.assertEqual(peer.command, "codex")
        self.assertEqual(peer.arguments_for("read"), ("exec", "-"))
        self.assertEqual(peer.arguments_for("write"), ("exec", "--write", "-"))
        self.assertEqual(peer.last_message, "file")

    def test_unusable_values_are_left_out(self) -> None:
        """Arguments that are not a non-empty list of strings make the peer unusable in that direction."""
        peer = peer_settings.parse_peer(
            "odd",
            {
                "harness": 5,
                "command": ["tool", ""],
                "readArguments": [],
                "writeArguments": ["-", 3],
                "lastMessage": "x",
            },
        )
        assert peer is not None
        self.assertIsNone(peer.harness)
        self.assertIsNone(peer.command)
        self.assertIsNone(peer.read_arguments)
        self.assertIsNone(peer.write_arguments)
        self.assertEqual(peer.last_message, "stdout")

    def test_definition_that_is_not_an_object_is_no_peer(self) -> None:
        """A peer written as a string is not understood."""
        self.assertIsNone(peer_settings.parse_peer("odd", "codex exec"))

    def test_use_settings_have_safe_defaults(self) -> None:
        """A use the settings do not name goes nowhere, is on, and keeps away from the asking harness."""
        use = peer_settings.use_settings({}, "opinion")
        self.assertEqual((use.peer_names, use.allows_same_harness, use.is_enabled), ((), False, True))
        content = {"uses": {"opinion": {"peer": "codex", "allowSameHarness": "yes", "enabled": 0}}}
        use = peer_settings.use_settings(content, "opinion")
        self.assertEqual((use.peer_names, use.allows_same_harness, use.is_enabled), (("codex",), False, True))
        content = {"uses": {"opinion": {"peer": "codex", "allowSameHarness": True, "enabled": False}}}
        use = peer_settings.use_settings(content, "opinion")
        self.assertEqual((use.allows_same_harness, use.is_enabled), (True, False))

    def test_use_peer_may_be_a_list_in_order(self) -> None:
        """A list of names keeps its order without repeats; a list with anything but names names no peer."""
        content = {"uses": {"opinion": {"peer": ["codex", "claude", "codex"]}}}
        self.assertEqual(peer_settings.use_settings(content, "opinion").peer_names, ("codex", "claude"))
        for stored_peer in ([], ["codex", ""], ["codex", 3], "", 7):
            with self.subTest(stored_peer=stored_peer):
                content = {"uses": {"opinion": {"peer": stored_peer}}}
                self.assertEqual(peer_settings.use_settings(content, "opinion").peer_names, ())


class HarnessOverrideSettingsTests(unittest.TestCase):
    """How the overrides of the asking harnesses are read and resolved."""

    def test_overrides_keep_what_they_leave_out_open(self) -> None:
        """A key an override leaves out is None; one it holds is read as the use's own key would be."""
        content = {
            "uses": {
                "opinion": {
                    "peer": "alpha",
                    "byHarness": {
                        "alpha": {"peer": ["beta", "gamma"]},
                        "beta": {"allowSameHarness": True},
                        "gamma": {"peer": None, "allowSameHarness": "yes"},
                        "": {"peer": "alpha"},
                        "delta": "beta",
                    },
                },
            },
        }
        self.assertEqual(
            peer_settings.harness_overrides(content, "opinion"),
            {
                "alpha": peer_settings.HarnessOverride(peer_names=("beta", "gamma"), allows_same_harness=None),
                "beta": peer_settings.HarnessOverride(peer_names=None, allows_same_harness=True),
                "gamma": peer_settings.HarnessOverride(peer_names=(), allows_same_harness=False),
            },
        )
        self.assertEqual(peer_settings.harness_overrides(content, "work"), {})

    def test_use_settings_resolve_the_asking_harness(self) -> None:
        """The values of the asking harness's override replace the use's; the switch stays the use's."""
        content = {
            "uses": {
                "opinion": {
                    "peer": "alpha",
                    "allowSameHarness": True,
                    "enabled": False,
                    "byHarness": {"alpha": {"peer": "beta"}, "beta": {"allowSameHarness": False}},
                },
            },
        }
        cases = (
            (None, ("alpha",), True),
            ("alpha", ("beta",), True),
            ("beta", ("alpha",), False),
            ("gamma", ("alpha",), True),
        )
        for host_harness, peer_names, allows_same_harness in cases:
            with self.subTest(host_harness=host_harness):
                use = peer_settings.use_settings(content, "opinion", host_harness)
                self.assertEqual(
                    (use.peer_names, use.allows_same_harness, use.is_enabled),
                    (peer_names, allows_same_harness, False),
                )

    def test_known_uses_are_distinct_and_have_a_direction(self) -> None:
        """Every known use has its own name and one of the directions of a request."""
        names = [known_use.name for known_use in peer_settings.KNOWN_USES]
        self.assertEqual(len(names), len(set(names)))
        self.assertIn("opinion", names)
        for known_use in peer_settings.KNOWN_USES:
            with self.subTest(use=known_use.name):
                self.assertIn(known_use.mode, peer_settings.MODES)
                self.assertNotEqual(known_use.description, "")


class FieldInheritanceTests(unittest.TestCase):
    """How a field of the second opinion takes what it does not hold from "opinion"."""

    def _resolved(self, content: dict[str, object], use_name: str, host_harness: str | None) -> tuple[object, ...]:
        """Return the values of a use for a request from a harness, each followed by where it came from."""
        use = peer_settings.use_settings(content, use_name, host_harness)
        return (
            use.peer_names,
            use.peer_source,
            use.allows_same_harness,
            use.same_harness_source,
            use.is_enabled,
            use.enabled_source,
        )

    def test_known_fields_read_and_inherit_from_opinion(self) -> None:
        """The fields of code reviews and of article reviews are known, read-only, and inherit from "opinion"."""
        known_uses = {known_use.name: known_use for known_use in peer_settings.KNOWN_USES}
        for field_name in ("opinion-code-review", "opinion-writing"):
            with self.subTest(field_name=field_name):
                self.assertEqual(known_uses[field_name].mode, peer_settings.MODE_READ)
                self.assertEqual(peer_settings.parent_use(field_name), "opinion")

    def test_only_fields_of_the_second_opinion_inherit(self) -> None:
        """A use inherits only when its name is "opinion-" followed by a field."""
        cases = (
            ("opinion", None),
            ("opinion-code-review", "opinion"),
            ("opinion-design", "opinion"),
            ("opinion-", None),
            ("opinionated", None),
            ("work", None),
            ("workflow-fix", None),
        )
        for use_name, inherits_from in cases:
            with self.subTest(use_name=use_name):
                self.assertEqual(peer_settings.parent_use(use_name), inherits_from)

    def test_field_without_an_item_routes_as_opinion(self) -> None:
        """Settings that hold only "opinion" give a field the values of "opinion" for every asking harness."""
        content = {
            "uses": {
                "opinion": {
                    "peer": "alpha",
                    "allowSameHarness": True,
                    "enabled": False,
                    "byHarness": {"alpha": {"peer": ["beta"]}, "beta": {"allowSameHarness": False}},
                },
            },
        }
        for host_harness in (None, "alpha", "beta", "gamma"):
            with self.subTest(host_harness=host_harness):
                opinion_use = peer_settings.use_settings(content, "opinion", host_harness)
                field_use = peer_settings.use_settings(content, "opinion-code-review", host_harness)
                self.assertEqual(
                    (field_use.peer_names, field_use.allows_same_harness, field_use.is_enabled),
                    (opinion_use.peer_names, opinion_use.allows_same_harness, opinion_use.is_enabled),
                )
                self.assertEqual(
                    (field_use.peer_source, field_use.same_harness_source, field_use.enabled_source),
                    ("inherited", "inherited", "inherited"),
                )
                self.assertEqual(field_use.inherits_from, "opinion")

    def test_field_without_anything_set_is_inherited_defaults(self) -> None:
        """Without "opinion" either, a field has the defaults, which it is said to inherit."""
        self.assertEqual(
            self._resolved({}, "opinion-writing", "alpha"),
            ((), "inherited", False, "inherited", True, "inherited"),
        )
        self.assertEqual(self._resolved({}, "opinion", "alpha"), ((), "use", False, "use", True, "use"))

    def test_field_keys_are_inherited_one_by_one(self) -> None:
        """A field that holds some keys keeps them and inherits the others."""
        content = {
            "uses": {
                "opinion": {"peer": "alpha", "allowSameHarness": True, "enabled": False},
                "opinion-code-review": {"allowSameHarness": False},
            },
        }
        self.assertEqual(
            self._resolved(content, "opinion-code-review", None),
            (("alpha",), "inherited", False, "use", False, "inherited"),
        )

    def test_null_or_unusable_value_of_a_field_is_its_own(self) -> None:
        """A key the field holds counts even when it names no peer, so a field can have none while "opinion" has."""
        content = {
            "uses": {
                "opinion": {"peer": "alpha", "allowSameHarness": True},
                "opinion-code-review": {"peer": None, "allowSameHarness": "yes", "enabled": "on"},
            },
        }
        self.assertEqual(
            self._resolved(content, "opinion-code-review", "alpha"),
            ((), "use", False, "use", True, "use"),
        )

    def test_values_of_a_field_come_before_those_of_opinion(self) -> None:
        """A field's own value applies to every asking harness, even one "opinion" holds an override for."""
        content = {
            "uses": {
                "opinion": {"peer": "alpha", "byHarness": {"beta": {"peer": "gamma", "allowSameHarness": True}}},
                "opinion-code-review": {"peer": "delta"},
            },
        }
        self.assertEqual(
            self._resolved(content, "opinion-code-review", "beta"),
            (("delta",), "use", True, "inherited", True, "inherited"),
        )
        self.assertEqual(
            self._resolved(content, "opinion-code-review", "alpha"),
            (("delta",), "use", False, "inherited", True, "inherited"),
        )

    def test_overrides_are_inherited_harness_by_harness_and_key_by_key(self) -> None:
        """An override of a field replaces only the keys it holds, for its harness only."""
        content = {
            "uses": {
                "opinion": {
                    "peer": "alpha",
                    "byHarness": {"alpha": {"peer": "beta"}, "beta": {"peer": "alpha", "allowSameHarness": True}},
                },
                "opinion-writing": {"byHarness": {"alpha": {"allowSameHarness": True}, "gamma": {"peer": []}}},
            },
        }
        cases = (
            ("alpha", (("beta",), "inherited", True, "harness", True, "inherited")),
            ("beta", (("alpha",), "inherited", True, "inherited", True, "inherited")),
            ("gamma", ((), "harness", False, "inherited", True, "inherited")),
            ("delta", (("alpha",), "inherited", False, "inherited", True, "inherited")),
        )
        for host_harness, resolved_values in cases:
            with self.subTest(host_harness=host_harness):
                self.assertEqual(self._resolved(content, "opinion-writing", host_harness), resolved_values)

    def test_other_uses_inherit_nothing(self) -> None:
        """A use that is not a field of the second opinion never takes the values of "opinion"."""
        content = {"uses": {"opinion": {"peer": "alpha", "enabled": False}}}
        self.assertEqual(self._resolved(content, "work", None), ((), "use", False, "use", True, "use"))
        self.assertIsNone(peer_settings.use_settings(content, "work").inherits_from)


class CommandLineTests(IsolatedTestCase):
    """How the command line of a peer is resolved."""

    def _peer(self, command: object) -> peer_settings.PeerDefinition:
        """Return a peer with the given command setting."""
        peer = peer_settings.parse_peer("sample", {"command": command, "readArguments": ["-"]})
        assert peer is not None
        return peer

    def test_name_uses_the_command_of_the_install_selection(self) -> None:
        """A command line the install selection names for the command is used in place of the name."""
        deploy_commands = {"sample": ("node", "D:/Tools/sample.js")}
        named_command = peer_settings.resolve_command(self._peer("sample"), deploy_commands)
        self.assertEqual(named_command, ("node", "D:/Tools/sample.js"))
        self.assertEqual(peer_settings.resolve_command(self._peer("other"), deploy_commands), ("other",))

    def test_list_is_used_as_it_is(self) -> None:
        """A command written as a list is not looked up in the install selection."""
        deploy_commands = {"sample": ("node", "D:/Tools/sample.js")}
        listed_command = peer_settings.resolve_command(self._peer(["sample", "--flag"]), deploy_commands)
        self.assertEqual(listed_command, ("sample", "--flag"))
        self.assertEqual(peer_settings.resolve_command(self._peer(7), deploy_commands), ())

    def test_install_selection_commands_are_read_leniently(self) -> None:
        """Entries that are not lists of words are left out, and a byte order mark is accepted."""
        selection_path = self.user_data_directory / "config" / "deploy.json"
        selection_path.parent.mkdir(parents=True)
        selection_content = {"commands": {"good": ["node", "tool.js"], "text": "node tool.js", "empty": []}}
        selection_path.write_bytes(b"\xef\xbb\xbf" + json.dumps(selection_content).encode("utf-8"))
        self.assertEqual(peer_settings.load_deploy_commands(), {"good": ("node", "tool.js")})

    def test_missing_install_selection_names_no_command(self) -> None:
        """Without the install selection every name is looked up on the search path."""
        self.assertEqual(peer_settings.load_deploy_commands(), {})

    def test_absolute_program_is_taken_as_it_is(self) -> None:
        """An absolute path is used when the file exists, and never looked up on the search path."""
        self.assertEqual(peer_settings.find_program(sys.executable, lambda _name: None), sys.executable)
        missing_program = str(self.temporary_root / "missing.exe")
        self.assertIsNone(peer_settings.find_program(missing_program, lambda name: f"D:/Tools/{name}"))
        self.assertEqual(peer_settings.find_program("tool", lambda name: f"D:/Tools/{name}"), "D:/Tools/tool")

    def test_placeholders_are_replaced_inside_arguments(self) -> None:
        """Every placeholder is replaced wherever it appears in an argument."""
        last_message_path = SAMPLE_PROJECT_ROOT / "last.md"
        prompt_path = SAMPLE_PROJECT_ROOT / "run" / "prompt.md"
        expanded_arguments = peer_settings.expand_arguments(
            ("-C", "{project_root}", "--out={last_message_file}", "plain", "{run_folder}", "Read {prompt_file}."),
            SAMPLE_PROJECT_ROOT,
            last_message_path,
            prompt_path,
        )
        self.assertEqual(
            expanded_arguments,
            ["-C", str(SAMPLE_PROJECT_ROOT), f"--out={last_message_path}", "plain"]
            + [str(prompt_path.parent), f"Read {prompt_path}."],
        )


class TemplateTests(unittest.TestCase):
    """The template of the peers and how the settings differ from it."""

    def test_template_has_every_peer_with_both_directions(self) -> None:
        """The template defines a read-only and a writing command line for each of its peers."""
        template_peers = peer_settings.load_template()
        self.assertEqual(sorted(template_peers), ["antigravity", "claude", "codex", "copilot"])
        for peer_name, stored_peer in template_peers.items():
            with self.subTest(peer_name=peer_name):
                peer = peer_settings.parse_peer(peer_name, stored_peer)
                assert peer is not None
                self.assertEqual(peer.harness, peer_name)
                self.assertIsNotNone(peer.read_arguments)
                self.assertIsNotNone(peer.write_arguments)

        self.assertIn("read-only", template_peers["codex"]["readArguments"])
        self.assertIn("plan", template_peers["claude"]["readArguments"])
        self.assertIn("--available-tools=view,grep,glob", template_peers["copilot"]["readArguments"])

        # The plan mode of this one is only an instruction, so its read requests rest on rules that deny writing.
        antigravity_arguments = template_peers["antigravity"]["readArguments"]
        session_settings = json.loads(antigravity_arguments[antigravity_arguments.index("--settings") + 1])
        self.assertLessEqual({"write_file(*)", "command(*)"}, set(session_settings["permissions"]["deny"]))

        # A command it has to ask about ends its run without an answer, while a denied one lets it go on.
        antigravity_arguments = template_peers["antigravity"]["writeArguments"]
        session_settings = json.loads(antigravity_arguments[antigravity_arguments.index("--settings") + 1])
        self.assertEqual(session_settings["permissions"]["deny"], ["command(*)"])

    def test_differences_name_missing_and_changed_peers(self) -> None:
        """A peer the settings lack and a peer they define differently are both named; an extra peer is not."""
        template_peers = {"first": {"command": "first"}, "second": {"command": "second"}}
        content = {"peers": {"second": {"command": "changed"}, "own": {"command": "own"}}}
        self.assertEqual(peer_settings.template_differences(content, template_peers), (["first"], ["second"]))
        self.assertEqual(peer_settings.template_differences({"peers": template_peers}, template_peers), ([], []))


if __name__ == "__main__":
    unittest.main()
