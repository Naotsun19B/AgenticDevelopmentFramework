// The usage sources the framework replaces with one of its own. A replaced
// source's reports are left out while its replacement reports, so every reader
// of the daemon's usage reports sees one reading per provider; without the
// replacement, the replaced source counts as before. Each plugin that reads
// the reports takes this file in, so they all leave out the same sources.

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
export function withoutReplacedSources<TReport extends { sourceId: string }>(reports: readonly TReport[]): TReport[] {
  const reportingSourceIds = new Set(reports.map((report) => report.sourceId));
  return reports.filter((report) => {
    const replacementId = REPLACED_SOURCES[report.sourceId];
    return (replacementId === undefined || !reportingSourceIds.has(replacementId));
  });
}
