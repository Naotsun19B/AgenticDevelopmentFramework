import type { RpcOutput } from '@getpaseo/plugin';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { execFile, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  IMPORT_INTERVAL_MINUTES, importPreferences, weeklyUsage,
  deleteSavedReport, savedReports, setProjectSharing, usageExport, usageFilterOptions, usageImport,
  usageProjects, usageSummary, usageWrapped, wrappedExport, type ImportKind, type ReportQuery, type UsageQuery,
} from './shared/contracts';
import { pythonCommand } from './server/vendored-modules/python-command/python-command';

function launcher(): string {
  return join(process.env.ADF_HOME || join(homedir(), '.adf'), 'bin', 'adf_launch.py');
}

/** Invoke only structured CLI commands and keep subprocess errors on the host. */
function run(argumentsList: readonly string[], timeout = 120_000, script = 'usage.py'): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      pythonCommand(),
      [launcher(), 'usage-analytics', 'scripts/' + script, ...argumentsList],
      { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout, windowsHide: true },
      (error, stdout) => {
        if (error !== null) {
          reject(new Error('ADF Usage Analytics failed on the selected host. Check the ADF CLI there.'));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function option(name: string, value: string | undefined): string[] {
  return (value === undefined ? [] : [`${name}=${value}`]);
}

function reportArguments(input: ReportQuery): string[] {
  if (input.id !== undefined) {
    return ['report', '--id', input.id, ...option('--currency', input.currency)];
  }
  return [
    'wrapped', ...option('--year', input.year?.toString()), ...option('--start', input.start),
    ...option('--end', input.end), ...option('--currency', input.currency), ...(input.isPublic ? ['--public'] : []),
  ];
}

function summaryArguments(input: UsageQuery): string[] {
  return [
    '--period', input.period, '--group-by', input.group, '--limit', '400',
    ...option('--model', input.model), ...option('--project', input.project),
    ...option('--start', input.start), ...option('--end', input.end), ...option('--currency', input.currency),
  ];
}

/** Wire the plugin to the existing ADF process on this host. */
export default function contribute(server: PluginServerContext): () => void {
  let importState: 'idle' | 'running' | 'complete' | 'error' = 'idle';
  let importKind: ImportKind | undefined;
  let importer: ChildProcess | undefined;
  let progress: string | undefined;
  let reportState: ({ key: string } & RpcOutput<typeof usageWrapped>) | undefined;
  server.handle(usageFilterOptions, async () => JSON.parse(await run(['filter-options'])));
  server.handle(weeklyUsage, async () => JSON.parse(await run([], 60_000, 'weekly_usage.py')));
  server.handle(usageSummary, async (input) => JSON.parse(await run(['summary', ...summaryArguments(input), '--pricing'])));
  server.handle(usageProjects, async () => JSON.parse(await run(['projects'])));
  server.handle(setProjectSharing, async ({ id, isShared }) => JSON.parse(await run([
    'set-project-sharing', `--project=${id}`, '--enabled', isShared ? 'yes' : 'no',
  ])));
  server.handle(usageExport, (input) => run(['export', ...summaryArguments(input), '--pricing', '--format', input.format]));
  server.handle(usageWrapped, async (input): Promise<RpcOutput<typeof usageWrapped>> => {
    if (input.id !== undefined) {
      return { state: 'complete', report: JSON.parse(await run(reportArguments(input))) };
    }

    const key = JSON.stringify(input);
    if (reportState?.key !== key) {
      if (reportState?.state === 'running') {
        throw new Error('A Wrapped report is already being generated on this host.');
      }
      reportState = { key, state: 'running' };
      void run([...reportArguments(input), '--save'], 15 * 60_000)
        .then((output) => {
          reportState = { key, state: 'complete', report: JSON.parse(output) };
        })
        .catch(() => {
          reportState = { key, state: 'error' };
        });
    }
    return { state: reportState.state, report: reportState.report };
  });
  server.handle(savedReports, async () => JSON.parse(await run(['reports'])));
  server.handle(deleteSavedReport, async ({ id }) => JSON.parse(await run(['delete-report', '--id', id])));
  server.handle(wrappedExport, (input) => run([
    ...reportArguments(input), '--format', input.format, ...option('--language', input.language),
  ]));
  let completedAt: number | undefined;
  function startImport(kind: ImportKind): void {
    if (importState !== 'running') {
      importState = 'running';
      importKind = kind;
      progress = undefined;
      // The last day is counted in the CLI's default timezone, the same calendar the other commands use.
      const importArguments = ['import', '--progress', ...(importKind === 'since-last-day' ? ['--since-last-day'] : [])];
      importer = execFile(
        pythonCommand(), [launcher(), 'usage-analytics', 'scripts/usage.py', ...importArguments],
        { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 45 * 60_000, windowsHide: true },
        (error) => {
          importState = (error === null ? 'complete' : 'error');
          if (error === null) {
            completedAt = Date.now();
          }

          importer = undefined;
          progress = undefined;
        },
      );
      if (importer.stderr) {
        // Read complete lines so a progress update can span subprocess output chunks.
        createInterface({ input: importer.stderr, crlfDelay: Infinity }).on('line', (line: string) => {
          if (/^(claude-code|codex|antigravity): file [\d,]+ of [\d,]+$/.test(line)) {
            progress = line;
          }
        });
      }
    }
  }

  server.handle(usageImport, async ({ start, kind }) => {
    if (start) {
      startImport(kind ?? 'full');
    }

    return { state: importState, progress, kind: importKind, completedAt };
  });

  const settings = server.registerSettings(importPreferences);
  let timer: ReturnType<typeof setInterval> | undefined;
  let hasReceivedUpdate = false;
  function schedule(shouldAutoImport: boolean): void {
    if (!shouldAutoImport) {
      clearInterval(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = setInterval(() => startImport('since-last-day'), IMPORT_INTERVAL_MINUTES * 60_000);
    }
  }

  const unsubscribe = settings.subscribe((state) => {
    hasReceivedUpdate = true;
    schedule(state.status === 'ready' && state.values.shouldAutoImport);
  });
  // A newer setting or shutdown can arrive before the initial read finishes.
  void settings.read().then((state) => {
    if (!hasReceivedUpdate) {
      schedule(state.status === 'ready' && state.values.shouldAutoImport);
    }
  }).catch(() => console.warn('[usage-analytics] Could not read automatic import settings.'));

  return () => {
    hasReceivedUpdate = true;
    void unsubscribe();
    clearInterval(timer);
    importer?.kill();
  };
}
