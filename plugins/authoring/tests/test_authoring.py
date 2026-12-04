"""Tests of the command line of authoring.py, end to end.

Every test starts the script as a separate process, with the project root and
the user data area in a temporary folder, and the system's temporary folder
moved into it too, so nothing a test does reaches a real project or the real
user data area. The article in the tests is a made-up one about a fictional
build tool. Run from the repository root:

    python -m unittest discover -s plugins/authoring/tests
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

# The script under test.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "authoring.py"

# Templates the script copies into a new work.
TEMPLATES_DIRECTORY: Final = SCRIPT_PATH.parent / "templates"

# Variables removed from the environment of every run, so the script sees only the test's folders.
_REMOVED_VARIABLES: Final = ("ADF_HOME", "ADF_LAUNCHER", "TEMP", "TMP", "TMPDIR")

# Folder of the works below the project root.
WORKS_RELATIVE_PATH: Final = Path(".agents") / "authoring" / "works"

# A brief with every required key filled.
BRIEF_TEXT: Final = """# Brief

- 読者: 架空のビルドツール Kettle を使う中規模チームの開発者
- 目的: 新機能より先に検証を自動化する理由を持ち帰ってもらう
- 媒体: 技術ブログ、Markdown
- 公開: 公開予定（来月）
"""

# Two sources that the intents of the tests rest on.
SOURCES_TEXT: Final = """# Sources

## S-01 開発メモ
- 種類: 著者のメモ
- 参照先: notes/kettle-log.md
- 裏付けるもの: 検証を先に自動化した経緯
- 由来: 著者本人
- 公開: 公開可
- 確認: 確認済み

## S-02 計測の結果
- 種類: 検証結果
- 参照先: 会話（2026-11-30）
- 裏付けるもの: ビルド時間の短縮
- 由来: 著者本人
- 公開: 公開可
- 確認: 確認済み
"""

# A required, confirmed intent and an auxiliary one.
INTENT_TEXT: Final = """# Author Intent

## I-01 検証の自動化を優先する
- 種類: 主張
- 内容: 新しい機能の実装より、検証の自動化を先に整えたい。
- 根拠: S-01, S-02
- 重要度: 必須
- 熱量: 強い
- 熱量の理由: 会話の中で 3 回繰り返した
- 確信度: 著者の判断（2 つのプロジェクトでの経験から）
- 確認: 確認済み
- 公開: 公開可

## I-02 計測の数字は控えめに伝える
- 種類: 判断
- 内容: 短縮の数字は 1 つのチームの例として出す。
- 根拠: S-02
- 重要度: 補助
- 熱量: 控えめ
- 確信度: 確認済みの事実
- 確認: 確認済み
- 公開: 公開可
"""

# Two chapters that place both intents.
OUTLINE_TEXT: Final = """# Outline

## O-01 なぜ検証から始めるのか
- 目的: 読者に優先順位の考え方を渡す
- 意図: I-01
- 温度: 強い

## O-02 Kettle での結果
- 目的: 一つの例として数字を見せる
- 意図: I-02
- 温度: 控えめ
- 根拠: S-02
"""

# A draft free of internal IDs.
DRAFT_TEXT: Final = """# 検証から先に整える

架空のビルドツール Kettle の開発では、新しい機能より先に検証を自動化した。

型番 X-100 のような普通の表記は、内部の ID ではない。
"""

# A complete review with every evaluation passed and one fixed finding.
REVIEW_TEXT: Final = """# Review

- 種類: 完全
- 実施: intent-critic, editor
- 外部: 未実施
- 主張の忠実性: 合格
- 熱量の忠実性: 合格
- 可読性: 合格
- 事実と根拠: 合格
- 公開範囲: 合格

## R-01 導入が長い
- 観点: 可読性
- 重大度: MINOR
- 箇所: 冒頭の段落
- 関連: I-01
- 理由: 結論までが遠い
- 状態: 対応済み

## 良い点

## 確認した範囲

