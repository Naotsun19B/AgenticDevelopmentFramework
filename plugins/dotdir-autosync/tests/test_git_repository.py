"""Tests of reading staged content a bounded amount at a time."""

from __future__ import annotations

import unittest
from typing import Final
from unittest import mock

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import IsolatedTestCase, fake_github_token

import git_repository
import secret_guard
from git_repository import GitRepository, content_batches

# Bound of one batch in the tests that read a real repository, in bytes. Small, so that a few short
# files already span several batches.
_TEST_BATCH_BYTES: Final = 64


class ContentBatchTests(unittest.TestCase):
    """How blobs are grouped into calls of git."""

    def test_blobs_are_grouped_up_to_the_bound(self) -> None:
        """Blobs join a group while the group stays within the bound, in the order given."""
        sizes = {"first": 20, "second": 30, "third": 20, "fourth": 30}

        self.assertEqual(content_batches(sizes, 50), [["first", "second"], ["third", "fourth"]])

    def test_blob_larger_than_the_bound_is_a_group_of_its_own(self) -> None:
        """A blob over the bound is neither left out nor joined with another."""
        sizes = {"small": 10, "large": 500, "after": 10, "last": 10}

        self.assertEqual(content_batches(sizes, 50), [["small"], ["large"], ["after", "last"]])

    def test_no_blob_gives_no_group(self) -> None:
        """Nothing to read means no call of git."""
        self.assertEqual(content_batches({}, 50), [])


class MatchingBlobTests(IsolatedTestCase):
    """Which blobs of a real repository a content test accepts when they span several batches."""

    def setUp(self) -> None:
        """Create a repository without a remote."""
        super().setUp()

        # Repository the files are staged in.
        self.repository = self.create_repository(has_remote=False)

    def _staged_blob_id(self, relative_path: str) -> str:
        """Return the identifier of the content staged for the path."""
        return self.repository.git("rev-parse", f":{relative_path}").strip()

    def test_every_blob_is_read_across_batches(self) -> None:
        """A credential is found in a blob larger than a batch, and in the blobs before and after it."""
        token = fake_github_token().encode("ascii")
        self.repository.write("first.txt", b"plain")
        self.repository.write("large.txt", b"x" * (_TEST_BATCH_BYTES * 4) + token)
        self.repository.write("after.txt", token)
        self.repository.write("last.txt", b"plain too")
        self.repository.git("add", "-A")
        blob_ids = [
            self._staged_blob_id(relative_path)
            for relative_path in ("first.txt", "large.txt", "after.txt", "last.txt")
        ]
        repository = GitRepository(self.repository.work_tree)
        sizes = repository.blob_sizes(blob_ids)
        original_output = GitRepository.output
        batch_requests: list[bytes] = []

        def recording_output(
            called_repository: GitRepository,
            *git_arguments: str,
            input_bytes: bytes | None = None,
        ) -> bytes:
            """Record each request for content, and run the command as usual."""
            if git_arguments[:2] == ("cat-file", "--batch"):
                batch_requests.append(input_bytes or b"")

            return original_output(called_repository, *git_arguments, input_bytes=input_bytes)

        with (
            mock.patch.object(git_repository, "_CONTENT_BATCH_BYTES", _TEST_BATCH_BYTES),
            mock.patch.object(GitRepository, "output", autospec=True, side_effect=recording_output),
        ):
            matching_ids = repository.matching_blob_ids(sizes, secret_guard.has_sensitive_content)

        self.assertEqual(matching_ids, {blob_ids[1], blob_ids[2]})
        self.assertEqual(len(batch_requests), len(content_batches(sizes, _TEST_BATCH_BYTES)))
        self.assertIn(f"{blob_ids[1]}\n".encode("ascii"), batch_requests)


if __name__ == "__main__":
    unittest.main()
