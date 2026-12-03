// Tests of reading a provider's usage for a used-up quota: which window counts
// as used up, and when the work can go on.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/usage-limit.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { isWindowExhausted, usageLimitStateOf, type UsageWindowReading } from '../core/usage-limit.ts';

/** The time every test reads the usage at. */
const NOW_MS = Date.parse('2026-12-03T05:00:00.000Z');

/** The margin after a reset. */
const MARGIN_MS = 60_000;

/** Returns a window with some fields given. */
function windowOf(fields: Partial<UsageWindowReading>): UsageWindowReading {
  return { id: 'five_hour', label: 'Session', ...fields };
}

describe('a used-up window', () => {
  test('is one with all of it used or none of it left', () => {
    assert.equal(isWindowExhausted(windowOf({ usedPct: 100 })), true);
    assert.equal(isWindowExhausted(windowOf({ usedPct: 104.5 })), true);
    assert.equal(isWindowExhausted(windowOf({ remainingPct: 0 })), true);
    assert.equal(isWindowExhausted(windowOf({ remainingPct: -1 })), true);
  });

  test('is not one with some of it left, or with nothing known', () => {
    assert.equal(isWindowExhausted(windowOf({ usedPct: 99.9 })), false);
    assert.equal(isWindowExhausted(windowOf({ remainingPct: 0.1 })), false);
    assert.equal(isWindowExhausted(windowOf({ usedPct: null, remainingPct: null })), false);
    assert.equal(isWindowExhausted(windowOf({})), false);
    assert.equal(isWindowExhausted(windowOf({ usedPct: Number.NaN })), false);
  });
});

describe('the state of the usage', () => {
  test('is clear without a used-up window', () => {
    const windows = [windowOf({ usedPct: 80, resetsAt: '2026-12-03T06:00:00.000Z' })];
    assert.deepEqual(usageLimitStateOf(windows, NOW_MS, MARGIN_MS), { kind: 'clear' });
    assert.deepEqual(usageLimitStateOf([], NOW_MS, MARGIN_MS), { kind: 'clear' });
  });

  test('waits for the latest reset of the used-up windows, plus the margin', () => {
    const windows = [
      windowOf({ id: 'five_hour', usedPct: 100, resetsAt: '2026-12-03T07:00:00.000Z' }),
      windowOf({ id: 'weekly', remainingPct: 0, resetsAt: '2026-12-08T00:00:00.000Z' }),
      windowOf({ id: 'other', usedPct: 50, resetsAt: '2026-12-20T00:00:00.000Z' }),
    ];
    assert.deepEqual(usageLimitStateOf(windows, NOW_MS, MARGIN_MS), {
      kind: 'exhausted',
      resumeAtMs: Date.parse('2026-12-08T00:00:00.000Z') + MARGIN_MS,
    });
  });

  test('leaves out a used-up window whose reset is missing or past when another has one to come', () => {
    const windows = [
      windowOf({ id: 'stale', usedPct: 100, resetsAt: '2026-12-03T04:00:00.000Z' }),
      windowOf({ id: 'unknown', usedPct: 100 }),
      windowOf({ id: 'five_hour', usedPct: 100, resetsAt: '2026-12-03T07:00:00.000Z' }),
    ];
    assert.deepEqual(usageLimitStateOf(windows, NOW_MS, 0), {
      kind: 'exhausted',
      resumeAtMs: Date.parse('2026-12-03T07:00:00.000Z'),
    });
  });

  test('is used up without a reset when no used-up window names one still to come', () => {
    const windows = [
      windowOf({ id: 'stale', usedPct: 100, resetsAt: '2026-12-03T04:59:59.000Z' }),
      windowOf({ id: 'now', usedPct: 100, resetsAt: '2026-12-03T05:00:00.000Z' }),
      windowOf({ id: 'broken', remainingPct: 0, resetsAt: 'soon' }),
      windowOf({ id: 'unknown', usedPct: 100, resetsAt: null }),
    ];
    assert.deepEqual(usageLimitStateOf(windows, NOW_MS, MARGIN_MS), { kind: 'exhausted-without-reset' });
  });
});
