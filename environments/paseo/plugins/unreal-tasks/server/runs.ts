import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import type { UnrealBuildState } from '../shared/contracts';
import { KEEP_RESULT_MS, type ProjectBuild } from './build-files';
import { STATE_DIRECTORY } from './pack-scripts';
import { folderKey, type WatchedProject } from './projects';

const DIRECTORY = path.join(STATE_DIRECTORY, 'runs');
const record = z.object({
  kind: z.enum(['native', 'build', 'test']),
  origin: z.string(),
  originDirectory: z.string(),
  startedAt: z.string(),
  projectRoot: z.string(),
  pid: z.number().int().positive(),
  phase: z.enum(['waiting', 'running', 'failed', 'cancelled', 'succeeded', 'interrupted']),
  target: z.string(),
  updated: z.number(),
  lines: z.array(z.string()),
  errors: z.array(z.string()).optional(),
  total: z.number(),
  done: z.number(),
  action: z.string(),
  passed: z.number().optional(),
  failed: z.number().optional(),
  skipped: z.number().optional(),
  skipReach: z.number().optional(),
  timeout: z.boolean().optional(),
});

type Run = z.infer<typeof record> & { runId: string };

/** Signal only a run already resolved from the daemon's own snapshot. */
export async function requestStop(runId: string): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(runId)) {
    throw new Error('Unknown run');
  }

  await writeFile(path.join(DIRECTORY, runId + '.stop'), '', 'utf8');
}

/** Preserve concurrent commands and the latest completion per project and kind. */
export async function readRuns(now: number): Promise<Run[]> {
  const files = await readdir(DIRECTORY).catch(() => []);
  const active: Run[] = [];
  const latest = new Map<string, Run>();
  for (const file of files) {
    if (!/^[0-9a-f]{32}\.json$/.test(file)) {
      continue;
    }

    const location = path.join(DIRECTORY, file);
    try {
      const run = { ...record.parse(JSON.parse(await readFile(location, 'utf8'))), runId: file.slice(0, -5) };
      if (run.phase === 'running' || run.phase === 'waiting') {
        try {
          process.kill(run.pid, 0);
          active.push(run);
          continue;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EPERM') {
            active.push(run);
            continue;
          }
          run.phase = 'interrupted';
        }
      }

      if (now - run.updated > KEEP_RESULT_MS) {
        await unlink(location);
        await unlink(path.join(DIRECTORY, run.runId + '.stop')).catch(() => undefined);
        continue;
      }

      const key = folderKey(run.projectRoot) + (run.kind === 'test' ? '|test' : '|build');
      if ((latest.get(key)?.updated ?? 0) < run.updated) {
        latest.set(key, run);
      }
    } catch {
      // An unreadable record must not hide unrelated runs.
    }
  }
  for (const run of active) {
    latest.delete(folderKey(run.projectRoot) + (run.kind === 'test' ? '|test' : '|build'));
  }
  return [...active, ...latest.values()];
}

/** Convert the shared record when no project-local build files survive. */
export function stateOf(run: Run, now: number): ProjectBuild {
  const summary = (
    run.timeout ?
    'Timeout' :
    (run.passed === undefined ? '' :
      'Passed ' + run.passed + ' · Failed ' + run.failed + ' · Skipped ' + run.skipped + ' · SkipTest ' + run.skipReach)
  );
  const isLive = run.phase === 'waiting' || run.phase === 'running';
  return {
    kind: run.kind,
    runId: run.runId,
    projectRoot: run.projectRoot,
    projectName: path.basename(run.projectRoot),
    startedAt: run.startedAt,
    phase: run.phase,
    lines: run.lines,
    target: run.target,
    elapsedMs: Math.max(0, (isLive ? now : run.updated) - Date.parse(run.startedAt)),
    platform: '',
    configuration: '',
    engine: '',
    summary,
    progress: { done: run.done, total: run.total, action: run.action },
    errors: run.errors ?? [],
    errorCount: run.failed ?? run.errors?.length,
    isHookFailure: false,
    isShared: false,
    acceptsStopRequest: run.kind !== 'native',
  };
}

/** A session owns the badge even when its command ran in another registered worktree. */
export function distribute(
  build: ProjectBuild,
  project: WatchedProject | undefined,
  workspaces: ReadonlyMap<string, string>,
  projects: ReadonlyMap<string, WatchedProject>,
  run?: Run,
): UnrealBuildState[] {
  const origin = run?.originDirectory;
  const source = (
    run && workspaces.has(run.origin) ?
    run.origin :
    (origin ? [...workspaces].find(([, directory]) => folderKey(directory) === folderKey(origin))?.[0] : undefined)
  );
  const owner = source ?? project?.owner;
  const related = new Set(project?.workspaceIds);
  if (owner) {
    related.add(owner);
    for (const candidate of projects.values()) {
      if (candidate.workspaceIds.includes(owner)) {
        candidate.workspaceIds.forEach((id) => related.add(id));
      }
    }
  }

  return [...related].map((workspaceId) => ({
    ...build,
    workspaceId,
    runId: run?.runId,
    kind: run?.kind,
    showBadge: owner === workspaceId,
    environment: project?.tree ?? build.projectRoot.split('/').slice(-2).join('/'),
    projectName: project?.projectName ?? build.projectName,
  }));
}
