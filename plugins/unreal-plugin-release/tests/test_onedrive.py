"""Unit tests for onedrive auth/upload pure helpers."""

import base64
import hashlib
import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "scripts")))

import onedrive_auth  # noqa: E402
import onedrive_upload  # noqa: E402


class PkceS256Tests(unittest.TestCase):
    def test_matches_rfc7636(self):
        verifier = "abc123XYZ"
        expected = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
            .rstrip(b"=")
            .decode("ascii")
        )
        self.assertEqual(onedrive_auth._code_challenge_s256(verifier), expected)

    def test_no_padding(self):
        challenge = onedrive_auth._code_challenge_s256("test")
        self.assertNotIn("=", challenge)
        self.assertEqual(len(challenge), 43)


class PublicRefreshTests(unittest.TestCase):
    def test_public_refresh_exposed(self):
        self.assertTrue(callable(onedrive_auth.refresh_access_token))

    def test_back_compat_alias(self):
        self.assertIs(onedrive_auth._refresh_access_token, onedrive_auth.refresh_access_token)

    def test_upload_module_uses_public(self):
        self.assertIs(onedrive_upload.refresh_access_token, onedrive_auth.refresh_access_token)


class BuildRemotePathTests(unittest.TestCase):
    def test_relative_under_packaged_dir(self):
        result = onedrive_upload._build_remote_path(
            local_path="/work/Foo/PackagedPlugins/Foo_5.4/Foo1.0-UE5.4.zip",
            plugin_name="Foo",
            packaged_plugins_dir="/work/Foo/PackagedPlugins",
            base_folder_path="",
        )
        self.assertEqual(result, "Foo/Foo_5.4/Foo1.0-UE5.4.zip")

    def test_with_base_folder(self):
        result = onedrive_upload._build_remote_path(
            local_path="/work/Foo/PackagedPlugins/Foo_5.4/Foo1.0-UE5.4.zip",
            plugin_name="Foo",
            packaged_plugins_dir="/work/Foo/PackagedPlugins",
            base_folder_path="Plugins",
        )
        self.assertEqual(result, "Plugins/Foo/Foo_5.4/Foo1.0-UE5.4.zip")

    def test_outside_packaged_dir_uses_basename(self):
        result = onedrive_upload._build_remote_path(
            local_path="/elsewhere/loose.zip",
            plugin_name="Foo",
            packaged_plugins_dir="/work/Foo/PackagedPlugins",
            base_folder_path="",
        )
        self.assertEqual(result, "Foo/loose.zip")


if __name__ == "__main__":
    unittest.main()
