"""Tests of choosing the peer of a request. They start no process.

Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import unittest
from pathlib import Path

from peer_fixtures import SCRIPTS_DIRECTORY  # noqa: F401  (puts the scripts on the import path)

import peer_choice  # noqa: E402
import peer_settings  # noqa: E402


def _found(executable: str) -> str | None:
    """Pretend every command is on the search path."""
    return f"/bin/{executable}"


def _missing(_executable: str) -> str | None:
    """Pretend no command is on the search path."""
    return None


def _settings(content: dict[str, object], exists: bool = True) -> peer_settings.LoadedSettings:
    """Return settings with the given content, as if read from a file."""
    return peer_settings.LoadedSettings(path=Path("peer.json"), exists=exists, problem="", content=content)


def _peer(harness: str | None = "codex", has_read: bool = True, has_write: bool = True) -> dict[str, object]:
    """Return a stored peer of the given harness, with arguments for the given directions."""
    stored_peer: dict[str, object] = {"harness": harness, "command": "codex"}
    if has_read:
        stored_peer["readArguments"] = ["exec", "--sandbox", "read-only", "-"]

    if has_write:
        stored_peer["writeArguments"] = ["exec", "--sandbox", "workspace-write", "-"]

    return stored_peer


def _answer(
    content: dict[str, object],
    mode: str = "read",
    host: str = "claude",
    explicit_peer: str | None = None,
    find_executable: peer_settings.ExecutableFinder = _found,
    deploy_commands: dict[str, tuple[str, ...]] | None = None,
) -> str:
    """Return the one-line answer for a request of the use "opinion"."""
    peer_choice_result = peer_choice.choose(
        _settings(content),
        "opinion",
        mode,
        host,
        explicit_peer,
        find_executable,
        (deploy_commands if deploy_commands is not None else {}),
    )
    return peer_choice_result.answer()


class ChooseTests(unittest.TestCase):
    """The order of the checks and the reasons they give."""

    def test_missing_settings_ask_for_init(self) -> None:
        """Without a settings file the answer says how to create one, even for a named peer."""
        for explicit_peer in (None, "codex"):
            with self.subTest(explicit_peer=explicit_peer):
                peer_choice_result = peer_choice.choose(
                    _settings({}, exists=False),
                    "opinion",
                    "read",
                    "claude",
                    explicit_peer,
                    _found,
                    {},
                )
                self.assertEqual(peer_choice_result.answer(), "none (no settings: run 'peer.py init')")

    def test_use_without_a_peer_goes_nowhere(self) -> None:
        """A use the settings do not point at a peer has none."""
        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": None}}}
        self.assertEqual(_answer(content), "none (no peer is set for 'opinion')")
        self.assertEqual(_answer({"peers": {"codex": _peer()}}), "none (no peer is set for 'opinion')")

    def test_peer_of_another_harness_is_chosen(self) -> None:
        """The use's peer is chosen, and its program is resolved to a full path."""
        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": "codex"}}}
        self.assertEqual(_answer(content), "external codex")
        peer_choice_result = peer_choice.choose(_settings(content), "opinion", "read", "claude", None, _found, {})
        self.assertEqual(peer_choice_result.command, ("/bin/codex",))

    def test_named_peer_replaces_the_use_peer(self) -> None:
        """A peer named with the request is asked even when the use names another one or none."""
        content = {"peers": {"codex": _peer(), "other": _peer(harness=None)}, "uses": {"opinion": {"peer": "codex"}}}
        self.assertEqual(_answer(content, explicit_peer="other"), "external other")
        self.assertEqual(_answer({"peers": {"other": _peer(harness=None)}}, explicit_peer="other"), "external other")

    def test_use_that_is_off_has_no_peer_even_when_named(self) -> None:
        """Turning a use off wins over a peer named with the request, and over an unknown peer."""
        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": "nobody", "enabled": False}}}
        self.assertEqual(_answer(content), "none (the use 'opinion' is off)")
        self.assertEqual(_answer(content, explicit_peer="codex"), "none (the use 'opinion' is off)")

    def test_unknown_peer_has_no_peer(self) -> None:
        """A use that names a peer the settings do not define has none."""
        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": "nobody"}}}
        self.assertEqual(_answer(content), "none (unknown peer 'nobody')")

    def test_peer_needs_arguments_for_the_direction(self) -> None:
        """A peer without read arguments takes no read request, and the same for writing."""
        content = {"peers": {"codex": _peer(has_read=False, has_write=False)}, "uses": {"opinion": {"peer": "codex"}}}
        self.assertEqual(_answer(content, mode="read"), "none (codex has no read arguments)")
        self.assertEqual(_answer(content, mode="write"), "none (codex has no write arguments)")

    def test_peer_of_the_asking_harness_is_refused_unless_allowed(self) -> None:
        """A session does not ask its own kind, unless the use allows it."""
        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": "codex"}}}
        self.assertEqual(_answer(content, host="codex"), "none (codex is the harness that is asking)")
        content["uses"] = {"opinion": {"peer": "codex", "allowSameHarness": True}}
        self.assertEqual(_answer(content, host="codex"), "external codex")

    def test_peer_without_a_harness_is_never_the_asking_one(self) -> None:
        """A peer that belongs to no harness is always another one."""
        content = {"peers": {"tool": _peer(harness=None)}, "uses": {"opinion": {"peer": "tool"}}}
        self.assertEqual(_answer(content, host="codex"), "external tool")

    def test_missing_command_has_no_peer(self) -> None:
        """A peer whose program is not installed is not chosen."""
        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": "codex"}}}
        self.assertEqual(_answer(content, find_executable=_missing), "none (the 'codex' command was not found)")

    def test_peer_without_a_usable_command_has_no_peer(self) -> None:
        """A command setting that is neither a name nor a list of words gives no peer."""
        stored_peer = {**_peer(), "command": ""}
        content = {"peers": {"codex": stored_peer}, "uses": {"opinion": {"peer": "codex"}}}
        self.assertEqual(_answer(content), "none (codex has no command)")

    def test_install_selection_command_is_the_one_looked_up(self) -> None:
        """The first word of the command line from the install selection is the program that has to be found."""

        def _only_codex(executable: str) -> str | None:
            """Pretend only the peer's own command is on the search path."""
            return (f"/bin/{executable}" if executable == "codex" else None)

        content = {"peers": {"codex": _peer()}, "uses": {"opinion": {"peer": "codex"}}}
        deploy_commands = {"codex": ("node", "D:/Tools/codex.js")}
        self.assertEqual(
            _answer(content, find_executable=_only_codex, deploy_commands=deploy_commands),
            "none (the 'node' command was not found)",
        )
        peer_choice_result = peer_choice.choose(
            _settings(content),
            "opinion",
            "read",
            "claude",
            None,
            _found,
            deploy_commands,
        )
        self.assertEqual(peer_choice_result.command, ("/bin/node", "D:/Tools/codex.js"))

    def test_listed_peers_are_tried_in_order(self) -> None:
        """The first listed peer that can take the request does; one of the asking harness is passed over."""
        content = {
            "peers": {"codex": _peer(), "claude": _peer(harness="claude")},
            "uses": {"opinion": {"peer": ["codex", "claude"]}},
        }
        self.assertEqual(_answer(content, host="claude"), "external codex")
        self.assertEqual(_answer(content, host="codex"), "external claude")
        content["uses"] = {"opinion": {"peer": ["codex", "claude"], "allowSameHarness": True}}
        self.assertEqual(_answer(content, host="codex"), "external codex")

    def test_reason_lists_every_listed_peer_passed_over(self) -> None:
        """When no listed peer can take the request, the reason says why for each, in order."""
        content = {
            "peers": {"codex": _peer(), "claude": {**_peer(harness="claude"), "command": "claude"}},
            "uses": {"opinion": {"peer": ["nobody", "codex", "claude"]}},
        }
        self.assertEqual(
            _answer(content, host="codex", find_executable=_missing),
            "none (unknown peer 'nobody'; codex is the harness that is asking; the 'claude' command was not found)",
        )

    def test_named_peer_does_not_fall_back_to_the_list(self) -> None:
        """A peer named with the request stands alone, even when the use lists one that could take it."""
        content = {
            "peers": {"codex": _peer(), "claude": _peer(harness="claude")},
            "uses": {"opinion": {"peer": ["codex", "claude"]}},
        }
        self.assertEqual(
            _answer(content, host="codex", explicit_peer="codex"),
            "none (codex is the harness that is asking)",
        )

    def test_broken_settings_have_no_peer(self) -> None:
        """Settings that could not be read are empty, so no peer is ever started from them."""
        broken_settings = peer_settings.LoadedSettings(
            path=Path("peer.json"),
            exists=True,
            problem="not readable as JSON",
            content={},
        )
        peer_choice_result = peer_choice.choose(broken_settings, "opinion", "read", "claude", "codex", _found, {})
        self.assertEqual(peer_choice_result.answer(), "none (unknown peer 'codex')")
        peer_choice_result = peer_choice.choose(broken_settings, "opinion", "read", "claude", None, _found, {})
        self.assertEqual(peer_choice_result.answer(), "none (no peer is set for 'opinion')")


