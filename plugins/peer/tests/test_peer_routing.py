"""Tests of changing the routing of the uses and describing it as JSON. They start no process.

Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import copy
import unittest
from pathlib import Path

from peer_fixtures import SCRIPTS_DIRECTORY  # noqa: F401  (puts the scripts on the import path)

import peer_routing  # noqa: E402
import peer_settings  # noqa: E402


def _found(executable: str) -> str | None:
    """Pretend every command is on the search path."""
    return f"/bin/{executable}"


def _peer(harness: str | None) -> dict[str, object]:
    """Return a stored peer of the given harness that can read and write."""
    return {
        "harness": harness,
        "command": "tool",
        "readArguments": ["--read"],
        "writeArguments": ["--write"],
        "lastMessage": "stdout",
    }


def _content() -> dict[str, object]:
    """Return settings with three peers, a use with overrides, and keys the changes must keep."""
    return {
        "peers": {"alpha": _peer("alpha"), "beta": _peer("beta"), "plain": _peer(None)},
        "uses": {
            "opinion": {
                "peer": "alpha",
                "note": "kept",
                "byHarness": {"alpha": {"peer": "beta", "allowSameHarness": True}},
            },
            "custom": {"peer": ["beta", "plain"], "enabled": False},
        },
        "keepRuns": 7,
    }


class ParseChangesTests(unittest.TestCase):
    """What a JSON document of changes may say."""

    def test_well_formed_changes_are_read(self) -> None:
        """Each kind of change is read into the change it stands for."""
        changes = peer_routing.parse_changes(
            {
                "changes": [
                    {"use": "opinion", "peer": ["alpha", "beta"], "allowSameHarness": False, "enabled": True},
                    {"use": "opinion", "harness": "alpha", "peer": []},
                    {"use": "opinion", "harness": "beta", "inherit": True},
                    {"use": "work", "harness": None, "allowSameHarness": True},
                    {"use": "work", "harness": "alpha", "peer": None},
                    {"use": "work", "harness": "beta", "peer": ["alpha"], "allowSameHarness": None},
                ],
            },
        )
        self.assertEqual(
            changes,
            (
                peer_routing.RoutingChange(
                    use_name="opinion",
                    peer_names=("alpha", "beta"),
                    allows_same_harness=False,
                    is_enabled=True,
                ),
                peer_routing.RoutingChange(use_name="opinion", harness="alpha", peer_names=()),
                peer_routing.RoutingChange(
                    use_name="opinion",
                    harness="beta",
                    should_inherit_peer=True,
                    should_inherit_same_harness=True,
                ),
                peer_routing.RoutingChange(use_name="work", allows_same_harness=True),
                peer_routing.RoutingChange(use_name="work", harness="alpha", should_inherit_peer=True),
                peer_routing.RoutingChange(
                    use_name="work",
                    harness="beta",
                    peer_names=("alpha",),
                    should_inherit_same_harness=True,
                ),
            ),
        )

    def test_malformed_documents_are_refused(self) -> None:
        """Every malformed document is refused with a reason that names what is wrong."""
        cases = (
            ([], "the input is not a JSON object"),
            ({"changes": []}, "'changes' is not a non-empty list"),
            ({"changes": [{"use": "opinion", "enabled": True}], "extra": 1}, "unknown key 'extra'"),
            ({"changes": ["opinion"]}, "change 1 is not an object"),
            ({"changes": [{"use": "opinion", "peers": ["alpha"]}]}, "change 1: unknown key 'peers'"),
            ({"changes": [{"use": "", "enabled": True}]}, "change 1: 'use' is not a name"),
            ({"changes": [{"use": " opinion", "enabled": True}]}, "change 1: 'use' is not a name"),
            ({"changes": [{"use": "opinion", "harness": 3, "peer": []}]}, "'harness' is neither a name nor null"),
            ({"changes": [{"use": "opinion", "peer": "alpha"}]}, "'peer' is not a list of peer names"),
            ({"changes": [{"use": "opinion", "peer": ["alpha", ""]}]}, "'peer' is not a list of peer names"),
            ({"changes": [{"use": "opinion", "peer": ["alpha", "alpha"]}]}, "a peer is named more than once"),
            ({"changes": [{"use": "opinion", "allowSameHarness": "yes"}]}, "'allowSameHarness' is neither"),
            ({"changes": [{"use": "opinion", "enabled": 1}]}, "'enabled' is neither true nor false"),
            ({"changes": [{"use": "opinion", "inherit": True}]}, "'inherit' needs a harness"),
            ({"changes": [{"use": "opinion", "peer": None}]}, "a null 'peer' needs a harness"),
            (
                {"changes": [{"use": "opinion", "harness": None, "allowSameHarness": None}]},
                "a null 'allowSameHarness' needs a harness",
            ),
            (
                {"changes": [{"use": "opinion", "harness": "alpha", "inherit": True, "peer": None}]},
                "'inherit' cannot be given together with values",
            ),
            (
                {"changes": [{"use": "opinion", "harness": "alpha", "inherit": True, "peer": []}]},
                "'inherit' cannot be given together with values",
            ),
            (
                {"changes": [{"use": "opinion", "harness": "alpha", "enabled": False}]},
                "'enabled' belongs to the use, not to a harness",
            ),
            ({"changes": [{"use": "opinion", "harness": "alpha"}]}, "change 1 changes nothing"),
            ({"changes": [{"use": "opinion", "enabled": True}, {"use": "work"}]}, "change 2 changes nothing"),
        )
        for document, message in cases:
            with self.subTest(document=document):
                with self.assertRaises(peer_routing.RoutingError) as raised:
                    peer_routing.parse_changes(document)

                self.assertIn(message, str(raised.exception))

    def test_field_values_may_be_given_back_without_a_harness(self) -> None:
        """For a use that inherits, a null value or "inherit" without a harness removes the use's own values."""
        changes = peer_routing.parse_changes(
            {
                "changes": [
                    {"use": "opinion-code-review", "peer": None},
                    {"use": "opinion-code-review", "allowSameHarness": None, "enabled": None},
                    {"use": "opinion-writing", "inherit": True},
                    {"use": "opinion-writing", "harness": "alpha", "inherit": True},
                ],
            },
        )
        self.assertEqual(
            changes,
            (
                peer_routing.RoutingChange(use_name="opinion-code-review", should_inherit_peer=True),
                peer_routing.RoutingChange(
                    use_name="opinion-code-review",
                    should_inherit_same_harness=True,
                    should_inherit_enabled=True,
                ),
                peer_routing.RoutingChange(
                    use_name="opinion-writing",
                    should_inherit_peer=True,
                    should_inherit_same_harness=True,
                    should_inherit_enabled=True,
                    should_inherit_overrides=True,
                ),
                peer_routing.RoutingChange(
                    use_name="opinion-writing",
                    harness="alpha",
                    should_inherit_peer=True,
                    should_inherit_same_harness=True,
                ),
            ),
        )

    def test_giving_back_is_refused_where_it_means_nothing(self) -> None:
        """Uses that inherit nothing cannot give values back without a harness, and a switch is never a harness's."""
        cases = (
            ({"use": "work", "enabled": None}, "a null 'enabled' needs a harness, or a use that inherits"),
            ({"use": "opinion", "inherit": True}, "'inherit' needs a harness, or a use that inherits"),
            ({"use": "opinion-code-review", "harness": "alpha", "enabled": None}, "'enabled' belongs to the use"),
            ({"use": "opinion-code-review", "inherit": True, "enabled": None}, "cannot be given together with values"),
            ({"use": "opinion-code-review", "inherit": True, "peer": ["alpha"]}, "cannot be given together"),
        )
        for stored_change, message in cases:
            with self.subTest(stored_change=stored_change):
                with self.assertRaises(peer_routing.RoutingError) as raised:
                    peer_routing.parse_changes({"changes": [stored_change]})

                self.assertIn(message, str(raised.exception))


