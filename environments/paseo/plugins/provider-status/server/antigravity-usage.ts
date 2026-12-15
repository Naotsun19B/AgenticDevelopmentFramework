import type { UsageReportView } from '../shared/contracts';

/** Keep the existing sidebar ID and Gemini monitor for both agy launches. */
export function mergeAntigravityUsage(reports: readonly UsageReportView[]): UsageReportView[] {
  const merged: UsageReportView[] = [];
  const positions = new Map<string, number>();
  for (const report of reports) {
    if (report.sourceId !== 'antigravity' && report.sourceId !== 'antigravity-custom') {
      merged.push(report);
      continue;
    }

    // Paseo keys each report as source:account. Only combine identical agy account keys.
    const key = report.id.replace(/^antigravity-custom:/u, 'antigravity:');
    const entry = { ...report, sourceId: 'antigravity' };
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, merged.length);
      merged.push(entry);
      continue;
    }

    const previous = merged[position];
    const hasNewerReading = (entry.successfulAt ?? '') > (previous.successfulAt ?? '');
    if (entry.isDefaultEnabled !== previous.isDefaultEnabled ? entry.isDefaultEnabled : hasNewerReading) {
      merged[position] = entry;
    }
  }

  return merged;
}
