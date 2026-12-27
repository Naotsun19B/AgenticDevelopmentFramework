"""Exercise real directory moves with synthetic UBT products."""

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import build_storage  # noqa: E402
import build  # noqa: E402


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding='utf-8')


def _creation_time(path: Path) -> int:
    """Read the creation time as UBT sees it (st_ctime_ns is deprecated for this since Python 3.12)."""
    metadata = path.stat()
    return getattr(metadata, 'st_birthtime_ns', metadata.st_ctime_ns)


def _key(minor: int) -> str:
    return build_storage.engine_key('UE', {'MajorVersion': 5, 'MinorVersion': minor})


class StorageTests(unittest.TestCase):
    """Use isolated project and storage roots on the same volume."""

    def test_global_root(self) -> None:
        """Use the project directory name, not the uproject filename."""
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {'ADF_HOME': directory}):
            root = Path(directory).resolve()
            project = root / 'Projects/UnrealAIIntegrationPlatform'
            storage = root / 'Epic Games/UEBuildStorage'
            config = {'build_storage_root': str(storage)}
            _write(root / 'config/unreal-toolbox.json', json.dumps(config))
            with build_storage.building(project, [str(project)], {}, _key(7)):
                _write(project / 'Intermediate/Build/App.obj', 'old')
            with build_storage.building(project, [str(project)], {}, _key(8)):
                self.assertTrue((storage / project.name / _key(7) / 'Intermediate/Build/App.obj').exists())
            with self.assertRaisesRegex(ValueError, 'another project'):
                build_storage.manage(root / 'Other' / project.name, {}, None)

    def test_verified_copy(self) -> None:
        """Exercise publication, corruption and interrupted cleanup across volumes."""
        with (
            tempfile.TemporaryDirectory(dir=os.environ.get('ADF_TEST_PROJECT_DIR')) as directory,
            tempfile.TemporaryDirectory(dir=os.environ.get('ADF_TEST_STORAGE_DIR')) as storage,
        ):
            project = Path(directory).resolve()
            roots = [str(project)]
            config = {'path': storage}
            if os.environ.get('ADF_TEST_STORAGE_DIR'):
                self.assertNotEqual(project.stat().st_dev, Path(storage).stat().st_dev)
                self._check_copy(project, roots, config)
            else:
                with patch.object(build_storage, '_is_same_volume', return_value=False):
                    self._check_copy(project, roots, config)

    def _check_copy(self, project: Path, roots: list[str], config: dict) -> None:
        output = project / 'Intermediate/Build/Win64/App.obj'
        binary = project / 'Binaries/Win64/App.dll'
        with build_storage.building(project, roots, config, _key(7)):
            _write(output, 'object')
            _write(binary, 'binary')
            # An hour-old build separates its write time from the time of any copy.
            modified = output.stat().st_mtime_ns - 3_600_000_000_000
            for path in (output, binary):
                os.utime(path, ns=(modified, modified))

        def corrupt(_source: Path, destination: Path, **_options: object) -> None:
            _write(destination / 'Win64/App.obj', 'broken')
            os.utime(destination / 'Win64/App.obj', ns=(modified, modified))

        with patch.object(build_storage.shutil, 'copytree', corrupt), self.assertRaisesRegex(ValueError, 'verification'):
            with build_storage.building(project, roots, config, _key(8)):
                self.fail('Accepted a corrupt copy')
        self.assertEqual(output.read_text(encoding='utf-8'), 'object')

        if os.name == 'nt':
            denied = patch.object(build_storage, '_set_creation_time', side_effect=PermissionError('denied'))
            with denied, self.assertRaisesRegex(PermissionError, 'denied'):
                with build_storage.building(project, roots, config, _key(8)):
                    self.fail('Accepted a copy with a misleading creation time')
            self.assertEqual(output.read_text(encoding='utf-8'), 'object')
            self.assertEqual(binary.read_text(encoding='utf-8'), 'binary')

        remove = build_storage._remove_output

        def interrupt(path: Path) -> None:
            if path == project / 'Intermediate/Build':
                raise PermissionError('locked')
            remove(path)

        with patch.object(build_storage, '_remove_output', interrupt):
            with self.assertRaises(PermissionError):
                with build_storage.building(project, roots, config, _key(8)):
                    self.fail('Expected a locked source')

        with build_storage.building(project, roots, config, _key(8)):
            self.assertFalse(output.exists())
            self.assertFalse(binary.exists())
        parked = [path for path in Path(project / config['path']).rglob('App.*') if path.is_file()]
        self.assertEqual(len(parked), 2)
        self._check_times(parked, modified)

        # Slots parked before creation times were aligned must recover on their next restore.
        if os.name == 'nt':
            for path in parked:
                build_storage._set_creation_time(path, modified + 1_800_000_000_000)
                self.assertGreater(_creation_time(path), path.stat().st_mtime_ns)
        relocated = {'path': 'Relocated'}
        build_storage.migrate(project, relocated)
        with build_storage.building(project, roots, relocated, _key(7)):
            self.assertEqual(output.read_text(encoding='utf-8'), 'object')
            self.assertEqual(binary.read_text(encoding='utf-8'), 'binary')
            self._check_times([output, binary], modified)

    def _check_times(self, paths: list[Path], modified: int) -> None:
        """Require the original write time, and on Windows a creation time that is not newer."""
        for path in paths:
            self.assertEqual(path.stat().st_mtime_ns, modified)
            if os.name == 'nt':
                self.assertLessEqual(_creation_time(path), modified)

    @unittest.skipUnless(os.name == 'nt', 'Creation times are only adjusted on Windows')
    def test_creation_time(self) -> None:
        """Change read-only files without touching their write time, and report a missing file."""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'App.dll'
            _write(path, 'binary')
            modified = path.stat().st_mtime_ns
            path.chmod(0o444)
            build_storage._set_creation_time(path, modified - 1_000_000_000)
            self.assertEqual(_creation_time(path), modified - 1_000_000_000)
            self.assertEqual(path.stat().st_mtime_ns, modified)
            path.chmod(0o666)
            with self.assertRaises(FileNotFoundError):
                build_storage._set_creation_time(path.with_name('missing.dll'), modified)

    def test_build_entry(self) -> None:
        """Run build.py with only discovery, coordination and compiler replaced."""
        with tempfile.TemporaryDirectory() as directory:
            project = Path(directory).resolve()
            engine = project / 'UE/Engine'
            output = project / 'Intermediate/Build/Win64/Editor/Inc/example.h'
            settings = project / build.CACHE_FILENAME
            installation = (engine / 'Binaries/DotNET/UnrealBuildTool.exe').as_posix()
            discovery = (installation, str(project / 'Demo.uproject'))
            seen: list[str] = []

            def compile_target(*_arguments: object, **_options: object) -> tuple[int, list, int, list]:
                seen.append((output.read_text(encoding='utf-8') if output.exists() else 'cold'))
                _write(output, str(minor))
                return 0, [], 0, []

            original = Path.cwd()
            os.chdir(project)
            try:
                with (
                    patch.object(sys, 'argv', ['build.py']),
                    patch.object(build, 'ensure_cache', return_value=discovery),
                    patch.object(build, 'coordination_available', return_value=False),
                    patch.object(build, 'running_editor_for_project', return_value=False),
                    patch.object(build, 'run_build_streaming', compile_target),
                ):
                    _write(settings, '{}')
                    for minor in (6, 7, 8, 7):
                        if minor == 7:
                            _write(settings, '{"build_storage":{"enabled":true,"path":"Local Cache"}}')
                        version = {'MajorVersion': 5, 'MinorVersion': minor}
                        _write(engine / 'Build/Build.version', json.dumps(version))
                        with self.assertRaises(SystemExit) as result:
                            build.main()
                        self.assertEqual(result.exception.code, 0)
                        if minor == 6:
                            self.assertFalse((project / 'Saved/UnrealToolbox/storage.json').exists())
            finally:
                os.chdir(original)
            self.assertEqual(seen, ['cold', 'cold', 'cold', '7'])
            self.assertTrue((project / 'Local Cache').is_dir())

    def test_round_trip(self) -> None:
        """Restore project and plugin objects without moving bundled binaries."""
        with tempfile.TemporaryDirectory() as directory:
            project = Path(directory).resolve() / 'Project'
            plugin = project / 'Plugins/Tools'
            vendor = project / 'Plugins/Vendor'
            roots = [str(project), str(plugin), str(vendor)]
            config = {'path': str(project.parent / 'Shared Cache')}
            _write(plugin / 'Source/Tools.cpp', 'source')
            bundled = plugin / 'Binaries/Win64/vendor.dll'
            shipped = vendor / 'Intermediate/Build/precompiled.obj'
            _write(bundled, 'vendor')
            _write(shipped, 'precompiled')
            outputs = (
                project / 'Intermediate/Build/Win64/Editor/Inc/object.obj',
                plugin / 'Intermediate/Build/Tools.obj',
                plugin / 'Binaries/Win64/Tools.dll',
                project / 'Binaries/Win64/App.target',
            )
            for minor in (7, 8, 9):
                with build_storage.building(project, roots, config, _key(minor)):
                    for path in outputs:
                        self.assertFalse(path.exists())
                        _write(path, str(minor))
                    self.assertTrue(bundled.exists())
                    self.assertTrue(shipped.exists())
                    if minor == 7:
                        modified = outputs[0].stat().st_mtime_ns

            with build_storage.building(project, roots, config, _key(7)):
                self.assertEqual(outputs[0].stat().st_mtime_ns, modified)
                for path in outputs:
                    self.assertEqual(path.read_text(encoding='utf-8'), '7')

            listing = io.StringIO()
            with redirect_stdout(listing):
                build_storage.manage(project, config, None)
            self.assertIn(f'{_key(8)} 4 bytes', listing.getvalue())
            self.assertIn(config['path'], listing.getvalue())
            with self.assertRaises(ValueError):
                build_storage.manage(project, config, _key(7))
            with self.assertRaises(ValueError):
                build_storage.manage(project, {'path': 'other'}, None)
            build_storage.manage(project, config, _key(8))
            with build_storage.building(project, roots, config, _key(8)):
                self.assertFalse(outputs[0].exists())

    def test_interrupted_switch(self) -> None:
        """Restart after parking an object directory but before moving the DLL."""
        with tempfile.TemporaryDirectory() as directory:
            project = Path(directory).resolve()
            roots = [str(project)]
            config = {'path': 'Cache'}
            binary = project / 'Binaries/Win64/App.dll'
            output = project / 'Intermediate/Build/App.obj'
            with build_storage.building(project, roots, config, _key(7)):
                _write(output, 'object')
                _write(binary, 'binary')

            rename = Path.rename

            def interrupt(source: Path, destination: Path) -> Path:
                if source == binary:
                    raise PermissionError('locked')
                return rename(source, destination)

            with patch.object(Path, 'rename', interrupt), self.assertRaises(PermissionError):
                with build_storage.building(project, roots, config, _key(8)):
                    self.fail('Compilation started during an incomplete switch')
            self.assertFalse(output.exists())
            self.assertTrue(binary.exists())
            with build_storage.building(project, roots, config, _key(7)):
                self.assertTrue(output.exists())
                self.assertTrue(binary.exists())
            self.assertTrue((project / 'Cache').is_dir())

    def test_identity(self) -> None:
        """Separate roots and patches even with a shared major and minor."""
        version = {'MajorVersion': 5, 'MinorVersion': 7}
        self.assertNotEqual(_key(7), build_storage.engine_key('Other', version))
        self.assertNotEqual(_key(7), build_storage.engine_key('UE', dict(version, PatchVersion=1)))
        with self.assertRaises(ValueError):
            build_storage.engine_key('UE', None)
