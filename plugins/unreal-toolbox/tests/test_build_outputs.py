"""Exercise incremental build protection with synthetic compiler output."""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import build  # noqa: E402
import build_outputs  # noqa: E402


class OutputTests(unittest.TestCase):
    """Use real filenames, timestamps and file moves without launching UE."""

    def test_changes(self) -> None:
        """Keep unrelated and older objects, even when a plugin header changed."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            plugin = root / 'Plugins' / 'Tools'
            source = plugin / 'Source' / 'Header.h'
            source.parent.mkdir(parents=True)
            source.touch()
            os.utime(source, (300, 300))
            outputs = root / 'Intermediate' / 'Build'
            outputs.mkdir(parents=True)
            for name, timestamp in (('old', 250), ('fresh', 350), ('unrelated', 350), ('missing', 350)):
                output = outputs / f'{name}.cpp.obj'
                output.touch()
                os.utime(output, (timestamp, timestamp))
                if name != 'missing':
                    includes = ([] if name == 'unrelated' else [str(source)])
                    output.with_suffix('.dep.json').write_text(
                        json.dumps({'Data': {'Source': 'Example.cpp', 'Includes': includes}}),
                        encoding='utf-8',
                    )

            roots = [directory, str(plugin)]
            self.assertEqual(build_outputs.inspect_outputs(roots, 301_000_000_000)['objects_invalidated'], 0)
            result = build_outputs.inspect_outputs(roots, 200_000_000_000)
            self.assertEqual(result['objects_invalidated'], 1)
            self.assertEqual(result['dependencies_unreadable'], 1)
            self.assertEqual({file.stem for file in outputs.glob('*.obj')}, {'old.cpp', 'unrelated.cpp', 'missing.cpp'})

    def test_direct_source_at_start(self) -> None:
        """Use inclusive timestamps and inspect a plugin object even without a changed header."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            plugin = root / 'Plugins' / 'Tools' / 'Example'
            source = plugin / 'Source' / 'Unit.cpp'
            source.parent.mkdir(parents=True)
            (plugin / 'Example.uplugin').touch()
            generated = source.parent / 'Intermediate' / 'Generated.h'
            generated.parent.mkdir()
            generated.touch()
            source.touch()
            os.utime(source, (300, 300))
            output = plugin / 'Intermediate' / 'Build' / 'Unit.cpp.obj'
            output.parent.mkdir(parents=True)
            output.touch()
            os.utime(output, (300, 300))
            output.with_suffix('.dep.json').write_text(
                json.dumps({'Data': {'Source': os.path.normcase(str(source)), 'Includes': []}}),
                encoding='utf-8-sig',
            )
            broken = output.with_name('Broken.cpp.obj')
            broken.touch()
            broken.with_suffix('.dep.json').write_text('{', encoding='utf-8')

            roots = build.collect_generated_code_roots(directory)
            result = build_outputs.inspect_outputs(roots, 300_000_000_000)
            self.assertEqual(result['sources_changed_during_build'], 1)
            self.assertEqual(result['dependencies_unreadable'], 1)
            self.assertTrue(broken.exists())
            self.assertFalse(output.exists())
            self.assertEqual(source.stat().st_mtime_ns, 300_000_000_000)

    def test_result_adoption(self) -> None:
        """Only an unchanged build can satisfy a waiting session with matching parameters."""
        with tempfile.TemporaryDirectory() as directory, patch.object(build, 'run_coord', return_value=(0, '{}', '')):
            path = str(Path(directory) / 'last-build.json')
            result = {'state': 'completed', 'params_hash': 'same', 'started_at': '2026-01-01T00:00:01Z'}
            for count in (0, 1):
                result['sources_changed_during_build'] = count
                build.write_result_file(path, result)
                adopted = build.wait_for_running_build(path, 'same', '2026-01-01T00:00:00Z')
                self.assertEqual(adopted, (result if count == 0 else None))