class ApplyChangesTests(unittest.TestCase):
    """How changes become the new content of the settings."""

    def test_use_change_keeps_everything_else(self) -> None:
        """A change of the use itself sets its keys and keeps the overrides and every other key."""
        content = _content()
        original_content = copy.deepcopy(content)
        updated_content = peer_routing.apply_changes(
            content,
            [peer_routing.RoutingChange(use_name="opinion", peer_names=("beta", "alpha"), allows_same_harness=True)],
        )
        self.assertEqual(content, original_content)
        self.assertEqual(updated_content["keepRuns"], 7)
        self.assertEqual(updated_content["uses"]["custom"], original_content["uses"]["custom"])
        self.assertEqual(
            updated_content["uses"]["opinion"],
            {
                "peer": ["beta", "alpha"],
                "note": "kept",
                "byHarness": {"alpha": {"peer": "beta", "allowSameHarness": True}},
                "allowSameHarness": True,
            },
        )

    def test_peers_are_stored_as_a_name_a_list_or_null(self) -> None:
        """One peer is stored as its name, several as a list, and none as null, in the use and in an override."""
        for peer_names, stored_value in ((("alpha",), "alpha"), (("alpha", "beta"), ["alpha", "beta"]), ((), None)):
            with self.subTest(peer_names=peer_names):
                updated_content = peer_routing.apply_changes(
                    _content(),
                    [
                        peer_routing.RoutingChange(use_name="work", peer_names=peer_names),
                        peer_routing.RoutingChange(use_name="work", harness="beta", peer_names=peer_names),
                    ],
                )
                self.assertEqual(
                    updated_content["uses"]["work"],
                    {"peer": stored_value, "byHarness": {"beta": {"peer": stored_value}}},
                )

    def test_override_values_are_set_and_removed_one_by_one(self) -> None:
        """Removing one value of an override keeps the other; removing the last removes the override and the map."""
        removed_peer = peer_routing.apply_changes(
            _content(),
            [peer_routing.RoutingChange(use_name="opinion", harness="alpha", should_inherit_peer=True)],
        )
        self.assertEqual(removed_peer["uses"]["opinion"]["byHarness"], {"alpha": {"allowSameHarness": True}})
        removed_both = peer_routing.apply_changes(
            removed_peer,
            [peer_routing.RoutingChange(use_name="opinion", harness="alpha", should_inherit_same_harness=True)],
        )
        self.assertEqual(removed_both["uses"]["opinion"], {"peer": "alpha", "note": "kept"})

    def test_override_of_a_new_harness_and_a_new_use(self) -> None:
        """An override may be added for a harness the settings do not name yet, and to a use they do not hold."""
        updated_content = peer_routing.apply_changes(
            _content(),
            [
                peer_routing.RoutingChange(use_name="opinion", harness="gamma", allows_same_harness=False),
                peer_routing.RoutingChange(use_name="workflow-fix", harness="alpha", peer_names=("plain",)),
            ],
        )
        self.assertEqual(
            updated_content["uses"]["opinion"]["byHarness"],
            {"alpha": {"peer": "beta", "allowSameHarness": True}, "gamma": {"allowSameHarness": False}},
        )
        self.assertEqual(updated_content["uses"]["workflow-fix"], {"byHarness": {"alpha": {"peer": "plain"}}})

    def test_changes_that_cannot_be_made_are_refused(self) -> None:
        """An unknown peer, or a use, a map of overrides or an override that is not an object, is refused."""
        broken_content = _content()
        broken_content["uses"]["broken"] = "alpha"
        broken_content["uses"]["custom"]["byHarness"] = ["alpha"]
        broken_content["uses"]["opinion"]["byHarness"]["beta"] = "alpha"
        cases = (
            (
                peer_routing.RoutingChange(use_name="opinion", peer_names=("alpha", "nobody")),
                "unknown peer 'nobody' (defined peers: alpha, beta, plain)",
            ),
            (peer_routing.RoutingChange(use_name="broken", is_enabled=True), "the use 'broken' is not an object"),
            (
                peer_routing.RoutingChange(use_name="custom", harness="alpha", peer_names=()),
                "'byHarness' of the use 'custom' is not an object",
            ),
            (
                peer_routing.RoutingChange(use_name="opinion", harness="beta", allows_same_harness=True),
                "the override of 'beta' in the use 'opinion' is not an object",
            ),
        )
        for change, message in cases:
            with self.subTest(message=message):
                with self.assertRaises(peer_routing.RoutingError) as raised:
                    peer_routing.apply_changes(broken_content, [change])

                self.assertEqual(str(raised.exception), message)

        with self.assertRaises(peer_routing.RoutingError) as raised:
            peer_routing.apply_changes({"uses": []}, [peer_routing.RoutingChange(use_name="work", is_enabled=True)])

        self.assertEqual(str(raised.exception), "'uses' is not an object")

    def test_field_values_are_given_back_one_by_one(self) -> None:
        """Removing a value of a field keeps the others; removing the last removes the field from the settings."""
        content = _content()
        content["uses"]["opinion-code-review"] = {"peer": "beta", "enabled": False}
        removed_peer = peer_routing.apply_changes(
            content,
            [peer_routing.RoutingChange(use_name="opinion-code-review", should_inherit_peer=True)],
        )
        self.assertEqual(removed_peer["uses"]["opinion-code-review"], {"enabled": False})
        removed_both = peer_routing.apply_changes(
            removed_peer,
            [peer_routing.RoutingChange(use_name="opinion-code-review", should_inherit_enabled=True)],
        )
        self.assertNotIn("opinion-code-review", removed_both["uses"])
        self.assertEqual(removed_both["uses"]["opinion"], content["uses"]["opinion"])

    def test_field_given_back_whole_keeps_unknown_keys(self) -> None:
        """Giving a field back whole removes its values and overrides, and keeps any key the pack does not know."""
        content = _content()
        content["uses"]["opinion-writing"] = {
            "peer": "beta",
            "allowSameHarness": True,
            "enabled": True,
            "byHarness": {"alpha": {"peer": "plain"}},
            "note": "kept",
        }
        change = peer_routing.parse_changes({"changes": [{"use": "opinion-writing", "inherit": True}]})
        updated_content = peer_routing.apply_changes(content, change)
        self.assertEqual(updated_content["uses"]["opinion-writing"], {"note": "kept"})

    def test_values_of_a_use_that_inherits_nothing_cannot_be_given_back(self) -> None:
        """A change made in code that removes a value of a use without a parent is refused."""
        with self.assertRaises(peer_routing.RoutingError) as raised:
            peer_routing.apply_changes(
                _content(),
                [peer_routing.RoutingChange(use_name="opinion", should_inherit_peer=True)],
            )

        self.assertEqual(
            str(raised.exception),
            "the use 'opinion' inherits from no use, so its values cannot be removed",
        )


