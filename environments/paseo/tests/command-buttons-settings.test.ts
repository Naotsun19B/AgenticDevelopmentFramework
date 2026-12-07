// The command-buttons settings shared by the plugin and Plugin Settings: the clear
// pill's wait, its checks, and the file in the user data area. Run from the
// repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/command-buttons-settings.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import {
  DEFAULT_CLEAR_CONFIRM_SECONDS,
  DEFAULT_COMMAND_BUTTONS_SETTINGS,
  MAX_CLEAR_CONFIRM_SECONDS,
  MIN_CLEAR_CONFIRM_SECONDS,
  commandButtonsSettingsOf,
  commandButtonsSettingsProblem,
  confirmSecondsProblem,
} from '../shared/command-buttons-settings/settings';
import {
  commandButtonsSettingsPath,
  hasCommandButtonsSettingsFile,
  readCommandButtonsSettings,
  writeCommandButtonsSettings,
} from '../shared/command-buttons-settings/store';

describe('the limits', () => {
  test('the default lies within the limits', () => {
    assert.ok(MIN_CLEAR_CONFIRM_SECONDS <= DEFAULT_CLEAR_CONFIRM_SECONDS);
    assert.ok(DEFAULT_CLEAR_CONFIRM_SECONDS <= MAX_CLEAR_CONFIRM_SECONDS);
    assert.deepEqual(DEFAULT_COMMAND_BUTTONS_SETTINGS, { confirmSeconds: DEFAULT_CLEAR_CONFIRM_SECONDS });
  });
});

describe('confirmSecondsProblem', () => {
  test('every whole second within the limits is accepted', () => {
    for (let seconds = MIN_CLEAR_CONFIRM_SECONDS; seconds <= MAX_CLEAR_CONFIRM_SECONDS; seconds += 1) {
      assert.equal(confirmSecondsProblem(seconds), null);
    }
  });

  test('a value outside the limits is refused', () => {
    assert.match(confirmSecondsProblem(MIN_CLEAR_CONFIRM_SECONDS - 1) ?? '', /between/);
    assert.match(confirmSecondsProblem(MAX_CLEAR_CONFIRM_SECONDS + 1) ?? '', /between/);
  });

  test('a value that is not a whole number is refused', () => {
    for (const value of [2.5, '3', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.match(confirmSecondsProblem(value) ?? '', /whole number/, String(value));
    }
  });

  test('the settings problem is the wait problem', () => {
    assert.equal(commandButtonsSettingsProblem({ confirmSeconds: 5 }), null);
    assert.notEqual(commandButtonsSettingsProblem({ confirmSeconds: 0 }), null);
  });
});

describe('commandButtonsSettingsOf', () => {
  test('reads a valid wait', () => {
    assert.deepEqual(commandButtonsSettingsOf({ confirmSeconds: 7, other: true }), { confirmSeconds: 7 });
  });

  test('a missing or invalid wait takes the default', () => {
    for (const document of [null, [], 'text', {}, { confirmSeconds: 0 }, { confirmSeconds: '5' }, { confirmSeconds: 2.5 }]) {
      assert.deepEqual(commandButtonsSettingsOf(document), DEFAULT_COMMAND_BUTTONS_SETTINGS, JSON.stringify(document));
    }
  });
});

describe('the settings file', () => {
  // The scratch user data area, and ADF_HOME as it was before the tests.
  let scratchRoot = '';
  const originalAdfHome = process.env.ADF_HOME;

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-command-buttons-settings-'));
  });

  afterEach(() => {
    if (originalAdfHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = originalAdfHome;
    }
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  test('the file lies in config/command-buttons.json of the user data area', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'path');
    assert.equal(commandButtonsSettingsPath(), path.join(scratchRoot, 'path', 'config', 'command-buttons.json'));
  });

  test('a missing file gives the defaults', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'missing');
    assert.equal(hasCommandButtonsSettingsFile(), false);
    assert.deepEqual(readCommandButtonsSettings(), DEFAULT_COMMAND_BUTTONS_SETTINGS);
  });

  test('a write creates the file, keeps the keys it does not know and reads back', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'kept-keys');
    assert.deepEqual(writeCommandButtonsSettings({ confirmSeconds: 4 }), { confirmSeconds: 4 });
    assert.equal(hasCommandButtonsSettingsFile(), true);

    writeFileSync(commandButtonsSettingsPath(), JSON.stringify({ confirmSeconds: 4, note: 'mine' }), 'utf8');
    writeCommandButtonsSettings({ confirmSeconds: 8 });
    assert.deepEqual(readCommandButtonsSettings(), { confirmSeconds: 8 });
    assert.equal(JSON.parse(readFileSync(commandButtonsSettingsPath(), 'utf8')).note, 'mine');
  });

  test('an invalid wait is refused', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'invalid');
    assert.throws(() => writeCommandButtonsSettings({ confirmSeconds: 11 }), /between/);
    assert.equal(hasCommandButtonsSettingsFile(), false);
  });

  test('a file that is not JSON is not overwritten', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'not-json');
    mkdirSync(path.dirname(commandButtonsSettingsPath()), { recursive: true });
    writeFileSync(commandButtonsSettingsPath(), '{ broken', 'utf8');

    assert.throws(() => readCommandButtonsSettings());
    assert.throws(() => writeCommandButtonsSettings({ confirmSeconds: 3 }));
    assert.equal(readFileSync(commandButtonsSettingsPath(), 'utf8'), '{ broken');
  });
});
