"""Tests of finding staged credential material, by name and by content."""

from __future__ import annotations

import json
import unittest
from typing import Final
from unittest import mock

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import (
    BYTES_PER_MEGABYTE,
    DEFAULT_MAXIMUM_FILE_BYTES,
    IsolatedTestCase,
    create_nested_repository,
    fake_github_token,
)

import secret_guard
from git_repository import GitRepository

# Size limit of the tests that measure where reading stops. Above the 1 MB at which the guard once
# stopped reading, so that a credential between the two is shown to be found.
_SIZE_LIMIT: Final = 2 * BYTES_PER_MEGABYTE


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

    def _stage_and_find(self, maximum_file_bytes: int = DEFAULT_MAXIMUM_FILE_BYTES) -> secret_guard.SecretFindings:
        """Stage everything and return everything the guard finds."""
        self.repository.git("add", "-A")
        return secret_guard.secret_findings(GitRepository(self.repository.work_tree), maximum_file_bytes)

    def _stage_and_inspect(self) -> list[str]:
        """Stage everything and return what the guard flags as credential material."""
        return self._stage_and_find().sensitive_paths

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

    def test_content_is_read_whole_up_to_the_size_limit(self) -> None:
        """A blob at the limit is read to its end; a larger one is not read and is returned as oversized."""
        token = fake_github_token().encode("ascii")
        self.repository.write("at-limit.txt", b"x" * (_SIZE_LIMIT - len(token)) + token)
        self.repository.write("over-limit.txt", b"x" * (_SIZE_LIMIT + 1))
        self.repository.write("plain.txt", "value = nothing\n")

        secret_findings = self._stage_and_find(_SIZE_LIMIT)

        self.assertEqual(secret_findings.sensitive_paths, ["at-limit.txt"])
        self.assertEqual(secret_findings.oversized_paths, ["over-limit.txt"])

    def test_tracked_file_that_grows_over_the_limit_is_oversized(self) -> None:
        """A change of a tracked file is held back uninspected once the file is over the limit."""
        self.repository.write("data.bin", b"x" * 10)
        self.repository.commit_all("Track a small file")
        self.repository.write("data.bin", b"x" * (_SIZE_LIMIT + 1))

        secret_findings = self._stage_and_find(_SIZE_LIMIT)

        self.assertEqual(secret_findings.sensitive_paths, [])
        self.assertEqual(secret_findings.oversized_paths, ["data.bin"])

    def test_file_flagged_by_name_is_not_also_oversized(self) -> None:
        """A credential file over the limit is returned once, as credential material."""
        self.repository.write(".env", b"x" * (_SIZE_LIMIT + 1))

        secret_findings = self._stage_and_find(_SIZE_LIMIT)

        self.assertEqual(secret_findings.sensitive_paths, [".env"])
        self.assertEqual(secret_findings.oversized_paths, [])

    def test_content_found_clean_is_not_read_again(self) -> None:
        """A second look reads only the blobs the first look did not find clean."""
        self.repository.write("plain.txt", "value = nothing\n")
        self.repository.write("other.txt", "value = something else\n")
        repository = GitRepository(self.repository.work_tree)
        first_findings = self._stage_and_find()
        self.repository.write("late.txt", "value = late\n")
        self.repository.git("add", "late.txt")
        late_blob_id = self.repository.git("rev-parse", ":late.txt").strip()

        with mock.patch.object(
            GitRepository,
            "matching_blob_ids",
            autospec=True,
            return_value=set(),
        ) as matching_blob_ids:
            secret_guard.secret_findings(repository, DEFAULT_MAXIMUM_FILE_BYTES, first_findings.clean_blob_ids)

        self.assertEqual(len(first_findings.clean_blob_ids), 2)
        self.assertEqual(list(matching_blob_ids.call_args.args[1]), [late_blob_id])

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
