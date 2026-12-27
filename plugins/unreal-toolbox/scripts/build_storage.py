"""Rotate UBT outputs without changing compiler-visible paths."""

import ctypes
import hashlib
import json
import os
import re
import shutil
import stat
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path
from typing import Final

if os.name == 'nt':
    import msvcrt
else:
    import fcntl

# CreateFileW access right that allows changing timestamps, even on read-only files.
_FILE_WRITE_ATTRIBUTES: Final = 0x0100

# CreateFileW sharing mode: other processes may read, write and delete.
_FILE_SHARE_ALL: Final = 0x0007

# CreateFileW disposition: never create a missing file.
_OPEN_EXISTING: Final = 3

# FILETIME of 1970-01-01. FILETIME counts 100-nanosecond units from 1601-01-01.
_UNIX_EPOCH_FILETIME: Final = 116_444_736_000_000_000


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode('utf-8')).hexdigest()[:16]


def engine_key(engine: str, version: dict | None) -> str:
    """Distinguish installations and in-place updates of the same UE release."""
    if not version or not all(type(version.get(field)) is int for field in ('MajorVersion', 'MinorVersion')):
        raise ValueError('Build storage requires a valid Engine/Build/Build.version')

    identity = os.path.normcase(os.path.realpath(engine)) + json.dumps(version, sort_keys=True)
    return f"{version['MajorVersion']}.{version['MinorVersion']}-{_digest(identity)}"


def _save(path: Path, state: dict) -> None:
    """Publish a complete rename checkpoint before changing the tree."""
    temporary = path.with_suffix('.tmp')
    with temporary.open('w', encoding='utf-8') as stream:
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


@contextmanager
def locked(project: Path) -> Iterator[Path]:
    """Serialize builds and management even without session coordination."""
    directory = project / 'Saved/UnrealToolbox'
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'storage.lock').open('a+b') as stream:
        if os.name == 'nt':
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield directory / 'storage.json'


def _checked(root: Path, relative: str) -> Path:
    """Reject links and traversal even when reloading a journal."""
    path = root / relative
    if '..' in Path(relative).parts or Path(relative).anchor or path.resolve() != path:
        raise ValueError(f'Unsafe build storage path: {path}')
    return path


def _slot(base: Path, key: str) -> Path:
    if not re.fullmatch(r'(?:[0-9]+\.[0-9]+|original)-[a-f0-9]{16}', key):
        raise ValueError(f'Invalid build storage key: {key}')
    return _checked(base, key)


def _storage_base(project: Path, config: dict) -> Path:
    """Keep explicit project paths compatible with the original hashed layout."""
    home = Path(os.environ.get('ADF_HOME') or Path.home() / '.adf')
    settings = home / 'config/unreal-toolbox.json'
    if 'path' not in config and settings.is_file():
        root = json.loads(settings.read_text(encoding='utf-8-sig')).get('build_storage_root')
        if root is not None:
            if not isinstance(root, str) or not Path(root).is_absolute():
                raise ValueError('build_storage_root must be an absolute path')
            return _checked(Path(root).resolve(), project.name)

    location = config.get('path', 'Saved/UnrealToolbox/BuildStorage')
    if not isinstance(location, str) or not location.strip():
        raise ValueError('build_storage.path must be a non-empty directory path')

    if Path(location).anchor and not Path(location).is_absolute():
        raise ValueError('Use an absolute or project-relative build_storage.path')

    return _checked((project / location).resolve(), _digest(os.path.normcase(str(project))))


def _load(project: Path, journal: Path, config: dict, *, can_migrate: bool = False) -> tuple[Path, dict]:
    if not isinstance(config, dict):
        raise ValueError('Expected a build_storage object')

    base = _storage_base(project, config)
    if project.is_relative_to(base):
        raise ValueError('Build storage cannot contain the project')

    owner = _checked(base, '.project')
    if owner.exists() and Path(owner.read_text(encoding='utf-8')) != project:
        raise ValueError(f'Build storage belongs to another project: {base}')

    for folder in ('Plugins', 'Intermediate', 'Binaries', 'Source', 'Content'):
        if base.is_relative_to(project / folder):
            raise ValueError(f'Build storage cannot be inside {folder}')

    state: dict = {'active': None, 'slots': {}, 'owned': {}}
    if journal.exists():
        state = json.loads(journal.read_text(encoding='utf-8'))
        if state.get('pending', {}).get('migration') and not can_migrate:
            raise ValueError('Resume --migrate-build-storage before building')

        if (state.get('pending') or state['slots']) and Path(state['base']) != base:
            if can_migrate:
                return base, state
            raise ValueError(f"Run --migrate-build-storage first. Existing storage: {state['base']}")
    state['base'] = str(base)
    return base, state


