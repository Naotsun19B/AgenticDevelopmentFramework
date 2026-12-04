// Turns GitHub's answer about a Copilot account into a usage report. The answer
// holds one snapshot per quota: chat (the included credits of a token-billed
// plan), inline suggestions, and premium requests. A plan states every quota,
// even one it does not grant: the Free plan answers premium requests with an
// entitlement of zero and nothing remaining, which reads as fully used when
// only the percentage is looked at. So a quota counts only when the plan grants
// some of it and it is not unlimited.
//
// Nothing here talks to the network or reads a file, so the tests call it directly.

import type { UsageDetail, UsageReport, UsageWindow } from '@getpaseo/plugin/server';

/** One quota's snapshot, as GitHub sends it; every field may be missing. */
export interface QuotaSnapshot {
  /** How much of the quota the plan grants in one period. */
  entitlement?: number | null;

  /** How much of the quota is left in this period. */
  remaining?: number | null;

  /** The part of the quota left, from 0 to 100. */
  percent_remaining?: number | null;

  /** Whether the plan sets no limit on the quota. */
  unlimited?: boolean | null;

  /** Whether the plan grants the quota at all. */
  has_quota?: boolean | null;

  /** Whether the quota is counted in credits rather than in messages. */
  token_based_billing?: boolean | null;
}

/** The part of GitHub's answer about a Copilot account that the report reads. */
export interface CopilotAccountAnswer {
  /** The plan's name, such as `individual`. */
  copilot_plan?: string | null;

  /** The day the quotas start over, such as `2027-01-01`. */
  quota_reset_date?: string | null;

  /** The moment the quotas start over, in UTC. */
  quota_reset_date_utc?: string | null;

  /** The snapshot of each quota, keyed by the quota's ID. */
  quota_snapshots?: Record<string, QuotaSnapshot | null | undefined> | null;
}

/** How a quota is named in the report. */
interface QuotaName {
  /** The quota's ID in GitHub's answer, also the window's ID. */
  id: string;

  /** The window's name. */
  label: string;

  /** The window's name when the quota is counted in credits, as GitHub's settings page names it. */
  creditLabel: string;

  /** A few characters naming the window where space is tight. */
  shortLabel: string;
}

/** The quotas the report shows, in display order. */
const QUOTA_NAMES: readonly QuotaName[] = [
  { id: 'chat', label: 'Chat messages', creditLabel: 'Included credits', shortLabel: 'chat' },
  { id: 'completions', label: 'Inline suggestions', creditLabel: 'Inline suggestions', shortLabel: 'inline' },
  { id: 'premium_interactions', label: 'Premium requests', creditLabel: 'Premium requests', shortLabel: 'premium' },
];

/** A number kept within 0 to 100. */
function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** Whether the plan grants some of the quota and sets a limit on it. */
export function isLimitedQuota(snapshot: QuotaSnapshot | null | undefined): snapshot is QuotaSnapshot {
  return (
    snapshot !== null &&
    snapshot !== undefined &&
    snapshot.unlimited !== true &&
    snapshot.has_quota !== false &&
    typeof snapshot.entitlement === 'number' &&
    snapshot.entitlement > 0 &&
    typeof snapshot.percent_remaining === 'number'
  );
}

/** The report of one account: a window and a remaining count for each limited quota, and the reset day. */
export function reportOf(answer: CopilotAccountAnswer): UsageReport {
  const resetsAt = answer.quota_reset_date_utc || answer.quota_reset_date || null;
  const windows: UsageWindow[] = [];
  const details: UsageDetail[] = [];
  for (const quotaName of QUOTA_NAMES) {
    const snapshot = answer.quota_snapshots?.[quotaName.id];
    if (!isLimitedQuota(snapshot)) {
      continue;
    }

    // A limited quota always carries its percentage; the fallback only satisfies the type.
    const remainingPercent = clampPercent(snapshot.percent_remaining ?? 0);
    const label = (snapshot.token_based_billing === true ? quotaName.creditLabel : quotaName.label);
    windows.push({
      id: quotaName.id,
      label,
      shortLabel: quotaName.shortLabel,
      summary: true,
      usedPct: 100 - remainingPercent,
      remainingPct: remainingPercent,
      resetsAt,
    });
    if (typeof snapshot.remaining === 'number') {
      details.push({
        id: `${quotaName.id}_remaining`,
        label: `${label} remaining`,
        value: `${Math.max(0, snapshot.remaining)} / ${snapshot.entitlement}`,
      });
    }
  }

  if (answer.quota_reset_date) {
    details.push({ id: 'reset', label: 'Quota reset', value: answer.quota_reset_date });
  }

  return {
    status: 'available',
    planLabel: answer.copilot_plan || undefined,
    windows,
    details,
  };
}