class RoutingDocumentTests(unittest.TestCase):
    """What the JSON description says."""

    def _document(self, content: dict[str, object]) -> dict[str, object]:
        """Return the description of settings with the given content, read from a file that exists."""
        settings = peer_settings.LoadedSettings(path=Path("peer.json"), exists=True, problem="", content=content)
        return peer_routing.routing_document(settings, {"tool": ("node", "tool.js")}, _found)

    def test_peers_are_described_as_defined(self) -> None:
        """Each peer is described with its harness, its command as stored and as started, and its arguments."""
        content = _content()
        content["peers"]["odd"] = "not an object"
        peers = self._document(content)["peers"]
        self.assertEqual([peer_entry["name"] for peer_entry in peers], ["alpha", "beta", "plain", "odd"])
        self.assertEqual(
            peers[0],
            {
                "name": "alpha",
                "problem": "",
                "harness": "alpha",
                "command": "tool",
                "startedWith": ["node", "tool.js"],
                "isFound": True,
                "readArguments": ["--read"],
                "writeArguments": ["--write"],
                "lastMessage": "stdout",
            },
        )
        self.assertIsNone(peers[2]["harness"])
        self.assertEqual(peers[3]["problem"], "the definition is not an object")

    def test_harnesses_come_from_the_peers_and_the_overrides(self) -> None:
        """The asking harnesses are those of the peers, then those only an override names, each once."""
        content = _content()
        content["uses"]["custom"]["byHarness"] = {"gamma": {"peer": "alpha"}, "alpha": {"peer": "beta"}}
        self.assertEqual(self._document(content)["harnesses"], ["alpha", "beta", "gamma"])

    def test_uses_are_the_known_ones_then_the_stored_ones(self) -> None:
        """Every known use is described, set or not, and then every other use the settings hold."""
        uses = self._document(_content())["uses"]
        known_names = [known_use.name for known_use in peer_settings.KNOWN_USES]
        self.assertEqual([use_entry["name"] for use_entry in uses], [*known_names, "custom"])
        opinion_entry = uses[0]
        self.assertEqual(
            opinion_entry,
            {
                "name": "opinion",
                "isKnown": True,
                "isStored": True,
                "mode": "read",
                "description": peer_settings.KNOWN_USES[0].description,
                "inheritsFrom": None,
                "peer": ["alpha"],
                "allowSameHarness": False,
                "enabled": True,
                "valueFrom": {"peer": "use", "allowSameHarness": "use", "enabled": "use"},
                "byHarness": {"alpha": {"peer": ["beta"], "allowSameHarness": True}},
                "effectiveByHarness": {
                    "alpha": {
                        "peer": ["beta"],
                        "allowSameHarness": True,
                        "valueFrom": {"peer": "harness", "allowSameHarness": "harness"},
                    },
                    "beta": {
                        "peer": ["alpha"],
                        "allowSameHarness": False,
                        "valueFrom": {"peer": "use", "allowSameHarness": "use"},
                    },
                },
            },
        )
        work_entry = next(use_entry for use_entry in uses if use_entry["name"] == "work")
        self.assertEqual((work_entry["isStored"], work_entry["peer"], work_entry["byHarness"]), (False, [], {}))
        custom_entry = uses[-1]
        self.assertEqual(
            (custom_entry["isKnown"], custom_entry["mode"], custom_entry["peer"], custom_entry["enabled"]),
            (False, None, ["beta", "plain"], False),
        )

    def test_field_without_an_item_is_described_as_inherited(self) -> None:
        """A field the settings do not hold shows the values of "opinion", each marked as inherited."""
        field_entry = next(
            use_entry
            for use_entry in self._document(_content())["uses"]
            if use_entry["name"] == "opinion-code-review"
        )
        self.assertEqual(
            field_entry,
            {
                "name": "opinion-code-review",
                "isKnown": True,
                "isStored": False,
                "mode": "read",
                "description": "Second opinions of code and design reviews",
                "inheritsFrom": "opinion",
                "peer": ["alpha"],
                "allowSameHarness": False,
                "enabled": True,
                "valueFrom": {"peer": "inherited", "allowSameHarness": "inherited", "enabled": "inherited"},
                "byHarness": {},
                "effectiveByHarness": {
                    "alpha": {
                        "peer": ["beta"],
                        "allowSameHarness": True,
                        "valueFrom": {"peer": "inherited", "allowSameHarness": "inherited"},
                    },
                    "beta": {
                        "peer": ["alpha"],
                        "allowSameHarness": False,
                        "valueFrom": {"peer": "inherited", "allowSameHarness": "inherited"},
                    },
                },
            },
        )

    def test_field_with_own_values_says_which_are_its_own(self) -> None:
        """A field's own values and overrides are marked as its own, the rest as inherited."""
        content = _content()
        content["uses"]["opinion-writing"] = {"peer": "plain", "byHarness": {"beta": {"allowSameHarness": True}}}
        field_entry = next(
            use_entry
            for use_entry in self._document(content)["uses"]
            if use_entry["name"] == "opinion-writing"
        )
        self.assertEqual(
            (field_entry["isStored"], field_entry["peer"], field_entry["valueFrom"]),
            (True, ["plain"], {"peer": "use", "allowSameHarness": "inherited", "enabled": "inherited"}),
        )
        self.assertEqual(field_entry["byHarness"], {"beta": {"peer": None, "allowSameHarness": True}})
        self.assertEqual(
            field_entry["effectiveByHarness"],
            {
                "alpha": {
                    "peer": ["plain"],
                    "allowSameHarness": True,
                    "valueFrom": {"peer": "use", "allowSameHarness": "inherited"},
                },
                "beta": {
                    "peer": ["plain"],
                    "allowSameHarness": True,
                    "valueFrom": {"peer": "use", "allowSameHarness": "harness"},
                },
            },
        )

    def test_settings_state_is_described(self) -> None:
        """The path of the settings, whether they exist, why they cannot be used, and whether they can be written."""
        settings = peer_settings.LoadedSettings(
            path=Path("peer.json"),
            exists=True,
            problem="not readable as JSON",
            content={},
        )
        document = peer_routing.routing_document(settings, {}, _found)
        self.assertEqual(
            document["settings"],
            {"path": "peer.json", "exists": True, "problem": "not readable as JSON", "canBeWritten": False},
        )
        self.assertEqual((document["peers"], document["harnesses"]), ([], []))


if __name__ == "__main__":
    unittest.main()