intent.md と sources.md を読んで、原稿の主張と照らした。
"""

# Shape of a holder token that claim makes.
_HOLDER_TOKEN_PATTERN: Final = re.compile(r"^holder: ([0-9a-f]{12})$", re.MULTILINE)


@dataclass(frozen=True)
class CommandRun:
    """What one run of the script returned."""

    # Exit code of the process.
    exit_code: int

    # Standard output.
    output: str

    # Standard error.
    error_output: str


def intent_item(
    item_id: str,
    importance: str = "必須",
    confirmation: str = "確認済み",
    publication: str = "公開可",
    heat: str = "控えめ",
    basis: str = "S-01",
    heat_reason: str = "",
) -> str:
    """Return one intent item with the given values and the other required keys filled."""
    reason_line = (f"- 熱量の理由: {heat_reason}\n" if heat_reason else "")
    return (
        f"\n## {item_id} テストの意図\n"
        "- 種類: 主張\n"
        "- 内容: 架空の主張\n"
        f"- 根拠: {basis}\n"
        f"- 重要度: {importance}\n"
        f"- 熱量: {heat}\n"
        f"{reason_line}"
        "- 確信度: 著者の判断\n"
        f"- 確認: {confirmation}\n"
        f"- 公開: {publication}\n"
    )


def review_text(evaluation: str = "合格", severity: str = "MINOR", state: str = "対応済み") -> str:
    """Return a complete review with the given evaluation of the claims, and one finding of that severity and state."""
    return (
        "# Review\n\n"
        "- 種類: 完全\n"
        "- 実施: editor\n"
        f"- 主張の忠実性: {evaluation}\n"
        "- 熱量の忠実性: 合格\n"
        "- 可読性: 合格\n"
        "- 事実と根拠: 合格\n"
        "- 公開範囲: 合格\n\n"
        "## R-01 指摘\n"
        "- 観点: 主張\n"
        f"- 重大度: {severity}\n"
        "- 箇所: 第 1 章\n"
        "- 理由: 架空の理由\n"
        f"- 状態: {state}\n"
    )


class AuthoringTestCase(unittest.TestCase):
    """A test with its own project root, user data area and temporary folder."""

    def setUp(self) -> None:
        """Create the temporary folders and the environment of the runs."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Root of everything the test writes.
        self.temporary_root = Path(temporary_directory.name).resolve()

        # Project root of the test, the current directory of every run.
        self.project_root = self.temporary_root / "project"
        self.project_root.mkdir()

        # User data area of the test.
        self.user_data_directory = self.temporary_root / "adf-home"

        # Temporary folder the script sees as the system's.
        self.system_temporary_directory = self.temporary_root / "system-temp"
        self.system_temporary_directory.mkdir()

        # Environment of every run.
        self.environment = {name: value for name, value in os.environ.items() if name not in _REMOVED_VARIABLES}
        self.environment["ADF_HOME"] = str(self.user_data_directory)
        for variable_name in ("TEMP", "TMP", "TMPDIR"):
            self.environment[variable_name] = str(self.system_temporary_directory)

    def run_authoring(self, *arguments: str) -> CommandRun:
        """Run the script in the project root and return what it returned."""
        completed_process = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *arguments],
            cwd=self.project_root,
            env=self.environment,
            capture_output=True,
            check=False,
        )
        return CommandRun(
            exit_code=completed_process.returncode,
            output=completed_process.stdout.decode("utf-8").replace("\r\n", "\n"),
            error_output=completed_process.stderr.decode("utf-8").replace("\r\n", "\n"),
        )

    def run_successfully(self, *arguments: str) -> str:
        """Run the script, fail the test unless it exits with 0, and return its output."""
        command_run = self.run_authoring(*arguments)
        self.assertEqual(
            command_run.exit_code,
            0,
            f"{' '.join(arguments)} failed:\n{command_run.output}{command_run.error_output}",
        )
        return command_run.output

    def work_folder(self, work_id: str) -> Path:
        """Return the folder of a work."""
        return self.project_root / WORKS_RELATIVE_PATH / work_id

    def write_work_file(self, work_id: str, file_name: str, text: str, line_ending: str = "\n") -> None:
        """Write one file of a work in UTF-8 with the given line ending."""
        file_path = self.work_folder(work_id) / file_name
        file_path.write_bytes(text.replace("\n", line_ending).encode("utf-8"))

    def read_state(self, work_id: str) -> dict[str, Any]:
        """Return the content of work.json of a work."""
        return json.loads((self.work_folder(work_id) / "work.json").read_text(encoding="utf-8"))

    def status(self, work_id: str) -> dict[str, Any]:
        """Return the status of a work as JSON."""
        return json.loads(self.run_successfully("status", work_id, "--json"))

    def create_filled_work(self, work_id: str) -> None:
        """Create a work whose brief, sources, intent, outline and draft are filled."""
        self.run_successfully("new", work_id, "--title", "検証から先に整える")
        self.write_work_file(work_id, "brief.md", BRIEF_TEXT)
        self.write_work_file(work_id, "sources.md", SOURCES_TEXT)
        self.write_work_file(work_id, "intent.md", INTENT_TEXT)
        self.write_work_file(work_id, "outline.md", OUTLINE_TEXT)
        self.write_work_file(work_id, "draft.md", DRAFT_TEXT)

    def create_reviewed_work(self, work_id: str, review: str = REVIEW_TEXT) -> None:
        """Create a filled work, write its review, and record the review."""
        self.create_filled_work(work_id)
        self.write_work_file(work_id, "review.md", review)
        self.run_successfully("record-review", work_id)

    def create_approved_work(self, work_id: str) -> None:
        """Create a reviewed work and record the author's approval."""
        self.create_reviewed_work(work_id)
        self.run_successfully("approve", work_id, "--statement", "この内容で公開してよい")


