// The Folders settings shared by the multi-root plugin and Plugin Settings: the Git state mark's
// size and overhang, their checks, and the file in the user data area. Run from the repository
// root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/folders-settings.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import {
  DEFAULT_FOLDERS_SETTINGS,
  MARK_OVERHANG_RANGE,
  MARK_SIZE_RANGE,
  foldersSettingsOf,
  foldersSettingsProblem,
  markOverhangProblem,
  markSizeProblem,
} from '../shared/folders-settings/settings';
import { foldersSettingsPath, readFoldersSettings, writeFoldersSettings } from '../shared/folders-settings/store';

describe('the limits', () => {
  test('each default lies within its limits', () => {
    for (const range of [MARK_SIZE_RANGE, MARK_OVERHANG_RANGE]) {
      assert.ok(range.min <= range.defaultValue && range.defaultValue <= range.max);
    }

    assert.deepEqual(DEFAULT_FOLDERS_SETTINGS, { markSize: 9, markOverhang: 3 });
  });
});

describe('the checks', () => {
  test('every whole pixel within the limits is accepted', () => {
    for (let pixels = MARK_SIZE_RANGE.min; pixels <= MARK_SIZE_RANGE.max; pixels += 1) {
      assert.equal(markSizeProblem(pixels), null);
    }

    for (let pixels = MARK_OVERHANG_RANGE.min; pixels <= MARK_OVERHANG_RANGE.max; pixels += 1) {
      assert.equal(markOverhangProblem(pixels), null);
    }
  });

  test('a value outside the limits is refused', () => {
    assert.match(markSizeProblem(MARK_SIZE_RANGE.min - 1) ?? '', /between/);
    assert.match(markSizeProblem(MARK_SIZE_RANGE.max + 1) ?? '', /between/);
    assert.match(markOverhangProblem(MARK_OVERHANG_RANGE.min - 1) ?? '', /between/);
    assert.match(markOverhangProblem(MARK_OVERHANG_RANGE.max + 1) ?? '', /between/);
  });

  test('a value that is not a whole number is refused', () => {
    for (const value of [2.5, '3', null, undefined, Number.NaN]) {
      assert.match(markSizeProblem(value) ?? '', /whole number/, String(value));
      assert.match(markOverhangProblem(value) ?? '', /whole number/, String(value));
    }
  });

  test('the settings problem is the first problem of either value', () => {
    assert.equal(foldersSettingsProblem({ markSize: 10, markOverhang: 0 }), null);
    assert.match(foldersSettingsProblem({ markSize: 0, markOverhang: 0 }) ?? '', /mark size/);
    assert.match(foldersSettingsProblem({ markSize: 10, markOverhang: 99 }) ?? '', /mark overhang/);
  });
});

describe('foldersSettingsOf', () => {
  test('a document without the values gives the defaults', () => {
    for (const document of [{}, null, [], 'text', 3]) {
      assert.deepEqual(foldersSettingsOf(document), DEFAULT_FOLDERS_SETTINGS, JSON.stringify(document));
    }
  });

  test('an invalid value takes its default and leaves the other value', () => {
    assert.deepEqual(foldersSettingsOf({ markSize: 99, markOverhang: 1 }), { markSize: 9, markOverhang: 1 });
    assert.deepEqual(foldersSettingsOf({ markSize: 12, markOverhang: 'far' }), { markSize: 12, markOverhang: 3 });
  });
});

describe('the settings file', () => {
  // The scratch user data area, set as ADF_HOME for each test.
  let scratchRoot = '';

  // ADF_HOME as it was before the tests, restored after them.
  const originalAdfHome = process.env.ADF_HOME;

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'folders-settings-'));
  });

  afterEach(() => {
    rmSync(path.join(scratchRoot, 'config'), { recursive: true, force: true });
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
    if (originalAdfHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = originalAdfHome;
    }
  });

  test('a missing file reads as the defaults', () => {
    process.env.ADF_HOME = scratchRoot;
    assert.equal(foldersSettingsPath(), path.join(scratchRoot, 'config', 'folders.json'));
    assert.deepEqual(readFoldersSettings(), DEFAULT_FOLDERS_SETTINGS);
  });

  test('a save keeps the file\'s other keys and reads back', () => {
    process.env.ADF_HOME = scratchRoot;
    mkdirSync(path.join(scratchRoot, 'config'), { recursive: true });
    writeFileSync(foldersSettingsPath(), JSON.stringify({ note: 'mine', markSize: 7 }));

    const saved = writeFoldersSettings({ markSize: 12, markOverhang: 0 });

    assert.deepEqual(saved, { markSize: 12, markOverhang: 0 });
    assert.deepEqual(readFoldersSettings(), { markSize: 12, markOverhang: 0 });
    assert.deepEqual(JSON.parse(readFileSync(foldersSettingsPath(), 'utf8')), {
      note: 'mine',
      markSize: 12,
      markOverhang: 0,
    });
  });

  test('an invalid save is refused and leaves the file alone', () => {
    process.env.ADF_HOME = scratchRoot;
    mkdirSync(path.join(scratchRoot, 'config'), { recursive: true });
    writeFileSync(foldersSettingsPath(), JSON.stringify({ markSize: 7 }));

    assert.throws(() => writeFoldersSettings({ markSize: 50, markOverhang: 0 }), /between/);
    assert.deepEqual(JSON.parse(readFileSync(foldersSettingsPath(), 'utf8')), { markSize: 7 });
  });

  test('a file that is not a JSON object fails the read', () => {
    process.env.ADF_HOME = scratchRoot;
    mkdirSync(path.join(scratchRoot, 'config'), { recursive: true });
    writeFileSync(foldersSettingsPath(), '[1, 2]');

    assert.throws(() => readFoldersSettings(), /not a JSON object/);
  });
});