class HarnessOverrideTests(unittest.TestCase):
    """The override of the asking harness, in place of the use's own values."""

    def _content(self, opinion_use: dict[str, object]) -> dict[str, object]:
        """Return settings with a peer of each of two harnesses and the given use "opinion"."""
        return {
            "peers": {"alpha": _peer(harness="alpha"), "beta": _peer(harness="beta")},
            "uses": {"opinion": opinion_use},
        }

    def test_override_peers_apply_to_their_harness_only(self) -> None:
        """The peers of an override are tried for its harness; any other harness tries the use's."""
        content = self._content({"peer": "alpha", "byHarness": {"alpha": {"peer": ["beta"]}}})
        self.assertEqual(_answer(content, host="alpha"), "external beta")
        self.assertEqual(_answer(content, host="gamma"), "external alpha")

    def test_override_permission_alone_keeps_the_use_peers(self) -> None:
        """An override that only allows the same harness tries the use's peers with that permission."""
        content = self._content({"peer": "alpha", "byHarness": {"alpha": {"allowSameHarness": True}}})
        self.assertEqual(_answer(content, host="alpha"), "external alpha")
        content = self._content(
            {"peer": "alpha", "allowSameHarness": True, "byHarness": {"alpha": {"allowSameHarness": False}}},
        )
        self.assertEqual(_answer(content, host="alpha"), "none (alpha is the harness that is asking)")
        self.assertEqual(_answer(content, host="beta"), "external alpha")

    def test_override_without_a_peer_goes_nowhere(self) -> None:
        """An override whose peer is null, or not a name, names no peer for its harness."""
        for stored_peer in (None, 7, []):
            with self.subTest(stored_peer=stored_peer):
                content = self._content({"peer": "alpha", "byHarness": {"beta": {"peer": stored_peer}}})
                self.assertEqual(_answer(content, host="beta"), "none (no peer is set for 'opinion')")
                self.assertEqual(_answer(content, host="gamma"), "external alpha")

    def test_override_gives_peers_to_a_use_without_any(self) -> None:
        """A use with no peers of its own still goes to the peers an override names for its harness."""
        content = self._content({"byHarness": {"beta": {"peer": "alpha"}}})
        self.assertEqual(_answer(content, host="beta"), "external alpha")
        self.assertEqual(_answer(content, host="alpha"), "none (no peer is set for 'opinion')")

    def test_use_that_is_off_wins_over_an_override(self) -> None:
        """Turning the use off leaves every asking harness without a peer."""
        content = self._content({"peer": "alpha", "enabled": False, "byHarness": {"beta": {"peer": "alpha"}}})
        self.assertEqual(_answer(content, host="beta"), "none (the use 'opinion' is off)")

    def test_named_peer_uses_the_override_permission(self) -> None:
        """A peer named with the request is checked with the permission of the asking harness's override."""
        content = self._content({"peer": "beta", "byHarness": {"alpha": {"allowSameHarness": True}}})
        self.assertEqual(_answer(content, host="alpha", explicit_peer="alpha"), "external alpha")
        self.assertEqual(
            _answer(content, host="beta", explicit_peer="beta"),
            "none (beta is the harness that is asking)",
        )

    def test_overrides_that_are_not_objects_are_ignored(self) -> None:
        """A map of overrides, or an override, that is not an object leaves the use's own values."""
        for stored_overrides in ("alpha", ["alpha"], {"alpha": "beta"}, {"alpha": None}):
            with self.subTest(stored_overrides=stored_overrides):
                content = self._content({"peer": ["alpha", "beta"], "byHarness": stored_overrides})
                self.assertEqual(_answer(content, host="alpha"), "external beta")