class NewWorkTests(AuthoringTestCase):
    """Creating, resuming and keeping works apart."""

    def test_new_work_is_made_from_the_templates(self) -> None:
        """new copies every template and writes work.json with the version, ID, title and time."""
        output = self.run_successfully("new", "verification-first", "--title", "検証から先に整える")
        self.assertIn("created: .agents/authoring/works/verification-first", output)
        self.assertIn("next: interview", output)
        work_folder = self.work_folder("verification-first")
        for template_path in TEMPLATES_DIRECTORY.iterdir():
            self.assertEqual((work_folder / template_path.name).read_bytes(), template_path.read_bytes())

        state = self.read_state("verification-first")
        self.assertEqual(
            (state["version"], state["id"], state["title"]),
            (1, "verification-first", "検証から先に整える"),
        )
        self.assertRegex(state["createdAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

    def test_templates_pass_the_check(self) -> None:
        """A fresh work has no error and no warning: the templates follow the format."""
        self.run_successfully("new", "fresh")
        output = self.run_successfully("check", "fresh")
        self.assertIn("result: passed (0 errors, 0 warnings)", output)

    def test_status_of_a_resumed_work_reads_the_earlier_state(self) -> None:
        """A later run reads what earlier runs recorded and what the files hold."""
        self.create_reviewed_work("resumed")
        work_status = self.status("resumed")
        self.assertEqual(work_status["title"], "検証から先に整える")
        self.assertEqual(work_status["files"]["sources"]["count"], 2)
        self.assertEqual(work_status["files"]["intent"]["count"], 2)
        self.assertEqual(work_status["files"]["outline"]["chapters"], 2)
        self.assertEqual(work_status["review"]["state"], "current")
        self.assertEqual(work_status["next"], "approve")
        text_output = self.run_successfully("status", "resumed")
        self.assertIn("review   : current", text_output)
        self.assertIn("next     : approve", text_output)

    def test_works_are_kept_apart(self) -> None:
        """Files and records of one work do not change the state of another."""
        self.create_reviewed_work("first-work")
        self.run_successfully("new", "second-work")
        second_status = self.status("second-work")
        self.assertEqual(second_status["files"]["sources"]["count"], 0)
        self.assertEqual(second_status["review"]["state"], "none")
        self.assertEqual(second_status["next"], "interview")
        self.assertNotIn("review", self.read_state("second-work"))
        list_output = self.run_successfully("list")
        self.assertIn("first-work  next: approve", list_output)
        self.assertIn("second-work  next: interview", list_output)

    def test_new_with_an_existing_id_is_refused(self) -> None:
        """A second new with the same ID changes nothing."""
        self.run_successfully("new", "taken")
        self.write_work_file("taken", "brief.md", BRIEF_TEXT)
        state_before = self.read_state("taken")
        command_run = self.run_authoring("new", "taken", "--title", "別の記事")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("refused: work 'taken' already exists", command_run.output)
        self.assertEqual((self.work_folder("taken") / "brief.md").read_text(encoding="utf-8"), BRIEF_TEXT)
        self.assertEqual(self.read_state("taken"), state_before)

    def test_invalid_work_ids_are_refused(self) -> None:
        """IDs with capitals, underscores, a leading hyphen, or more than 64 characters are usage errors."""
        for invalid_id in ("Upper", "under_score", "-leading", "a" * 65, "dot.ted"):
            with self.subTest(work_id=invalid_id):
                command_run = self.run_authoring("new", "--", invalid_id)
                self.assertEqual(command_run.exit_code, 2)
                self.assertIn("invalid work ID", command_run.error_output)

        self.assertFalse((self.project_root / WORKS_RELATIVE_PATH).exists())
        self.run_successfully("new", "a" * 64)

    def test_unknown_work_is_refused(self) -> None:
        """Commands on a work that does not exist are refused."""
        command_run = self.run_authoring("status", "missing-work")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("refused: no work 'missing-work'", command_run.output)

    def test_new_from_an_existing_draft_copies_it(self) -> None:
        """--from copies the draft, records its origin and S-01, and never changes the original."""
        original_path = self.project_root / "drafts" / "kettle.md"
        original_path.parent.mkdir()
        original_bytes = "# Kettle の話\r\n\r\n既存の原稿。\r\n".encode("utf-8")
        original_path.write_bytes(original_bytes)
        output = self.run_successfully("new", "from-draft", "--from", "drafts/kettle.md")
        self.assertIn("origin: drafts/kettle.md", output)
        self.assertIn("next: review", output)
        self.assertEqual(original_path.read_bytes(), original_bytes)
        self.assertEqual((self.work_folder("from-draft") / "draft.md").read_bytes(), original_bytes)
        state = self.read_state("from-draft")
        self.assertEqual(state["origin"]["path"], "drafts/kettle.md")
        self.assertEqual(len(state["origin"]["sha256"]), 64)
        sources_text = (self.work_folder("from-draft") / "sources.md").read_text(encoding="utf-8")
        self.assertIn("## S-01", sources_text)
        self.assertIn("- 種類: 既存原稿\n- 参照先: drafts/kettle.md\n- 裏付けるもの: 既存の原稿\n", sources_text)
        self.assertIn("- 由来: 未確認\n- 公開: 未確認\n- 確認: 未確認\n", sources_text)
        self.assertIn("result: passed", self.run_successfully("check", "from-draft", "--stage", "review"))

        self.write_work_file("from-draft", "review.md", review_text().replace("種類: 完全", "種類: 原稿のみ").replace(
            "主張の忠実性: 合格",
            "主張の忠実性: 判定不能",
        ).replace("熱量の忠実性: 合格", "熱量の忠実性: 判定不能"))
        self.run_successfully("record-review", "from-draft")
        self.run_successfully("approve", "from-draft", "--statement", "原稿だけのレビューで公開してよい")
        self.run_successfully("export", "from-draft", "--to", "out/kettle.md")
        self.assertEqual(original_path.read_bytes(), original_bytes)

    def test_new_from_a_missing_or_internal_draft_is_refused(self) -> None:
        """--from refuses a file that does not exist and a file inside the pack's folder."""
        command_run = self.run_authoring("new", "from-missing", "--from", "nowhere.md")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("does not exist", command_run.output)
        self.assertFalse(self.work_folder("from-missing").exists())

        self.run_successfully("new", "inner")
        command_run = self.run_authoring("new", "from-inner", "--from", ".agents/authoring/works/inner/notes.md")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("is inside .agents/authoring/", command_run.output)
        self.assertFalse(self.work_folder("from-inner").exists())


class FormatCheckTests(AuthoringTestCase):
    """The format errors and warnings that check finds in any stage."""

    def setUp(self) -> None:
        """Create a filled work to break in each test."""
        super().setUp()
        self.create_filled_work("format")

    def check_output(self, expected_exit_code: int) -> str:
        """Run check on the work, assert its exit code, and return its output."""
        command_run = self.run_authoring("check", "format")
        self.assertEqual(command_run.exit_code, expected_exit_code, command_run.output)
        return command_run.output

    def test_filled_work_passes(self) -> None:
        """The filled work has no error, and a choice followed by a note in brackets is accepted."""
        output = self.check_output(0)
        self.assertIn("result: passed (0 errors, 0 warnings)", output)

    def test_malformed_ids_are_errors(self) -> None:
        """An ID with one digit, without a hyphen, or with another file's letter is an error."""
        self.write_work_file(
            "format",
            "sources.md",
            SOURCES_TEXT + "\n## S-3 一桁\n\n## S04 ハイフンなし\n\n## I-05 別の文字\n",
        )
        output = self.check_output(1)
        self.assertIn("malformed ID 'S-3'", output)
        self.assertIn("malformed ID 'S04'", output)
        self.assertIn("malformed ID 'I-05'", output)

    def test_free_sections_are_not_items(self) -> None:
        """A second-level heading that does not start with an ID ends the item before it and is not checked."""
        self.write_work_file("format", "sources.md", SOURCES_TEXT + "\n## 補足\n- 種類: 自由な文\n")
        self.check_output(0)

    def test_comments_are_skipped(self) -> None:
        """An item inside an HTML comment is not read."""
        self.write_work_file("format", "sources.md", SOURCES_TEXT + "\n<!--\n## S-1 下書き\n- 種類: 何か\n-->\n")
        self.check_output(0)

    def test_missing_required_key_is_an_error(self) -> None:
        """An item without a required key, or with an empty one, is an error."""
        self.write_work_file("format", "sources.md", SOURCES_TEXT.replace("- 確認: 確認済み\n", "", 1))
        self.write_work_file("format", "outline.md", OUTLINE_TEXT.replace("- 目的: 読者に優先順位の考え方を渡す", "- 目的:"))
        output = self.check_output(1)
        self.assertIn("error: sources.md: S-01: required key '確認' is missing or empty", output)
        self.assertIn("error: outline.md: O-01: required key '目的' is missing or empty", output)

    def test_missing_head_key_is_an_error(self) -> None:
        """A brief without one of its required keys is an error even before the outline stage."""
        self.write_work_file("format", "brief.md", BRIEF_TEXT.replace("- 媒体: 技術ブログ、Markdown\n", ""))
        output = self.check_output(1)
        self.assertIn("error: brief.md: head: required key '媒体' is missing", output)

    def test_value_outside_the_choices_is_an_error(self) -> None:
        """A chosen value that starts with none of the choices is an error."""
        self.write_work_file("format", "intent.md", INTENT_TEXT.replace("- 重要度: 補助", "- 重要度: とても大事"))
        output = self.check_output(1)
        self.assertIn("error: intent.md: I-02: '重要度' is 'とても大事', which starts with none of", output)

    def test_reference_to_a_missing_source_is_an_error(self) -> None:
        """An intent that rests on an undefined source, and an outline that places an undefined intent, are errors."""
        self.write_work_file("format", "intent.md", INTENT_TEXT.replace("- 根拠: S-02\n", "- 根拠: S-02, S-09\n"))
        self.write_work_file("format", "outline.md", OUTLINE_TEXT.replace("- 意図: I-02", "- 意図: I-07"))
        output = self.check_output(1)
        self.assertIn("error: intent.md: I-02: '根拠' refers to S-09, which sources.md does not define", output)
        self.assertIn("error: outline.md: O-02: '意図' refers to I-07, which intent.md does not define", output)

    def test_intent_without_a_source_is_an_error(self) -> None:
        """'根拠' of an intent needs at least one source, and lists IDs only."""
        self.write_work_file("format", "intent.md", INTENT_TEXT.replace("- 根拠: S-02\n", "- 根拠: なし\n"))
        output = self.check_output(1)
        self.assertIn("error: intent.md: I-02: '根拠' needs at least one ID", output)

        self.write_work_file("format", "intent.md", INTENT_TEXT.replace("- 根拠: S-02\n", "- 根拠: 会話のどこか\n"))
        output = self.check_output(1)
        self.assertIn("'根拠' lists '会話のどこか', which is not an ID", output)

    def test_duplicate_id_is_an_error(self) -> None:
        """Two items with the same ID in one file are an error."""
        duplicated_source = SOURCES_TEXT.split("## S-02")[0].replace("# Sources\n\n", "")
        self.write_work_file("format", "sources.md", SOURCES_TEXT + "\n" + duplicated_source)
        output = self.check_output(1)
        self.assertIn("duplicate ID 'S-01'", output)

    def test_private_intent_in_the_outline_is_an_error(self) -> None:
        """The outline must not place an intent whose publication is private."""
        self.write_work_file(
            "format",
            "intent.md",
            INTENT_TEXT + intent_item("I-03", importance="任意", publication="非公開"),
        )
        self.write_work_file("format", "outline.md", OUTLINE_TEXT.replace("- 意図: I-02", "- 意図: I-02、I-03"))
        output = self.check_output(1)
        self.assertIn("error: outline.md: O-02: places I-03, whose publication is '非公開'", output)

    def test_value_continues_on_indented_lines(self) -> None:
        """A value continues on the next lines when they are indented by two spaces."""
        self.write_work_file(
            "format",
            "intent.md",
            INTENT_TEXT.replace("- 根拠: S-02\n", "- 根拠: S-02,\n  S-09\n"),
        )
        output = self.check_output(1)
        self.assertIn("refers to S-09", output)

    def test_warnings_do_not_fail_the_check(self) -> None:
        """Strong heat without its reason, unconfirmed intents, public intents on private sources and required
        intents on contradicted sources are warnings only."""
        private_source = (
            "\n## S-03 社内の資料\n- 種類: その他\n- 参照先: 社内 wiki\n- 裏付けるもの: 内部の事情\n"
            "- 由来: 外部\n- 公開: 非公開\n- 確認: 矛盾あり\n"
        )
        self.write_work_file("format", "sources.md", SOURCES_TEXT + private_source)
        self.write_work_file(
            "format",
            "intent.md",
            INTENT_TEXT +
            intent_item("I-03", importance="任意", heat="非常に強い") +
            intent_item("I-04", importance="任意", confirmation="推定") +
            intent_item("I-05", importance="任意", basis="S-03") +
            intent_item("I-06", importance="必須", basis="S-01, S-03") +
            intent_item("I-07", importance="必須", confirmation="却下", heat="強い", basis="S-03"),
        )
        self.write_work_file("format", "outline.md", OUTLINE_TEXT.replace("- 意図: I-02", "- 意図: I-02, I-06"))
        output = self.check_output(0)
        self.assertIn("warning: intent.md: I-03: heat is '非常に強い' but '熱量の理由' is missing", output)
        self.assertIn("warning: intent.md: I-04: is not confirmed by the author yet ('確認: 推定')", output)
        self.assertIn("warning: intent.md: I-05: is '公開可' but every source behind it is '非公開'", output)
        self.assertIn("warning: intent.md: I-06: is required but rests on S-03, marked '矛盾あり'", output)
        self.assertNotIn("I-07", output)
        self.assertIn("result: passed (0 errors, 4 warnings)", output)


class StageCheckTests(AuthoringTestCase):
    """The conditions of each stage, and the refusals of approve."""

    def test_outline_stage_needs_the_brief_sources_and_intent(self) -> None:
        """A fresh work fails the outline stage; a filled one passes it."""
        self.run_successfully("new", "fresh")
        command_run = self.run_authoring("check", "fresh", "--stage", "outline")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("error: brief.md: head: '読者' is empty", command_run.output)
        self.assertIn("error: sources.md: file: has no source", command_run.output)
        self.assertIn("error: intent.md: file: has no intent that is not rejected", command_run.output)

        self.create_filled_work("filled")
        self.run_successfully("check", "filled", "--stage", "outline")

    def test_draft_stage_needs_every_required_intent_in_a_chapter(self) -> None:
        """A required intent missing from every chapter fails the draft stage; a rejected one does not count."""
        self.create_filled_work("chapters")
        self.run_successfully("check", "chapters", "--stage", "draft")
        self.write_work_file(
            "chapters",
            "intent.md",
            INTENT_TEXT + intent_item("I-03") + intent_item("I-04", confirmation="却下"),
        )
        command_run = self.run_authoring("check", "chapters", "--stage", "draft")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("error: outline.md: file: places the required intent I-03 in no chapter", command_run.output)
        self.assertNotIn("I-04 in no chapter", command_run.output)

        self.write_work_file("chapters", "outline.md", "# Outline\n")
        command_run = self.run_authoring("check", "chapters", "--stage", "draft")
        self.assertIn("error: outline.md: file: has no chapter", command_run.output)

    def test_review_stage_needs_a_draft(self) -> None:
        """The template of the draft is a comment only, which counts as empty."""
        self.run_successfully("new", "no-draft")
        command_run = self.run_authoring("check", "no-draft", "--stage", "review")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("error: draft.md: file: is empty", command_run.output)
        record_run = self.run_authoring("record-review", "no-draft")
        self.assertEqual(record_run.exit_code, 1)
        self.assertIn("refused: review.md: required key '種類' is missing or empty", record_run.output)
        self.assertIn("refused: draft.md: file: is empty", record_run.output)

    def assert_approval_refused(self, work_id: str, expected_reason: str) -> None:
        """Assert that approve refuses the work for the reason and records nothing, and that check agrees."""
        command_run = self.run_authoring("approve", work_id, "--statement", "公開してよい")
        self.assertEqual(command_run.exit_code, 1, command_run.output)
        self.assertIn(f"refused: {expected_reason}", command_run.output)
        self.assertNotIn("approval", self.read_state(work_id))
        stage_run = self.run_authoring("check", work_id, "--stage", "approve")
        self.assertEqual(stage_run.exit_code, 1)
        self.assertIn(f"error: {expected_reason}", stage_run.output)

    def test_open_blocker_refuses_the_approval(self) -> None:
        """A BLOCKER that is not fixed or dismissed refuses the approval, and status asks for a revision."""
        self.create_reviewed_work("blocker", review=review_text(severity="BLOCKER", state="据え置き"))
        self.assert_approval_refused("blocker", "review.md: findings: 1 BLOCKER not fixed or dismissed")
        work_status = self.status("blocker")
        self.assertEqual(work_status["files"]["review"]["unresolvedBlocker"], 1)
        self.assertEqual(work_status["next"], "revise")

    def test_open_major_refuses_the_approval(self) -> None:
        """A MAJOR that waits for the author refuses the approval; a MAJOR left as it is by the author does not."""
        self.create_reviewed_work("major", review=review_text(severity="MAJOR", state="著者確認待ち"))
        self.assert_approval_refused("major", "review.md: findings: 1 MAJOR open or waiting for the author")

        self.create_reviewed_work("major-kept", review=review_text(severity="MAJOR", state="据え置き"))
        self.run_successfully("approve", "major-kept", "--statement", "据え置きで公開してよい")

    def test_evaluation_asking_for_a_revision_refuses_the_approval(self) -> None:
        """An evaluation of '要修正' refuses the approval."""
        self.create_reviewed_work("revision", review=review_text(evaluation="要修正"))
        self.assert_approval_refused("revision", "review.md: head: '主張の忠実性' is '要修正'")

    def test_unconfirmed_required_intent_refuses_the_approval(self) -> None:
        """A required intent the author has not confirmed refuses the approval."""
        self.create_filled_work("unconfirmed")
        self.write_work_file("unconfirmed", "intent.md", INTENT_TEXT.replace("- 確認: 確認済み", "- 確認: 推定", 1))
        self.write_work_file("unconfirmed", "review.md", REVIEW_TEXT)
        self.run_successfully("record-review", "unconfirmed")
        self.assert_approval_refused(
            "unconfirmed",
            "intent.md: I-01: is required but not confirmed by the author ('確認: 推定')",
        )

    def test_internal_ids_in_the_draft_refuse_the_approval(self) -> None:
        """An ID defined by the work, or an authoring comment, in the draft refuses the approval."""
        self.create_filled_work("leaking")
        self.write_work_file("leaking", "draft.md", DRAFT_TEXT + "\nこの段落は I-01 を書いた。\n")
        self.write_work_file("leaking", "review.md", REVIEW_TEXT)
        self.run_successfully("record-review", "leaking")
        self.assert_approval_refused("leaking", "draft.md: line 7: carries the internal ID I-01")

        self.write_work_file("leaking", "draft.md", DRAFT_TEXT + "<!-- authoring: 要確認 -->\n")
        self.run_successfully("record-review", "leaking")
        self.assert_approval_refused("leaking", "draft.md: line 6: carries an authoring comment")

    def test_approval_without_a_review_record_is_refused(self) -> None:
        """A review that was written but never recorded does not let the approval through."""
        self.create_filled_work("unrecorded")
        self.write_work_file("unrecorded", "review.md", REVIEW_TEXT)
        self.assert_approval_refused("unrecorded", "work.json: review: no review is recorded")

    def test_empty_statement_is_a_usage_error(self) -> None:
        """approve needs the author's answer."""
        self.create_reviewed_work("silent")
        command_run = self.run_authoring("approve", "silent", "--statement", "  ")
        self.assertEqual(command_run.exit_code, 2)
        self.assertNotIn("approval", self.read_state("silent"))

    def test_approval_records_the_hashes_and_the_statement(self) -> None:
        """A work that meets every condition is approved, and the next step is the export."""
        self.create_reviewed_work("approved")
        output = self.run_successfully("approve", "approved", "--statement", "この内容で公開してよい")
        self.assertIn("approved: approved at ", output)
        approval = self.read_state("approved")["approval"]
        self.assertEqual(approval["statement"], "この内容で公開してよい")
        self.assertEqual(
            sorted(approval["hashes"]),
            ["brief.md", "draft.md", "intent.md", "review.md", "sources.md"],
        )
        self.assertEqual(self.status("approved")["next"], "export")

    def test_record_review_counts_the_findings(self) -> None:
        """record-review keeps the evaluation and the number of findings by severity."""
        self.create_reviewed_work("counted", review=review_text(severity="MAJOR", state="未対応"))
        review_record = self.read_state("counted")["review"]
        self.assertEqual(review_record["evaluation"]["主張の忠実性"], "合格")
        self.assertEqual(review_record["findings"]["total"], 1)
        self.assertEqual(review_record["findings"]["bySeverity"]["MAJOR"], 1)
        self.assertEqual(review_record["findings"]["unresolvedMajor"], 1)

    def test_review_of_the_draft_alone_cannot_pass_the_intent(self) -> None:
        """A review of kind '原稿のみ' that passes the fidelity to the intent is refused by record-review."""
        self.create_filled_work("draft-only")
        self.write_work_file("draft-only", "review.md", REVIEW_TEXT.replace("種類: 完全", "種類: 原稿のみ"))
        command_run = self.run_authoring("record-review", "draft-only")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("must give '判定不能' for '主張の忠実性'", command_run.output)


class StalenessTests(AuthoringTestCase):
    """Records that no longer match the files."""

    def test_changes_make_the_review_and_the_approval_stale(self) -> None:
        """A change to the draft, the intent, the sources or the brief makes both records stale."""
        changes = (
            ("draft.md", DRAFT_TEXT + "\n一文を足した。\n"),
            ("intent.md", INTENT_TEXT.replace("控えめに伝える", "控えめに書く")),
            ("sources.md", SOURCES_TEXT.replace("notes/kettle-log.md", "notes/kettle-log-2.md")),
            ("brief.md", BRIEF_TEXT.replace("技術ブログ", "社内ブログ")),
        )
        for file_name, changed_text in changes:
            with self.subTest(file_name=file_name):
                work_id = f"stale-{file_name.split('.')[0]}"
                self.create_approved_work(work_id)
                self.assertEqual(self.status(work_id)["approval"]["state"], "current")
                self.write_work_file(work_id, file_name, changed_text)
                work_status = self.status(work_id)
                self.assertEqual(work_status["review"], {"state": "stale", "changed": [file_name]})
                self.assertEqual(work_status["approval"], {"state": "stale", "changed": [file_name]})
                self.assertEqual(work_status["next"], "review")
                self.assertIn(
                    f"approval : stale (changed: {file_name})",
                    self.run_successfully("status", work_id),
                )
                stage_run = self.run_authoring("check", work_id, "--stage", "approve")
                self.assertIn(f"the recorded review is stale (changed: {file_name})", stage_run.output)

    def test_line_endings_alone_do_not_make_records_stale(self) -> None:
        """Rewriting every reviewed file with CRLF and a byte order mark keeps the records current."""
        self.create_approved_work("line-endings")
        texts = {
            "brief.md": BRIEF_TEXT,
            "sources.md": SOURCES_TEXT,
            "intent.md": INTENT_TEXT,
            "draft.md": DRAFT_TEXT,
            "review.md": REVIEW_TEXT,
        }
        for file_name, text in texts.items():
            file_path = self.work_folder("line-endings") / file_name
            file_path.write_bytes(b"\xef\xbb\xbf" + text.replace("\n", "\r\n").encode("utf-8"))

        work_status = self.status("line-endings")
        self.assertEqual(work_status["review"]["state"], "current")
        self.assertEqual(work_status["approval"]["state"], "current")
        self.assertEqual(work_status["next"], "export")


class ExportTests(AuthoringTestCase):
    """Writing the draft out, and the refusals of export."""

    def test_existing_destination_needs_overwrite(self) -> None:
        """An existing file is not replaced without --overwrite."""
        self.create_approved_work("existing")
        destination_path = self.project_root / "published.md"
        destination_path.write_text("前の版", encoding="utf-8")
        command_run = self.run_authoring("export", "existing", "--to", "published.md")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("the destination exists (pass --overwrite)", command_run.output)
        self.assertEqual(destination_path.read_text(encoding="utf-8"), "前の版")

        self.run_successfully("export", "existing", "--to", "published.md", "--overwrite")
        self.assertEqual(destination_path.read_text(encoding="utf-8"), DRAFT_TEXT)

    def test_destination_outside_the_root_needs_allow_outside(self) -> None:
        """A destination outside the project root is refused without --allow-outside."""
        self.create_approved_work("outside")
        outside_path = self.temporary_root / "elsewhere" / "article.md"
        command_run = self.run_authoring("export", "outside", "--to", str(outside_path))
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("outside the project root (pass --allow-outside)", command_run.output)
        self.assertFalse(outside_path.exists())

        self.run_successfully("export", "outside", "--to", str(outside_path), "--allow-outside")
        self.assertEqual(outside_path.read_text(encoding="utf-8"), DRAFT_TEXT)

    def test_destination_inside_agents_is_refused(self) -> None:
        """Nothing is exported into .agents/, even with --allow-outside."""
        self.create_approved_work("inside")
        for destination in (".agents/published.md", ".agents/authoring/works/inside/out.md"):
            with self.subTest(destination=destination):
                command_run = self.run_authoring("export", "inside", "--to", destination, "--allow-outside")
                self.assertEqual(command_run.exit_code, 1)
                self.assertIn("the destination is inside .agents/", command_run.output)
                self.assertFalse((self.project_root / destination).exists())

    def test_draft_with_internal_ids_is_not_exported(self) -> None:
        """A draft that carries an internal ID or an authoring comment is not written out."""
        self.create_filled_work("leaking")
        self.write_work_file("leaking", "draft.md", DRAFT_TEXT + "根拠は S-02 にある。\n")
        command_run = self.run_authoring("export", "leaking", "--to", "out.md")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("carries the internal ID S-02", command_run.output)
        self.assertFalse((self.project_root / "out.md").exists())

        self.run_successfully("new", "template-draft")
        command_run = self.run_authoring("export", "template-draft", "--to", "template.md")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("draft.md is empty", command_run.output)
        self.assertIn("carries an authoring comment", command_run.output)

    def test_unapproved_export_says_not_approved(self) -> None:
        """A draft without an approval, or with a stale one, is written out with NOT approved."""
        self.create_filled_work("unapproved")
        output = self.run_successfully("export", "unapproved", "--to", "out/unapproved.md")
        self.assertIn("exported: out/unapproved.md", output)
        self.assertIn("NOT approved: no approval is recorded", output)
        export_record = self.read_state("unapproved")["export"]
        self.assertEqual((export_record["path"], export_record["isApproved"]), ("out/unapproved.md", False))
        self.assertEqual(len(export_record["sha256"]), 64)

        self.create_approved_work("stale-approval")
        self.write_work_file("stale-approval", "draft.md", DRAFT_TEXT + "承認の後に足した。\n")
        output = self.run_successfully("export", "stale-approval", "--to", "out/stale.md")
        self.assertIn("NOT approved: the approval is stale (changed: draft.md)", output)

    def test_approved_export_finishes_the_work(self) -> None:
        """An approved draft is exported as it is, and the work is done until the draft changes."""
        self.create_approved_work("finished")
        output = self.run_successfully("export", "finished", "--to", "public/finished.md")
        self.assertEqual(output.splitlines()[-1], "approved")
        self.assertEqual(
            (self.project_root / "public" / "finished.md").read_bytes(),
            (self.work_folder("finished") / "draft.md").read_bytes(),
        )
        self.assertTrue(self.read_state("finished")["export"]["isApproved"])
        self.assertEqual(self.status("finished")["next"], "done")


class LeaseTests(AuthoringTestCase):
    """Claiming and releasing the lease of a work."""

    def setUp(self) -> None:
        """Create the work whose lease the tests take."""
        super().setUp()
        self.run_successfully("new", "leased")

    def lease_path(self) -> Path:
        """Return the lease file of the work."""
        return self.work_folder("leased") / "lease.json"

    def test_claim_makes_a_token_and_refuses_another_holder(self) -> None:
        """A claim without a holder makes a token; another holder is refused while the lease lasts."""
        output = self.run_successfully("claim", "leased")
        token_match = _HOLDER_TOKEN_PATTERN.search(output)
        self.assertIsNotNone(token_match, output)
        first_holder = token_match.group(1)
        expires_at = json.loads(self.lease_path().read_text(encoding="utf-8"))["expiresAt"]

        command_run = self.run_authoring("claim", "leased", "--holder", "second-session")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn(f"held by {first_holder} until {expires_at}", command_run.output)

        extension_output = self.run_successfully("claim", "leased", "--holder", first_holder)
        self.assertIn("extended", extension_output)
        self.assertEqual(self.status("leased")["lease"]["holder"], first_holder)

    def test_take_over_replaces_the_holder(self) -> None:
        """--take-over takes a lease that another holder still has."""
        self.run_successfully("claim", "leased", "--holder", "first-session")
        output = self.run_successfully("claim", "leased", "--holder", "second-session", "--take-over")
        self.assertIn("taken over from: first-session", output)
        self.assertEqual(self.status("leased")["lease"]["holder"], "second-session")

    def test_expired_lease_is_free(self) -> None:
        """A lease past its expiry is free for another holder."""
        self.run_successfully("claim", "leased", "--holder", "first-session")
        lease = json.loads(self.lease_path().read_text(encoding="utf-8"))
        lease["expiresAt"] = "2000-01-01T00:00:00Z"
        self.lease_path().write_text(json.dumps(lease), encoding="utf-8")
        self.assertEqual(self.status("leased")["lease"]["state"], "expired")
        self.run_successfully("claim", "leased", "--holder", "second-session")
        self.assertEqual(self.status("leased")["lease"]["state"], "held")

    def test_release_only_by_the_holder(self) -> None:
        """release removes the lease only for its holder."""
        self.run_successfully("claim", "leased", "--holder", "first-session")
        command_run = self.run_authoring("release", "leased", "--holder", "second-session")
        self.assertEqual(command_run.exit_code, 1)
        self.assertTrue(self.lease_path().is_file())
        self.run_successfully("release", "leased", "--holder", "first-session")
        self.assertFalse(self.lease_path().exists())
        self.assertEqual(self.status("leased")["lease"]["state"], "free")


class ExternalReviewTests(AuthoringTestCase):
    """Granting, staging and cleaning an external review."""

    def setUp(self) -> None:
        """Create a filled work to grant."""
        super().setUp()
        self.create_filled_work("external")

    def stage_directory(self, output: str) -> Path:
        """Return the folder that external stage printed."""
        stage_match = re.search(r"^stage: (.+)$", output, re.MULTILINE)
        self.assertIsNotNone(stage_match, output)
        return Path(stage_match.group(1).strip())

    def grant(self, artifacts: str = "draft,intent") -> None:
        """Record a grant for the fictional peer."""
        self.run_successfully(
            "external",
            "grant",
            "external",
            "--peer",
            "fictional-peer",
            "--artifacts",
            artifacts,
            "--statement",
            "原稿と意図なら見せてよい",
        )

    def test_stage_without_a_grant_is_refused(self) -> None:
        """No grant, no staged folder."""
        command_run = self.run_authoring("external", "stage", "external")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("no external review is granted", command_run.output)
        self.assertEqual(list(self.system_temporary_directory.iterdir()), [])

    def test_stage_copies_only_the_granted_files(self) -> None:
        """The staged folder holds the mark and the granted files that exist, and nothing else."""
        self.grant("draft,intent")
        output = self.run_successfully("external", "stage", "external")
        stage_directory = self.stage_directory(output)
        self.assertEqual(stage_directory.parent.resolve(), self.system_temporary_directory)
        self.assertTrue(stage_directory.name.startswith("adf-authoring-"))
        self.assertEqual(
            sorted(entry.name for entry in stage_directory.iterdir()),
            [".adf-authoring-stage", "draft.md", "intent.md"],
        )
        self.assertEqual(
            (stage_directory / "intent.md").read_bytes(),
            (self.work_folder("external") / "intent.md").read_bytes(),
        )
        self.assertIn("file: draft.md", output)
        self.assertNotIn("sources.md", output)
        self.assertEqual(self.status("external")["external"]["state"], "current")

    def test_changed_sources_make_the_grant_stale(self) -> None:
        """A change to the sources refuses the stage until the author grants again; a change to the draft does not."""
        self.grant()
        self.write_work_file("external", "draft.md", DRAFT_TEXT + "一文を足した。\n")
        self.run_successfully("external", "stage", "external")

        self.write_work_file("external", "sources.md", SOURCES_TEXT.replace("公開: 公開可", "公開: 非公開", 1))
        command_run = self.run_authoring("external", "stage", "external")
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("the grant is stale (changed: sources.md)", command_run.output)
        self.assertEqual(self.status("external")["external"], {
            "state": "stale",
            "changed": ["sources.md"],
            "peer": "fictional-peer",
            "artifacts": ["draft", "intent"],
        })

        self.grant()
        self.run_successfully("external", "stage", "external")

    def test_revoke_removes_the_grant(self) -> None:
        """After revoke, stage is refused again."""
        self.grant()
        self.run_successfully("external", "revoke", "external")
        self.assertEqual(self.run_authoring("external", "stage", "external").exit_code, 1)

    def test_grant_refuses_unknown_artifacts_and_an_empty_statement(self) -> None:
        """Artifacts outside the files of a work, and a grant without the author's answer, are usage errors."""
        unknown_run = self.run_authoring(
            "external", "grant", "external", "--peer", "fictional-peer", "--artifacts", "draft,secrets",
            "--statement", "見せてよい",
        )
        self.assertEqual(unknown_run.exit_code, 2)
        self.assertIn("unknown artifact 'secrets'", unknown_run.error_output)
        silent_run = self.run_authoring(
            "external", "grant", "external", "--peer", "fictional-peer", "--artifacts", "draft", "--statement", "",
        )
        self.assertEqual(silent_run.exit_code, 2)
        self.assertNotIn("external", self.read_state("external"))

    def test_clean_removes_only_staged_folders(self) -> None:
        """clean removes a staged folder, and refuses folders without the mark or outside the temporary folder."""
        unmarked_directory = self.system_temporary_directory / "adf-authoring-unmarked"
        unmarked_directory.mkdir()
        (unmarked_directory / "keep.md").write_text("残す", encoding="utf-8")
        command_run = self.run_authoring("external", "clean", str(unmarked_directory))
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("has no .adf-authoring-stage", command_run.output)
        self.assertTrue((unmarked_directory / "keep.md").is_file())

        outside_directory = self.project_root / "adf-authoring-outside"
        outside_directory.mkdir()
        (outside_directory / ".adf-authoring-stage").write_text("work: external\n", encoding="utf-8")
        command_run = self.run_authoring("external", "clean", str(outside_directory))
        self.assertEqual(command_run.exit_code, 1)
        self.assertIn("is not inside the temporary folder", command_run.output)
        self.assertTrue(outside_directory.is_dir())

        self.grant()
        stage_directory = self.stage_directory(self.run_successfully("external", "stage", "external"))
        self.run_successfully("external", "clean", str(stage_directory))
        self.assertFalse(stage_directory.exists())


class ProfilePathTests(AuthoringTestCase):
    """Where the profiles of the author are."""

    def test_profile_paths_follow_the_user_data_area(self) -> None:
        """The global profile is below ADF_HOME, the project profile below the pack's folder in the project."""
        global_path = self.user_data_directory / "authoring" / "profile.md"
        project_path = self.project_root / ".agents" / "authoring" / "profile.md"
        output = self.run_successfully("profile-paths")
        self.assertIn(f"global: {global_path} (missing)", output)
        self.assertIn(f"project: {project_path} (missing)", output)

        global_path.parent.mkdir(parents=True)
        global_path.write_text("# Profile\n", encoding="utf-8")
        output = self.run_successfully("profile-paths")
        self.assertIn(f"global: {global_path} (exists)", output)
        self.assertIn(f"project: {project_path} (missing)", output)


class UsageTests(AuthoringTestCase):
    """Errors in the use of the command line."""

    def test_unknown_stage_is_a_usage_error(self) -> None:
        """A stage outside the four is refused by the parser with exit code 2."""
        self.run_successfully("new", "usage")
        command_run = self.run_authoring("check", "usage", "--stage", "publish")
        self.assertEqual(command_run.exit_code, 2)

    def test_invalid_holder_is_a_usage_error(self) -> None:
        """A holder token with spaces is refused."""
        self.run_successfully("new", "usage")
        command_run = self.run_authoring("claim", "usage", "--holder", "two words")
        self.assertEqual(command_run.exit_code, 2)


if __name__ == "__main__":
    unittest.main()
