import assert from 'node:assert/strict';
import { test } from 'node:test';

import { elapsedPercentOf, mobileRowsOf, resolvePinnedUsage } from '../plugins/provider-status/client/pinned';
import { mergeAntigravityUsage } from '../plugins/provider-status/server/antigravity-usage';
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

test('custom-only usage keeps the existing Antigravity row and shared accounts appear once', () => {
  const custom = { ...ANTIGRAVITY_REPORT, id: 'antigravity-custom:account', sourceId: 'antigravity-custom' };
  const reports = mergeAntigravityUsage([custom]);
  assert.equal(reports[0].sourceId, 'antigravity');
  const [source] = resolvePinnedUsage(reports, [], { showClaudeFableWeekly: false }, () => '', 'en');
  assert.deepEqual(source.windows.map((window) => window.percent), [37, 28]);
  const disabled = { ...ANTIGRAVITY_REPORT, isDefaultEnabled: false };
  assert.deepEqual(mergeAntigravityUsage([disabled, custom]), reports);
  assert.deepEqual(mergeAntigravityUsage([custom, disabled]), reports);
  const fresh = { ...custom, successfulAt: '2026-12-15T00:00:00Z' };
  assert.deepEqual(mergeAntigravityUsage([ANTIGRAVITY_REPORT, fresh]), mergeAntigravityUsage([fresh]));
  assert.equal(mergeAntigravityUsage([custom, { ...ANTIGRAVITY_REPORT, id: 'antigravity:other' }]).length, 2);
});

test('the Antigravity row shows Gemini 5h and Weekly in period order', () => {
  const [source] = resolvePinnedUsage([ANTIGRAVITY_REPORT], [], { showClaudeFableWeekly: false }, () => '', 'en');
  assert.deepEqual(source.windows.map(({ rowLabel, percent }) => [rowLabel, percent]), [
    ['5h', 37],
    ['7d', 28],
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

test('Claude and Codex order the short window first and localize reset dates', () => {
  const reset = new Date(2026, 11, 10, 13, 5);
  const resetsAt = reset.toISOString();
  const windows = [
    { id: 'weekly', label: 'Weekly', usedPct: 71, resetsAt, summary: true },
    { id: 'five_hour', label: 'Session', usedPct: 30, resetsAt },
  ];
  for (const sourceId of ['claude', 'codex']) {
    const report = { ...ANTIGRAVITY_REPORT, sourceId, windows };
    const settings = { showClaudeFableWeekly: false };
    const [japanese] = resolvePinnedUsage([report], [], settings, () => '', 'ja');
    const [english] = resolvePinnedUsage([report], [], settings, () => '', 'en-US');
    assert.deepEqual(japanese.windows.map((item) => item.rowLabel), ['5h', '7d']);
    assert.deepEqual(japanese.windows.map((item) => item.resetText), ['13:05', '木曜 13:05']);
    assert.deepEqual(english.windows.map((item) => item.resetText), ['1:05 PM', 'Thu 1:05 PM']);
    assert.equal(mobileRowsOf([english])[0].label, '30% 5h 1:05 PM  71% 7d Thu 1:05 PM');
  }

  const fable = { id: 'weekly_model_fable', label: 'Weekly · Fable', usedPct: 0, resetsAt };
  const report = { ...ANTIGRAVITY_REPORT, sourceId: 'claude', windows: [fable, ...windows] };
  const [source] = resolvePinnedUsage([report], [], { showClaudeFableWeekly: true }, () => '', 'ja');
  assert.deepEqual(source.windows.map((item) => item.rowLabel), ['5h', '7d', 'Fable 7d']);
  assert.equal(source.windows[2].resetText, '');

  const rows = mobileRowsOf([source]);
  assert.deepEqual(rows.map((row) => row.label), ['30% 5h 13:05  71% 7d 木曜 13:05', '0% Fable 7d']);
  assert.deepEqual(rows.map((row) => row.source.windows.length), [2, 1]);
  assert.notEqual(rows[0].source.key, rows[1].source.key);
});

test('Copilot pins Credits first and only shows Inline on request, without repeating the reset', () => {
  const resetsAt = new Date(2027, 0, 1, 9).toISOString();
  const report = {
    ...ANTIGRAVITY_REPORT,
    sourceId: 'copilot-quotas',
    windows: [
      { id: 'completions', label: 'Inline', usedPct: 20, resetsAt, summary: true },
      { id: 'chat', label: 'Credits', usedPct: 65, resetsAt, summary: true },
    ],
  };
  const settings = { showClaudeFableWeekly: false };
  const [defaultRow] = resolvePinnedUsage([report], [], settings, () => '', 'ja');
  assert.deepEqual(defaultRow.windows.map((item) => item.rowLabel), ['1m']);
  assert.equal(defaultRow.windows[0].resetText, '1/1 9:00');

  const withInline = { ...settings, showCopilotInline: true };
  const [expanded] = resolvePinnedUsage([report], [], withInline, () => '', 'ja');
  assert.deepEqual(expanded.windows.map((item) => item.rowLabel), ['1m', 'Inline 1m']);
  assert.equal(expanded.windows[1].resetText, '');
  assert.equal(mobileRowsOf([expanded])[0].label, '65% 1m 1/1 9:00  20% Inline 1m');
});

test('monthly markers follow the UTC billing month, including leap years', () => {
  for (const days of [28, 29, 30, 31]) {
    const start = Date.UTC((days === 29 ? 2028 : 2027), (days === 31 ? 0 : (days === 30 ? 3 : 1)), 1);
    const length = days * 86400000;
    const resetsAt = new Date(start + length).toISOString();
    for (const label of ['Credits', 'Inline']) {
      const reading = { id: label.toLowerCase(), label, resetsAt };
      assert.equal(elapsedPercentOf(reading, start), 0);
      assert.equal(elapsedPercentOf(reading, start + length / 2), 50);
      assert.equal(elapsedPercentOf(reading, start + length), 100);
    }
  }
});
