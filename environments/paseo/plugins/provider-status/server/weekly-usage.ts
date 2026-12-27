import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { UsageReportView } from '../shared/contracts';
import { weeklySeries, type WeeklyEstimate } from '../shared/vendored-modules/weekly-usage/weekly';
import { pythonCommand, userDataDirectory } from './vendored-modules/python-command/python-command';

/** Match the quota to the counters the local adapter can actually attribute. */
function readingOf(report: UsageReportView) {
  if (report.status !== 'available' || report.isRetained || !report.successfulAt) {
    return null;
  }

  const source = report.sourceId;
  if (!['claude', 'codex', 'antigravity'].includes(source)) {
    return null;
  }

  const window = report.windows.find((item) => (
    source === 'antigravity' ?
    item.id === 'gemini-weekly' :
    !item.id.startsWith('weekly_model_') && !item.label.includes(' · ') &&
      (item.durationSeconds === 604800 || /^(weekly|seven_day|7d|wk|7-day)$/i.test(item.id) ||
        /^(weekly|7-day)$/i.test(item.label))
  ));
  if (!window?.resetsAt) {
    return null;
  }

  const percent = window.usedPct ?? (100 - (window.remainingPct ?? NaN));
  const reset = Date.parse(window.resetsAt);
  const at = Date.parse(report.successfulAt);
  if (!(percent >= 0 && percent <= 100 && reset > at && reset - at <= 604860000)) {
    return null;
  }

  return { id: report.id, source, plan: report.planLabel?.trim() || null, at, reset, percent };
}

/** Keep analysis asynchronous so a missing store or slow disk never blocks the meters. */
export function createWeeklyReader(): (
  reports: UsageReportView[],
  publish: (reports: UsageReportView[]) => void,
) => void {
  const root = userDataDirectory();
  const script = 'scripts/weekly_usage.py';
  const database = join(root, 'state', 'usage-analytics', 'usage.sqlite3');
  let lastKey = '';
  let estimates: WeeklyEstimate[] = [];
  let isRunning = false;

  return (reports, publish) => {
    if (!existsSync(join(root, 'dist', 'packs', 'usage-analytics', script))) {
      return;
    }

    const readings = reports.flatMap((report) => {
      const reading = readingOf(report);
      if (!reading || reports.filter((other) => other.sourceId === report.sourceId).length > 1) {
        return [];
      }
      return [reading];
    });
    if (!readings.length) {
      return;
    }

    const attach = (): UsageReportView[] => reports.map((report) => {
      const reading = readings.find((item) => item.id === report.id);
      if (!reading) {
        return report;
      }

      const weekly = estimates.find((item) => (
        item.id === reading.id && item.at === reading.at && item.plan === reading.plan && item.reset === reading.reset
      ));
      return { ...report, weekly: weekly ?? null };
    });
    const key = JSON.stringify([
      readings,
      statSync(database, { throwIfNoEntry: false })?.mtimeMs,
      statSync(database + '-wal', { throwIfNoEntry: false })?.mtimeMs,
    ]);
    publish(attach());
    if (isRunning || key === lastKey) {
      return;
    }

    isRunning = true;
    const child = execFile(
      pythonCommand(),
      [join(root, 'bin', 'adf_launch.py'), 'usage-analytics', script, '--record'],
      { encoding: 'utf8', timeout: 55_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, output, diagnostics) => {
        isRunning = false;
        // The last line names the cause, below any traceback.
        const cause = diagnostics.trim().split(/\r?\n/).at(-1);
        if (error) {
          console.warn(`[provider-status] Weekly usage unavailable: ${cause || error.message}`);
          return;
        }

        if (cause) {
          console.warn(`[provider-status] Weekly usage: ${cause}`);
        }

        try {
          estimates = weeklySeries.array().parse(JSON.parse(output)).map(
            ({ points: _points, windows: _windows, ...estimate }) => estimate,
          );
          lastKey = key;
          publish(attach());
        } catch {
          console.warn('[provider-status] Invalid weekly usage result.');
        }
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(readings));
  };
}