class FieldTests(unittest.TestCase):
    """Choosing for a field of the second opinion, which takes what it does not hold from "opinion"."""

    def _field_answer(self, uses: dict[str, object], host: str, field_name: str = "opinion-code-review") -> str:
        """Return the answer for a read request of a field, with a peer of each of two harnesses defined."""
        content = {"peers": {"alpha": _peer(harness="alpha"), "beta": _peer(harness="beta")}, "uses": uses}
        return peer_choice.choose(_settings(content), field_name, "read", host, None, _found, {}).answer()

    def test_field_without_an_item_answers_as_opinion(self) -> None:
        """With only "opinion" set, every field gets the peer "opinion" gets, from every asking harness."""
        uses = {"opinion": {"peer": ["alpha", "beta"], "byHarness": {"gamma": {"peer": "beta"}}}}
        cases = (("alpha", "external beta"), ("beta", "external alpha"), ("gamma", "external beta"))
        for field_name in ("opinion-code-review", "opinion-writing"):
            for host, expected_answer in cases:
                with self.subTest(field_name=field_name, host=host):
                    self.assertEqual(self._field_answer(uses, host, field_name), expected_answer)

    def test_reasons_say_the_value_was_inherited(self) -> None:
        """A missing peer or a switch taken from "opinion" is named as inherited."""
        self.assertEqual(
            self._field_answer({"opinion": {"byHarness": {"alpha": {"peer": None}}}}, "alpha"),
            "none (no peer is set for 'opinion-code-review' (inherited from 'opinion'))",
        )
        self.assertEqual(
            self._field_answer({"opinion": {"peer": "alpha", "enabled": False}}, "beta"),
            "none (the use 'opinion-code-review' is off (inherited from 'opinion'))",
        )
        self.assertEqual(
            self._field_answer({"opinion": {"peer": "alpha"}, "opinion-code-review": {"peer": None}}, "beta"),
            "none (no peer is set for 'opinion-code-review')",
        )

    def test_field_value_wins_over_an_override_of_opinion(self) -> None:
        """A peer set for the field applies even from a harness "opinion" holds an override for."""
        uses = {
            "opinion": {"byHarness": {"beta": {"peer": None}}},
            "opinion-code-review": {"peer": "alpha"},
        }
        self.assertEqual(self._field_answer(uses, "beta"), "external alpha")
        self.assertEqual(self._field_answer(uses, "beta", "opinion-writing").split(" (")[0], "none")

    def test_inherited_permission_applies_to_the_field_peer(self) -> None:
        """The permission for the same harness "opinion" gives a harness applies to the peers of the field."""
        uses = {
            "opinion": {"byHarness": {"alpha": {"allowSameHarness": True}}},
            "opinion-code-review": {"peer": "alpha"},
        }
        self.assertEqual(self._field_answer(uses, "alpha"), "external alpha")
        uses["opinion-code-review"]["byHarness"] = {"alpha": {"allowSameHarness": False}}
        self.assertEqual(self._field_answer(uses, "alpha"), "none (alpha is the harness that is asking)")


if __name__ == "__main__":
    unittest.main()