def _signature(path: Path) -> list[int]:
    metadata = path.stat()
    return [metadata.st_size, metadata.st_mtime_ns]


def _outputs(project: Path, roots: list[str]) -> tuple[list[str], dict[str, list[int]]]:
    """Leave binary-only plugins and unchanged third-party binaries in place."""
    directories: list[str] = []
    binaries: dict[str, list[int]] = {}
    for name in roots:
        root = Path(name)
        if root != project and not any((root / 'Source').rglob('*.cpp')):
            continue

        relative = root.relative_to(project)
        directory = (relative / 'Intermediate/Build').as_posix()
        if _checked(project, directory).is_dir():
            directories.append(directory)

        for path in _checked(project, (relative / 'Binaries').as_posix()).glob('*/*'):
            if path.suffix.lower() not in ('.dll', '.pdb', '.exe', '.target', '.modules', '.lib', '.exp'):
                continue
            filename = path.relative_to(project).as_posix()
            if _checked(project, filename).is_file():
                binaries[filename] = _signature(path)
    return directories, binaries


def _inventory(root: Path) -> dict[str, str]:
    """Hash every file, including its timestamp, and account for empty directories."""
    entries: dict[str, str] = {}
    remaining = [root]
    while remaining:
        path = remaining.pop()
        metadata = path.lstat()
        attributes = getattr(metadata, 'st_file_attributes', 0)
        if stat.S_ISLNK(metadata.st_mode) or attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f'Cannot transfer a linked build output: {path}')

        name = path.relative_to(root).as_posix()
        if stat.S_ISDIR(metadata.st_mode):
            entries[name] = 'directory'
            remaining.extend(path.iterdir())
        elif stat.S_ISREG(metadata.st_mode):
            digest = hashlib.sha256()
            with path.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            entries[name] = f'{metadata.st_mtime_ns}:{digest.hexdigest()}'
        else:
            raise ValueError(f'Unsupported build output: {path}')
    return entries


def _set_creation_time(path: Path, time_ns: int) -> None:
    """Change only the creation time of a file on Windows."""
    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel32.CreateFileW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    )
    kernel32.CreateFileW.restype = wintypes.HANDLE
    kernel32.SetFileTime.argtypes = (wintypes.HANDLE, *[ctypes.POINTER(wintypes.FILETIME)] * 3)
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)

    handle = kernel32.CreateFileW(str(path), _FILE_WRITE_ATTRIBUTES, _FILE_SHARE_ALL, None, _OPEN_EXISTING, 0, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error(), f'Cannot open {path} to set its creation time')

    try:
        ticks = time_ns // 100 + _UNIX_EPOCH_FILETIME
        created = wintypes.FILETIME(ticks & 0xFFFFFFFF, ticks >> 32)
        if not kernel32.SetFileTime(handle, ctypes.byref(created), None, None):
            raise ctypes.WinError(ctypes.get_last_error(), f'Cannot set the creation time of {path}')
    finally:
        kernel32.CloseHandle(handle)


def _align_creation_times(root: Path) -> None:
    """Make copied outputs look as old as the build that wrote them.

    UBT dates an output by the newer of its write and creation times. A copy keeps the write time but is created
    now, which would hide every source edited while the output was parked. Call this on the final path: NTFS can
    give a file renamed to a recently freed name the creation time of the file that had that name before.
    """
    if os.name != 'nt':
        return

    for path in ([root] if root.is_file() else root.rglob('*')):
        if path.is_file():
            _set_creation_time(path, path.stat().st_mtime_ns)


def _remove_output(path: Path) -> None:
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink()


def _inventory_digest(entries: dict[str, str]) -> str:
    return hashlib.sha256(json.dumps(entries, sort_keys=True).encode()).hexdigest()


def _is_same_volume(source: Path, directory: Path) -> bool:
    return source.stat().st_dev == directory.stat().st_dev


