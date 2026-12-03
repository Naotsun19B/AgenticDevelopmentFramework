// Tests of the guard's tunable values: how they are read from the settings file
// and what is written back.
//
// Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/guard-settings.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  customizedGuardSettings,
  DEFAULT_GUARD_SETTINGS,
  type GuardSettings,
  parseGuardSettings,
} from '../core/guard-settings.ts';

describe('reading', () => {
  test('nothing stored gives the defaults', () => {
    for (const stored of [undefined, null, 'text', 3, []]) {
      assert.deepEqual(parseGuardSettings(stored), DEFAULT_GUARD_SETTINGS);
    }
  });

  test('the defaults are the values the guard always ran with', () => {
    assert.deepEqual(DEFAULT_GUARD_SETTINGS, {
      timeoutMs: 4000,
      confidenceMin: 0.6,
      local: {
        url: 'http://127.0.0.1:11434/api/chat',
        model: 'qwen3.5:2b',
        keepAlive: '30m',
        labelProbabilityMin: 0.8,
      },
      nextCommands: 'block',
    });
  });

  test('each stored value replaces its default', () => {
    const stored = {
      timeoutMs: 2500,
      confidenceMin: 0.7,
      local: { url: 'http://127.0.0.1:9000/api/chat', model: 'another-model', keepAlive: '5m', labelProbabilityMin: 0.65 },
      nextCommands: 'record',
    };
    assert.deepEqual(parseGuardSettings(stored), stored);
  });

  test('the next-command check takes one of its three values, or the default', () => {
    assert.equal(parseGuardSettings({ nextCommands: 'off' }).nextCommands, 'off');
    assert.equal(parseGuardSettings({ nextCommands: 'warn' }).nextCommands, 'block');
    assert.equal(parseGuardSettings({ nextCommands: false }).nextCommands, 'block');
  });

  test('one stored value leaves the others on their defaults', () => {
    const settings = parseGuardSettings({ local: { labelProbabilityMin: 0.7 } });
    assert.equal(settings.local.labelProbabilityMin, 0.7);
    assert.equal(settings.local.model, DEFAULT_GUARD_SETTINGS.local.model);
    assert.equal(settings.timeoutMs, DEFAULT_GUARD_SETTINGS.timeoutMs);
  });

  test('an invalid value takes its default without undoing the valid ones', () => {
    const settings = parseGuardSettings({
      timeoutMs: 10,
      confidenceMin: 1.5,
      local: { url: 'not an address', model: '  ', keepAlive: 30, labelProbabilityMin: 0.7 },
    });
    assert.deepEqual(settings, {
      ...DEFAULT_GUARD_SETTINGS,
      local: { ...DEFAULT_GUARD_SETTINGS.local, labelProbabilityMin: 0.7 },
    });
  });

  test('the time limit is kept within its range', () => {
    assert.equal(parseGuardSettings({ timeoutMs: 500 }).timeoutMs, 500);
    assert.equal(parseGuardSettings({ timeoutMs: 30_000 }).timeoutMs, 30_000);
    assert.equal(parseGuardSettings({ timeoutMs: 30_001 }).timeoutMs, DEFAULT_GUARD_SETTINGS.timeoutMs);
    assert.equal(parseGuardSettings({ timeoutMs: '4000' }).timeoutMs, DEFAULT_GUARD_SETTINGS.timeoutMs);
  });
});

describe('writing back', () => {
  test('the defaults write nothing', () => {
    assert.equal(customizedGuardSettings(DEFAULT_GUARD_SETTINGS), undefined);
    assert.equal(customizedGuardSettings(parseGuardSettings({})), undefined);
  });

  test('only what differs from the defaults is written', () => {
    const settings: GuardSettings = {
      ...DEFAULT_GUARD_SETTINGS,
      timeoutMs: 2500,
      local: { ...DEFAULT_GUARD_SETTINGS.local, model: 'another-model' },
    };
    assert.deepEqual(customizedGuardSettings(settings), { timeoutMs: 2500, local: { model: 'another-model' } });
    const checkOff: GuardSettings = { ...DEFAULT_GUARD_SETTINGS, nextCommands: 'off' };
    assert.deepEqual(customizedGuardSettings(checkOff), { nextCommands: 'off' });
  });

  test('what is written reads back as the same settings', () => {
    const settings = parseGuardSettings({ confidenceMin: 0.7, local: { labelProbabilityMin: 0.65 } });
    assert.deepEqual(parseGuardSettings(customizedGuardSettings(settings)), settings);
  });
});
