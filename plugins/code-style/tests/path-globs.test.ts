// Path and glob handling of the write check: which directories hold a project's
// code-style cache, how a written file is named relative to its project, and which
// profile paths lists match it.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/code-style/tests/path-globs.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ancestorDirectories,
  globToRegExp,
  isCheckable,
  matchesAnyGlob,
  relativePath,
} from '../core/path-globs.ts';

describe('paths', () => {
  test('walks up to the drive root', () => {
    assert.deepEqual(ancestorDirectories('C:\\Projects\\Game\\Source\\A.cpp'), [
      'C:/Projects/Game/Source',
      'C:/Projects/Game',
      'C:/Projects',
      'C:/',
    ]);
    assert.deepEqual(ancestorDirectories('/srv/project/a.py'), ['/srv/project', '/srv', '/']);
  });

  test('relative paths ignore case and separators', () => {
    assert.equal(relativePath('f:/Epic Games/Game', 'F:\\Epic Games\\Game\\Source\\A.cpp'), 'Source/A.cpp');
    assert.equal(relativePath('F:/Epic Games/Game', 'F:/Epic Games/GameTwo/A.cpp'), undefined);
  });

  test('globs match the profiles\' paths lists', () => {
    assert.equal(matchesAnyGlob('A.cpp', ['**/*.{h,hpp,cpp}']), true);
    assert.equal(matchesAnyGlob('Source/Game/A.hpp', ['**/*.{h,hpp,cpp}']), true);
    assert.equal(matchesAnyGlob('Source/Game/A.ixx', ['**/*.{h,hpp,cpp}']), false);
    assert.equal(matchesAnyGlob('scripts/run.py', ['**/*.{py,pyi}']), true);
    assert.equal(globToRegExp('src/*.ts').test('src/deep/a.ts'), false);
  });

  test('globs match the asset profiles\' paths lists', () => {
    const assetGlobs = ['Content/**', 'Plugins/**/Content/**', '**/*.verse'] as const;

    assert.equal(matchesAnyGlob('Content/Gameplay/Puzzles/puzzle_device.verse', assetGlobs), true);
    assert.equal(matchesAnyGlob('Plugins/GameFeatures/Arena/Content/Art/Notes.txt', assetGlobs), true);
    assert.equal(matchesAnyGlob('Verse/standalone.verse', assetGlobs), true);
    assert.equal(matchesAnyGlob('Source/Game/A.cpp', assetGlobs), false);
  });

  test('only C++, build scripts, Python and Verse are checkable', () => {
    assert.equal(isCheckable('Source/A.cpp'), true);
    assert.equal(isCheckable('Source/Game.Build.cs'), true);
    assert.equal(isCheckable('Source/Game.cs'), false);
    assert.equal(isCheckable('scripts/run.py'), true);
    assert.equal(isCheckable('scripts/run.pyi'), true);
    assert.equal(isCheckable('scripts/run.pyc'), false);
    assert.equal(isCheckable('Content/Gameplay/puzzle_device.verse'), true);
    assert.equal(isCheckable('src/index.ts'), false);
  });
});
