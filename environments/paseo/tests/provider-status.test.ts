import assert from 'node:assert/strict';
import { test } from 'node:test';

import { elapsedPercentOf, resolvePinnedUsage } from '../plugins/provider-status/client/pinned';
import type { UsageReportView } from '../plugins/provider-status/shared/contracts';

test('the weekly marker includes hours and minutes across time zones', () => {
  const weekly = { id: 'weekly', label: 'Weekly', resetsAt: '2026-12-10T01:00:00+09:00', usedPct: 71 };
  const nowMs = Date.parse('2026-12-06T04:17:00Z');
  const expected = (3 * 1440 + 12 * 60 + 17) / (7 * 1440) * 100;
  const position = elapsedPercentOf(weekly, nowMs);
  assert.ok(position !== null && Math.abs(position - expected) < 1e-10);
});

test('the reported duration takes precedence and the marker expires with the reading', () => {
  const reading = { id: 'five_hour', label: 'Session', resetsAt: '2026-12-10T05:00:00Z' };
  const resetMs = Date.parse(reading.resetsAt);
  const hourMs = 3600000;
  assert.equal(elapsedPercentOf(reading, resetMs - 5 * hourMs), 0);
  assert.equal(elapsedPercentOf(reading, resetMs - 2.5 * hourMs), 50);
  assert.equal(elapsedPercentOf({ ...reading, durationSeconds: 7200 }, resetMs - hourMs), 50);
  assert.equal(elapsedPercentOf(reading, resetMs), 100);
  assert.equal(elapsedPercentOf(reading, resetMs + 1), null);
  assert.equal(elapsedPercentOf({ ...reading, durationSeconds: 0 }, resetMs), null);
  assert.equal(elapsedPercentOf({ ...reading, resetsAt: 'invalid' }, resetMs), null);
  assert.equal(elapsedPercentOf({ ...reading, id: 'unknown' }, resetMs), null);
});

/** The Antigravity report shape measured on Paseo, with sample percentages. */
const ANTIGRAVITY_REPORT: UsageReportView = {
  id: 'antigravity:account',
  sourceId: 'antigravity',
  sourceLabel: 'Antigravity',
  accountLabel: null,
  icon: null,
  isDefaultEnabled: true,
  status: 'available',
  problem: null,
  planLabel: null,
  windows: [
    { id: 'gemini-weekly', label: 'Gemini · Weekly', shortLabel: 'Gemini wk', usedPct: 28, summary: true },
    { id: 'gemini-5h', label: 'Gemini · 5h', shortLabel: 'Gemini 5h', remainingPct: 63 },
    { id: '3p-weekly', label: 'Claude and GPT · Weekly', usedPct: 11, summary: true },
    { id: '3p-5h', label: 'Claude and GPT · 5h', usedPct: 16 },
  ],
  balances: [],
  details: [],
  successfulAt: null,
  isRetained: false,
};

test('the Antigravity row shows Gemini 5h and Weekly in period order', () => {
  const [source] = resolvePinnedUsage([ANTIGRAVITY_REPORT], [], { showClaudeFableWeekly: false }, () => '', 'en');
  assert.deepEqual(source.windows.map(({ rowLabel, percent }) => [rowLabel, percent]), [
    ['5h', 37],
    ['Weekly', 28],
  ]);
});

test('missing Gemini percentages do not fall back to the third-party pool', () => {
  const report: UsageReportView = {
    ...ANTIGRAVITY_REPORT,
    windows: [
      { id: 'gemini-5h', label: 'Gemini · 5h' },
      { id: '3p-weekly', label: 'Claude and GPT · Weekly', usedPct: 11, summary: true },
    ],
  };
  assert.deepEqual(resolvePinnedUsage([report], [], { showClaudeFableWeekly: false }, () => '', 'en'), []);
});
