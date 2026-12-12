"""Protect incremental builds while the caller owns the project lease."""

import json
import os
from pathlib import Path


def _key(source: str) -> str:
    return os.path.normcase(os.path.abspath(source))


def inspect_outputs(roots: list[str], started_ns: int) -> dict[str, int]:
    """Inspect fresh objects only if a source changed during compilation."""
    changed: dict[str, int] = {}
    removed = 0
    unreadable = 0
    failed = 0
    for root in roots:
        for directory, children, files in os.walk(Path(root) / 'Source'):
            children[:] = [child for child in children if child.lower() != 'intermediate']
            for filename in files:
                if not filename.lower().endswith(('.h', '.hpp', '.inl', '.cpp', '.c', '.cc', '.cxx', '.hh', '.inc')):
                    continue
                source = os.path.join(directory, filename)
                try:
                    modified = os.stat(source).st_mtime_ns
                except OSError:
                    continue
                if modified >= started_ns:
                    changed[_key(source)] = modified

    for root in (roots if changed else ()):
        for directory, _, files in os.walk(Path(root) / 'Intermediate' / 'Build'):
            for filename in files:
                if not filename.lower().endswith('.obj'):
                    continue
                output = Path(directory) / filename
                try:
                    modified = output.stat().st_mtime_ns
                    if modified < started_ns or output.is_symlink():
                        continue
                    dependency = output.with_suffix('.dep.json')
                    data = json.loads(dependency.read_text(encoding='utf-8-sig'))['Data']
                    inputs = [data['Source'], *data.get('Includes', [])]
                    if not any(changed.get(_key(source), modified + 1) <= modified for source in inputs):
                        continue
                except (OSError, ValueError, TypeError, KeyError, AttributeError):
                    unreadable += 1
                    continue
                try:
                    output.unlink()
                    removed += 1
                except OSError as error:
                    print(f'WARNING: Could not invalidate {output}: {error}')
                    failed += 1

    if changed:
        print(f'WARNING: {len(changed)} sources changed during build. Removed {removed} objects. '
              f'Unreadable dependencies: {unreadable}. Removal failures: {failed}. Rebuild before testing.')
    return {
        'sources_changed_during_build': len(changed),
        'objects_invalidated': removed,
        'dependencies_unreadable': unreadable,
        'object_removal_failures': failed,
    }