def _transfer(source: Path, destination: Path, journal: Path, state: dict) -> None:
    """Publish a verified copy before deleting anything on the source volume."""
    pending = state['pending']
    if 'copy' not in pending:
        pending['copy'] = {'destination': str(destination), 'token': uuid.uuid4().hex}
        _save(journal, state)

    record = pending['copy']
    if Path(record['destination']) != destination or not re.fullmatch('[a-f0-9]{32}', record['token']):
        raise ValueError(f'Unexpected transfer destination: {destination}')

    staging = _checked(destination.parent, '.adf-' + record['token'])
    if not destination.exists():
        if staging.exists():
            # Only our unpublished scratch copy can be incomplete after a crash.
            if not source.exists():
                raise ValueError(f'Missing original output: {source}')
            _remove_output(staging)

        original = _inventory(source)
        if source.is_dir():
            shutil.copytree(source, staging, symlinks=True)
        else:
            shutil.copy2(source, staging)
        copied = _inventory(staging)
        if original != copied or original != _inventory(source):
            raise ValueError(f'Build storage verification failed: {source}')

        record['verified'] = _inventory_digest(copied)
        _save(journal, state)
        if destination.exists():
            raise ValueError(f'Occupied build storage destination: {destination}')
        staging.rename(destination)
    else:
        # Source deletion may have stopped halfway. Check every remaining entry.
        copied = _inventory(destination)
        if staging.exists() or record.get('verified') != _inventory_digest(copied):
            raise ValueError(f'Cannot verify published build storage: {destination}')

        if source.exists() and not _inventory(source).items() <= copied.items():
            raise ValueError(f'Original output changed during recovery: {source}')

    _align_creation_times(destination)
    if source.exists():
        _remove_output(source)
    pending.pop('copy')
    _save(journal, state)


def _move(source: Path, destination: Path, journal: Path, state: dict) -> None:
    if state['pending'].get('copy', {}).get('destination') == str(destination):
        _transfer(source, destination, journal, state)
        return

    if source.exists() == destination.exists():
        raise ValueError(f'Cannot safely resume build storage move: {source} -> {destination}')

    if source.exists():
        destination.parent.mkdir(parents=True, exist_ok=True)
        if _is_same_volume(source, destination.parent):
            source.rename(destination)
        else:
            _transfer(source, destination, journal, state)


def _claim(base: Path, project: Path) -> None:
    base.mkdir(parents=True, exist_ok=True)
    owner = _checked(base, '.project')
    if not owner.exists():
        with owner.open('x', encoding='utf-8') as stream:
            stream.write(str(project))

    if Path(owner.read_text(encoding='utf-8')) != project:
        raise ValueError(f'Build storage belongs to another project: {base}')


def migrate(project: Path, config: dict) -> None:
    """Move only journaled inactive outputs under the build lock."""
    with locked(project) as journal:
        base, state = _load(project, journal, config, can_migrate=True)
        previous = Path(state['base'])
        pending = state.get('pending')
        if pending and pending.get('migration') != str(base):
            raise ValueError('Finish the previous operation with its original settings first')

        if previous == base:
            print(f'Storage: {base}')
            return

        if previous.is_relative_to(base) or base.is_relative_to(previous) or not previous.is_dir():
            raise ValueError(f'Invalid storage migration: {previous} -> {base}')

        _claim(base, project)
        moves: list[tuple[Path, Path]] = []
        for key, paths in state['slots'].items():
            for name in paths:
                source = _checked(_slot(previous, key), name)
                target = _checked(_slot(base, key), name)
                if not (source.parts[-2:] == ('Intermediate', 'Build') or source.parent.parent.name == 'Binaries'):
                    raise ValueError(f'Unexpected stored output: {source}')

                if not pending and (not source.exists() or target.exists()):
                    raise ValueError(f'Cannot migrate {source} -> {target}')
                moves.append((source, target))

        if not pending:
            state['pending'] = {'migration': str(base)}
            _save(journal, state)

        for source, target in moves:
            print(f'Migrating {source} -> {target}', flush=True)
            _move(source, target, journal, state)
        state.pop('pending')
        state['base'] = str(base)
        _save(journal, state)


def _resume(project: Path, base: Path, journal: Path, state: dict) -> None:
    """Finish parking before restoring. Never overwrite an occupied destination."""
    while state.get('pending'):
        pending = state['pending']
        outgoing = pending['outgoing']
        incoming = pending['incoming']
        key = outgoing or incoming
        slot = _slot(base, key)
        for relative in state['slots'].get(key, []):
            live = _checked(project, relative)
            stored = _checked(slot, relative)
            if not (live.parts[-2:] == ('Intermediate', 'Build') or live.parent.parent.name == 'Binaries'):
                raise ValueError(f'Unexpected build output path: {relative}')

            source, destination = ((live, stored) if outgoing else (stored, live))
            _move(source, destination, journal, state)

        if outgoing:
            pending['outgoing'] = None
        else:
            state['slots'].pop(incoming, None)
            state['active'] = incoming
            state['owned'] = pending['owned']
            state.pop('pending')
        _save(journal, state)


