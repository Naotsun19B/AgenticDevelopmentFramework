// The copilot-quotas plugin turning GitHub's answer about a Copilot account into
// a usage report, and provider-status showing that report in place of Paseo's
// built-in Copilot source. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/copilot-quotas.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { type CopilotAccountAnswer, reportOf } from '../plugins/copilot-quotas/server/quota-report';
import { withoutReplacedSources } from '../plugins/provider-status/server/replaced-sources';
import type { UsageReportView } from '../plugins/provider-status/shared/contracts';

/** The answer for a Free plan, shaped as GitHub sends it: no premium requests are granted. */
const FREE_PLAN_ANSWER: CopilotAccountAnswer = {
  copilot_plan: 'individual',
  quota_reset_date: '2027-01-01',
  quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
  quota_snapshots: {
    chat: {
      entitlement: 200, remaining: 150, percent_remaining: 75, unlimited: false, has_quota: true, token_based_billing: true,
    },
    completions: {
      entitlement: 2000, remaining: 2000, percent_remaining: 100, unlimited: false, has_quota: true, token_based_billing: true,
    },
    premium_interactions: {
      entitlement: 0, remaining: 0, percent_remaining: 0, unlimited: false, has_quota: false, token_based_billing: true,
    },
  },
};

/** The answer for a paid plan: chat and inline suggestions are unlimited, premium requests are not. */
const PAID_PLAN_ANSWER: CopilotAccountAnswer = {
  copilot_plan: 'individual_pro',
  quota_reset_date: '2027-01-01',
  quota_snapshots: {
    chat: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true },
    completions: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true },
    premium_interactions: { entitlement: 300, remaining: 30, percent_remaining: 10, unlimited: false, has_quota: true },
  },
};

/** The windows of a report, or none when it is not available. */
function windowsOf(answer: CopilotAccountAnswer): Array<{ id: string; label: string; usedPct?: number | null }> {
  const report = reportOf(answer);
  return (report.status === 'available' ? report.windows : []);
}

/** A usage report as provider-status holds it, with only the source set. */
function reportFrom(sourceId: string): UsageReportView {
  return {
    id: `${sourceId}:default`,
    sourceId,
    sourceLabel: 'GitHub Copilot',
    accountLabel: null,
    icon: null,
    isDefaultEnabled: true,
    status: 'available',
    problem: null,
    planLabel: null,
    windows: [],
    balances: [],
    details: [],
    successfulAt: null,
    isRetained: false,
  };
}

describe('copilot-quotas report', () => {
  test('a quota the plan does not grant is left out instead of showing as used up', () => {
    const windows = windowsOf(FREE_PLAN_ANSWER);
    assert.deepEqual(windows.map((usageWindow) => usageWindow.id), ['chat', 'completions']);
    assert.deepEqual(windows.map((usageWindow) => usageWindow.usedPct), [25, 0]);
  });

  test('token-billed chat is named as GitHub names it', () => {
    assert.equal(windowsOf(FREE_PLAN_ANSWER)[0]?.label, 'Included credits');
    const messageBilled = structuredClone(FREE_PLAN_ANSWER);
    messageBilled.quota_snapshots!.chat!.token_based_billing = false;
    assert.equal(windowsOf(messageBilled)[0]?.label, 'Chat messages');
  });

  test('unlimited quotas are left out and a limited premium quota shows', () => {
    const windows = windowsOf(PAID_PLAN_ANSWER);
    assert.deepEqual(windows.map((usageWindow) => [usageWindow.id, usageWindow.usedPct]), [['premium_interactions', 90]]);
  });

  test('every window resets when the quotas start over, and the counts are details', () => {
    const report = reportOf(FREE_PLAN_ANSWER);
    assert.equal(report.status, 'available');
    if (report.status !== 'available') {
      return;
    }

    assert.ok(report.windows.every((usageWindow) => usageWindow.resetsAt === '2027-01-01T00:00:00.000Z'));
    assert.deepEqual(
      report.details?.map((detail) => detail.value),
      ['150 / 200', '2000 / 2000', '2027-01-01'],
    );
    assert.equal(report.planLabel, 'individual');
  });

  test('an answer without snapshots gives an available report without windows', () => {
    assert.deepEqual(windowsOf({ copilot_plan: 'individual' }), []);
  });
});

describe('provider-status replaced sources', () => {
  test('the built-in Copilot source is left out while copilot-quotas reports', () => {
    const reports = [reportFrom('claude'), reportFrom('copilot'), reportFrom('copilot-quotas')];
    assert.deepEqual(withoutReplacedSources(reports).map((report) => report.sourceId), ['claude', 'copilot-quotas']);
  });

  test('the built-in Copilot source stays when copilot-quotas does not report', () => {
    const reports = [reportFrom('claude'), reportFrom('copilot')];
    assert.deepEqual(withoutReplacedSources(reports).map((report) => report.sourceId), ['claude', 'copilot']);
  });
});
