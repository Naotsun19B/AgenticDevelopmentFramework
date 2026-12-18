"""Integration checks for the task registry with a stand-in editor."""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import automation_test  # noqa: E402
from task_watch import TaskWatch  # noqa: E402


class TaskWatchTests(unittest.TestCase):
    """Exercise the producer independently of Paseo and an engine installation."""

    def setUp(self) -> None:
        """Keep every result and report in a private data area."""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        environment = patch.dict(os.environ, ADF_HOME=directory.name, PASEO_WORKSPACE_ID='origin')
        environment.start()
        self.addCleanup(environment.stop)

    def test_concurrent_runs(self) -> None:
        """An editor and a compiler never share a progress file."""
        editor = TaskWatch('test', 'Suite')
        compiler = TaskWatch('build', 'Client')
        compiler.consume('[2/3] Compile')
        editor.consume('Found 3 automation tests based on Suite')
        editor.consume('Test Started. Name={Example}')
        editor.consume('Test Completed. Result={Success}')
        for watch in (editor, compiler):
            watch.publish()
        self.assertNotEqual(editor.path, compiler.path)
        for watch, expected in ((editor, 1), (compiler, 2)):
            record = json.loads(watch.path.read_text(encoding='utf-8'))
            self.assertEqual(record['origin'], 'origin')
            self.assertEqual((record['done'], record['total']), (expected, 3))

    def test_stop_and_timeout(self) -> None:
        """Do not depend on a child writing a complete line before it can be stopped."""
        for code in (124, 130):
            watch = TaskWatch('test', 'Suite')
            if code == 130:
                watch.path.with_suffix('.stop').touch()
            result = watch.run([sys.executable, '-c', 'import time; time.sleep(5)'], 0.4)
            self.assertEqual(result, code)
            watch.finish(result)
            self.assertEqual(watch.state['phase'], ('failed' if code == 124 else 'cancelled'))

    def test_report(self) -> None:
        """Run the real report parser and record a failure even when the editor exits cleanly."""
        report = Path(os.environ['ADF_HOME']) / 'report'
        report.mkdir()
        tests = [
            {'state': 'Success'},
            {'state': 'NotRun'},
            {'state': 'Fail', 'fullTestPath': 'Suite.Bad', 'entries': [{'event': {'type': 'Error', 'message': 'bad'}}]},
        ]
        (report / 'index.json').write_text(json.dumps({'tests': tests}), encoding='utf-8')
        command = [sys.executable, '-c', 'print("Test Started. Name={Bad}")']
        with (
            patch.object(sys, 'argv', ['automation_test.py', '--test', 'Suite', '--report-path', str(report)]),
            patch.object(automation_test, 'ensure_cache', return_value=('tool', 'sample.uproject')),
            patch.object(automation_test, 'resolve_engine_root', return_value='engine'),
            patch.object(automation_test, 'find_editor_cmd', return_value=sys.executable),
            patch.object(automation_test, 'build_editor_command', return_value=command),
            patch.object(automation_test, 'coordination_available', return_value=False),
            self.assertRaises(SystemExit) as caught,
        ):
            automation_test.main()

        self.assertEqual(caught.exception.code, 1)
        [record] = report.parent.glob('state/paseo/unreal-tasks/runs/*.json')
        task = json.loads(record.read_text(encoding='utf-8'))
        self.assertEqual(task['phase'], 'failed')
        self.assertEqual((task['passed'], task['failed'], task['skipped']), (1, 1, 1))
        self.assertEqual(task['errors'], ['Suite.Bad: bad'])
        self.assertIn('Bad', task['lines'][0])
