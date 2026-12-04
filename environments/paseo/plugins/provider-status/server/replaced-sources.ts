// The usage sources the framework replaces with one of its own. A replaced
// source's reports are left out while its replacement reports, so each
// provider keeps one row; without the replacement, the replaced source shows.

import type { UsageReportView } from '../shared/contracts';

/**
 * The replacement of each replaced source, keyed by the replaced source's ID.
 * Paseo's built-in Copilot source reads only the premium request quota, which
 * the Free plan does not grant, so it shows that plan as used up; the
 * copilot-quotas plugin reports every quota the plan limits.
 */
const REPLACED_SOURCES: Readonly<Record<string, string>> = {
  copilot: 'copilot-quotas',
};

/** The reports without those of a replaced source whose replacement reports too. */
export function withoutReplacedSources(reports: readonly UsageReportView[]): UsageReportView[] {
  const reportingSourceIds = new Set(reports.map((report) => report.sourceId));
  return reports.filter((report) => {
    const replacementId = REPLACED_SOURCES[report.sourceId];
    return (replacementId === undefined || !reportingSourceIds.has(replacementId));
  });
}
