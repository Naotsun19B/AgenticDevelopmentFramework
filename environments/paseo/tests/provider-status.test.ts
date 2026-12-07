import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolvePinnedUsage } from '../plugins/provider-status/client/pinned';
import type { UsageReportView } from '../plugins/provider-status/shared/contracts';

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
