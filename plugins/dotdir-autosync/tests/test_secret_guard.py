"""Tests of finding staged credential material, by name and by content."""

from __future__ import annotations

import json
import unittest
from typing import Final

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import IsolatedTestCase, create_nested_repository, fake_github_token

import secret_guard
from git_repository import GitRepository

# Largest blob whose content the guard reads.
_SCANNED_LIMIT: Final = secret_guard.MAXIMUM_SCANNED_BLOB_BYTES


def _credential_samples() -> dict[str, bytes]:
    """Return one content per content rule, built at run time so no scanner finds them in the source."""
    return {
        "model provider key": ("sk-" + "ant-" + "b" * 24).encode("ascii"),
        "model project key": ("sk-" + "proj-" + "c" * 24).encode("ascii"),
        "code host token": fake_github_token().encode("ascii"),
        "code host fine-grained token": ("github" + "_pat_" + "d" * 40).encode("ascii"),
        "cloud access key": ("AK" + "IA" + "A" * 16).encode("ascii"),
        "private key": ("-----BEGIN " + "PRIVATE KEY-----\n").encode("ascii"),
        "private key of a named kind": ("-----BEGIN RSA " + "PRIVATE KEY-----\n").encode("ascii"),
        "token under its key": json.dumps({"refresh" + "_token": "e" * 20}).encode("ascii"),
        "secret under its key": json.dumps({"client" + "_secret": "f" * 16}).encode("ascii"),
    }


class SensitiveNameTests(unittest.TestCase):
    """Which file names mark a path as credential storage."""

    def test_credential_file_names_are_flagged(self) -> None:
        """Environment files, sign-in files and keys are flagged, in any folder and in any letter case."""
        for path in (
            ".env",
            ".env.local",
            "auth.json",
            "Auth.JSON",
            ".credentials.json",
            ".credentials.json.tmp",
            "id_rsa",
            "id_ed25519.pub",
            "server.pem",
            "client.p12",
            "client.pfx",
            "release.keystore",
            "release.jks",
            "ue-plugin-release-global.json",
            "nested/deeper/.env",
            "agent/auth.json",
        ):
            with self.subTest(path=path):
                self.assertTrue(secret_guard.is_sensitive_name(path))

    def test_ordinary_file_names_pass(self) -> None:
        """Names that only look alike are not flagged."""
        for path in (
            "settings.json",
            "author.json",
            ".envrc",
            "my.env",
            "environment.md",
            "credentials.md",
            "pem/notes.txt",
            ".env/notes.txt",
        ):
            with self.subTest(path=path):
                self.assertFalse(secret_guard.is_sensitive_name(path))


class SensitiveContentTests(unittest.TestCase):
    """Which contents are shaped like a credential."""

    def test_each_content_rule_matches(self) -> None:
        """Every kind of credential is found inside other text."""
        for sample_name, sample in _credential_samples().items():
            with self.subTest(sample_name=sample_name):
                self.assertTrue(secret_guard.has_sensitive_content(b"prefix " + sample + b" suffix"))

    def test_near_misses_pass(self) -> None:
        """Values too short or of the wrong shape are not flagged."""
        for content in (
            b"",
            b"plain settings text",
            ("sk-" + "ant-" + "short").encode("ascii"),
            ("gh" + "p_" + "a" * 10).encode("ascii"),
            ("AK" + "IA" + "a" * 16).encode("ascii"),
            ("-----BEGIN " + "PUBLIC KEY-----").encode("ascii"),
            json.dumps({"refresh" + "_token": "short"}).encode("ascii"),
        ):
            with self.subTest(content=content):
                self.assertFalse(secret_guard.has_sensitive_content(content))


class SensitivePathsTests(IsolatedTestCase):
    """Which staged paths of a real repository the guard returns."""

    def setUp(self) -> None:
        """Create a repository without a remote."""
        super().setUp()

        # Repository the files are staged in.
        self.repository = self.create_repository(has_remote=False)

    def _stage_and_inspect(self) -> list[str]:
        """Stage everything and return what the guard flags."""
        self.repository.git("add", "-A")
        return secret_guard.sensitive_paths(GitRepository(self.repository.work_tree))

    def test_flagged_names_are_found_in_nested_folders(self) -> None:
        """Credential files are flagged by name wherever they are; ordinary files are not."""
        for relative_path in (".env", "nested/.env.local", "agent/auth.json", "deep/er/.credentials.json"):
            self.repository.write(relative_path, "harmless\n")

        self.repository.write("keys/server.pem", "harmless\n")
        self.repository.write("settings.json", json.dumps({"theme": "dark"}))

        self.assertEqual(
            self._stage_and_inspect(),
            [".env", "agent/auth.json", "deep/er/.credentials.json", "keys/server.pem", "nested/.env.local"],
        )

    def test_each_content_rule_flags_its_file(self) -> None:
        """A file holding any kind of credential is flagged, and only that file."""
        sample_paths: list[str] = []
        for sample_index, sample in enumerate(_credential_samples().values()):
            sample_paths.append(f"samples/sample-{sample_index}.txt")
            self.repository.write(sample_paths[-1], b"value = " + sample)

        self.repository.write("samples/plain.txt", "value = nothing\n")

        self.assertEqual(self._stage_and_inspect(), sorted(sample_paths))

    def test_content_is_read_only_up_to_the_limit(self) -> None:
        """A blob at the limit is read; a larger one is not, whatever it holds."""
        token = fake_github_token().encode("ascii")
        self.repository.write("at-limit.txt", token + b"x" * (_SCANNED_LIMIT - len(token)))
        self.repository.write("over-limit.txt", token + b"x" * (_SCANNED_LIMIT + 1 - len(token)))

        self.assertEqual(self._stage_and_inspect(), ["at-limit.txt"])

    def test_change_of_a_tracked_file_is_inspected(self) -> None:
        """A tracked file that gains a credential is flagged."""
        self.repository.write("settings.json", json.dumps({"theme": "dark"}))
        self.repository.commit_all("Add settings")
        self.repository.write("settings.json", json.dumps({"token": fake_github_token()}))

        self.assertEqual(self._stage_and_inspect(), ["settings.json"])

    def test_deletion_is_not_flagged(self) -> None:
        """Deleting a credential file is not something to hold back."""
        self.repository.write(".env", "harmless\n")
        self.repository.write("settings.json", json.dumps({"token": fake_github_token()}))
        self.repository.commit_all("Track files by hand")
        (self.repository.work_tree / ".env").unlink()
        (self.repository.work_tree / "settings.json").unlink()

        self.assertEqual(self._stage_and_inspect(), [])

    def test_nested_repository_is_skipped(self) -> None:
        """A nested repository is staged as a commit of its own and has no content to read."""
        create_nested_repository(self.repository, "nested-repository", "nested\n")

        self.assertEqual(self._stage_and_inspect(), [])

    def test_nothing_staged_flags_nothing(self) -> None:
        """A repository without changes gives no path."""
        self.assertEqual(self._stage_and_inspect(), [])


if __name__ == "__main__":
    unittest.main()