def _rotate(project: Path, base: Path, journal: Path, state: dict, key: str, paths: list[str]) -> None:
    """Keep pre-existing objects separate when no engine identity can be proven."""
    outgoing = state['active'] or 'original-' + uuid.uuid4().hex[:16]
    incoming = state['slots'].get(key, [])
    restored: dict[str, list[int]] = {}
    for name in incoming:
        if name not in paths and _checked(project, name).exists():
            raise ValueError(f'Build storage destination occupied: {name}')
        source = _checked(_slot(base, key), name)
        if source.is_file():
            restored[name] = _signature(source)
        elif not source.is_dir():
            raise ValueError(f'Missing stored output: {source}')

    for name in paths:
        if _checked(_slot(base, outgoing), name).exists():
            raise ValueError(f'Build storage slot occupied: {outgoing}/{name}')

    if paths:
        state['slots'][outgoing] = paths
    state['pending'] = {'outgoing': outgoing, 'incoming': key, 'owned': restored}
    _save(journal, state)
    _resume(project, base, journal, state)
    action = ('restored' if incoming else 'cold')
    print(f'Build storage: {action} {key} in {base}')


def _record(state: dict, binaries: dict[str, list[int]]) -> None:
    """Only claim files created or rewritten during compilation."""
    before = state.pop('before')
    state['owned'] = {
        name: signature for name, signature in binaries.items()
        if before.get(name) != signature or state['owned'].get(name) == signature
    }


@contextmanager
def building(project: Path, roots: list[str], config: dict, key: str | None) -> Iterator[None]:
    """Hold the lock through compilation and output inspection."""
    with locked(project) as journal:
        if key is None:
            if journal.exists():
                state = json.loads(journal.read_text(encoding='utf-8'))
                if state.get('pending'):
                    raise ValueError('Re-enable build storage to finish the interrupted switch')
                state.update(active=None, owned={})
                state.pop('before', None)
                _save(journal, state)
            yield
            return

        base, state = _load(project, journal, config)
        _claim(base, project)

        _resume(project, base, journal, state)
        directories, binaries = _outputs(project, roots)
        if 'before' in state:
            _record(state, binaries)

        for name, signature in state['owned'].items():
            if name in binaries and binaries[name] != signature:
                raise ValueError(f'Build output changed outside unreal-toolbox: {name}')

        if state['active'] != key:
            paths = directories + [name for name in state['owned'] if name in binaries]
            _rotate(project, base, journal, state, key, paths)
            _, binaries = _outputs(project, roots)

        state['before'] = binaries
        _save(journal, state)
        try:
            yield
        finally:
            active_directories, after = _outputs(project, roots)
            state['directories'] = active_directories
            _record(state, after)
            _save(journal, state)


def manage(project: Path, config: dict, delete: str | None) -> None:
    """Only remove inactive slots recorded by this project."""
    with locked(project) as journal:
        base, state = _load(project, journal, config)
        if state.get('pending'):
            raise ValueError('Retry the interrupted build before managing storage')

        slots = state['slots']
        if delete is not None:
            if delete not in slots or delete == state['active']:
                raise ValueError('Expected an inactive storage key')
            slot = _slot(base, delete)
            # Never remove unrelated files someone placed next to a stored output.
            for name in slots[delete]:
                output = _checked(slot, name)
                if output.is_dir() and output.parts[-2:] == ('Intermediate', 'Build'):
                    shutil.rmtree(output)
                elif output.is_file() and output.parent.parent.name == 'Binaries':
                    output.unlink()
                elif output.exists():
                    raise ValueError(f'Unexpected stored output: {output}')
                parent = output.parent
                while parent.is_relative_to(slot) and parent.is_dir() and not any(parent.iterdir()):
                    parent.rmdir()
                    parent = parent.parent
            del slots[delete]
            _save(journal, state)
            return

        print(f"Storage: {base}")
        if state['active']:
            size = 0
            for name in [*state.get('directories', []), *state['owned']]:
                output = _checked(project, name)
                if output.is_dir():
                    size += sum(path.stat().st_size for path in output.rglob('*') if path.is_file())
                elif output.is_file():
                    size += output.stat().st_size
            print(f"{state['active']} {size} bytes (active)")

        for key in slots:
            slot = _slot(base, key)
            size = sum(path.stat().st_size for path in slot.rglob('*') if path.is_file())
            print(f'{key} {size} bytes')
