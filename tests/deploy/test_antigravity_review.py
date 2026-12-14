"""Regression checks for the Antigravity adapter and generated runtime."""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Final
from unittest.mock import patch

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
DEPLOY_ROOT = REPOSITORY_ROOT / "deploy"
# Antigravity hook bridge, which lives beside the Antigravity deploy adapter.
HOOK_ADAPTER: Final = REPOSITORY_ROOT / "harnesses" / "antigravity" / "deploy" / "launchers" / "adf_antigravity_hook.py"
sys.path.insert(0, str(DEPLOY_ROOT))
sys.path.insert(0, str(HOOK_ADAPTER.parent))

from adf_antigravity_hook import native_output  # noqa: E402
from generators import DIALECTS, build_artifacts, build_runtime_artifacts  # noqa: E402
from packs import load_repository  # noqa: E402


class AntigravityReviewTests(unittest.TestCase):
    """Check the permission protocol and the supported build targets."""

    def test_pre_tool_use_only_emits_a_deny_decision(self) -> None:
        for result in (
            {},
            {"hookSpecificOutput": {"permissionDecision": "allow"}},
            {"hookSpecificOutput": {"permissionDecision": "ask"}},
            {"hookSpecificOutput": {"additionalContext": "An advisory"}},
        ):
            with self.subTest(result=result):
                self.assertIsNone(native_output("PreToolUse", result))

        denied = {"hookSpecificOutput": {"permissionDecision": "deny", "permissionDecisionReason": "Blocked"}}
        self.assertEqual(native_output("PreToolUse", denied), {"decision": "deny", "reason": "Blocked"})

    def test_unrelated_mcp_server_produces_no_permission_output(self) -> None:
        for tool_call in (
            {"name": "call_mcp_tool", "args": {"ServerName": "other", "ToolName": "read"}},
            {"name": "mcp_other_read", "args": {}},
        ):
            with self.subTest(tool_call=tool_call):
                payload = {"hookEventName": "PreToolUse", "toolCall": tool_call}
                result = subprocess.run(
                    [sys.executable, str(HOOK_ADAPTER), "unused-pack", "unused-script", "uaip"],
                    input=json.dumps(payload), capture_output=True, encoding="utf-8", check=True,
                )
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr, "")

    def test_an_unimplemented_dialect_is_not_generated_as_antigravity(self) -> None:
        repository = load_repository(REPOSITORY_ROOT)
        for name in ("unknown", "future"):
            with self.subTest(name=name), patch.dict(DIALECTS, {"future": DIALECTS["antigravity"]}):
                with self.assertRaisesRegex(ValueError, f"unsupported harness: {name}"):
                    build_artifacts(repository, name)

    def test_lightweight_router_runtime_contains_its_shared_command_parser(self) -> None:
        repository = load_repository(REPOSITORY_ROOT)
        runtime = build_runtime_artifacts(repository, only_pack="lightweight-router")
        parser = REPOSITORY_ROOT / "plugins" / "command-buttons" / "core" / "command-lines.ts"
        self.assertEqual(runtime["lightweight-router/core/command-lines.ts"], parser.read_bytes())
        for module in ("turn-ending", "session-status", "guard-settings"):
            self.assertIn(f"lightweight-router/core/{module}.ts", runtime)
