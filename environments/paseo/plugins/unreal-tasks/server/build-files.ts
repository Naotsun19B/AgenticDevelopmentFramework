// Reads one UE project's build from the files unreal-toolbox's build.py writes
// under Saved/UnrealToolbox/: last-build.json (rewritten when the build starts,
// while it waits for the engine, and when it ends), build-progress.json (the
// latest `[done/total]` line), and last-build.log (the whole output).
//
// How a recorded build is shown, and whether its end is announced, is decided by
// the unreal-toolbox pack's build-status.js, copied in at deploy time, so this
// plugin agrees with the other displays that copy it (the Claude Code status
// band and the VS Code status bar). This file only gathers what that decision
// takes beside the files: whether build.py's process is alive, which only a
// process on the build's own machine can tell, and when the log and the record
// last changed.

import { open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { UnrealBuildState } from '../shared/contracts';
import {
  isWriterAlive,
  parseBuildProgress,
  parseBuildResult,
  shouldNotifyFinish,
  viewBuild,
} from './vendored-modules/unreal-toolbox/build-status';

/** Where build.py writes its files, relative to the project root. */
const RESULT_DIRECTORY_PARTS = ['Saved', 'UnrealToolbox'] as const;

/** The result file build.py writes when a build starts and when it ends. */
export const RESULT_FILE_NAME = 'last-build.json';

/** The progress file build.py rewrites while UnrealBuildTool prints `[n/m]` lines. */
const PROGRESS_FILE_NAME = 'build-progress.json';

/** The log build.py streams the whole build into. */
const LOG_FILE_NAME = 'last-build.log';

/** How long a finished (or dead) build stays on screen after its record last changed. */
export const KEEP_RESULT_MS = 60 * 60 * 1000;

/** How much of the log's end the tail reads. */
const LOG_TAIL_BYTES = 64 * 1024;

/** How many lines the tail returns at most. */
const LOG_TAIL_LINES = 60;

/** A build as every workspace that contains the project shows it. */
export type ProjectBuild = Omit<UnrealBuildState, 'workspaceId'>;

/**
 * What reading a project gave: no build to show, a record caught half-written
 * (build.py rewrites it in place), or the build and whether its end is to be
 * announced. The latter stays on the server: it decides a notification, not
 * what a client shows.
 */
export type ProjectBuildRead =
  { kind: 'none' } |
  { kind: 'unreadable' } |
  { kind: 'build'; build: ProjectBuild; shouldNotifyFinish: boolean };

/** The fields of last-build.json that build-status.js does not read. */
interface BuildRecordExtras {
  // The build target, such as MyGameEditor.
  target: string;

  // The platform the build targets.
  platform: string;

  // The build configuration.
  configuration: string;

  // The engine version build.py recorded.
  engine: string;

  // Warnings counted in a finished build's output.
  warningCount?: number;

  // True when the build holds the repository lease or holds or waits for the engine lease.
  isShared: boolean;

  // True when build.py recorded where it reads a stop request.
  acceptsStopRequest: boolean;
}

/** The path of one of build.py's files in a project. */
export function resultPath(projectRoot: string, fileName: string): string {
  return path.join(projectRoot, ...RESULT_DIRECTORY_PARTS, fileName);
}

/** Reads a whole text file, or undefined when it does not exist or cannot be read. */
async function readTextFile(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

/** A string field of a record, or ''. */
function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return (typeof value === 'string' ? value : '');
}

/** Reads the fields build-status.js leaves out; the text was already parsed once, so it is JSON. */
function extrasOf(resultText: string): BuildRecordExtras {
  const parsed: unknown = JSON.parse(resultText);
  const record = (typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {});

  return {
    target: stringField(record, 'build_target'),
    platform: stringField(record, 'platform'),
    configuration: stringField(record, 'configuration'),
    engine: stringField(record, 'engine'),
    warningCount: (typeof record.warning_count === 'number' ? record.warning_count : undefined),
    isShared: isSharedRecord(record),
    acceptsStopRequest: stringField(record, 'stop_request_path') !== '',
  };
}

/**
 * Whether other sessions may be waiting on the build a record describes: one
 * that holds the repository lease may have sessions riding along, and one that
 * holds or waits for the engine lease has builds queued behind it.
 */
export function isSharedRecord(record: Readonly<Record<string, unknown>>): boolean {
  return Boolean(record.coordinated || record.engine_lease_held || record.engine_wait);
}

/** When a file last changed, or undefined when it does not exist or cannot be read. */
async function modifiedMsOf(filePath: string): Promise<number | undefined> {
  try {
    return (await stat(filePath)).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Reads the latest build of a project, as of `nowMs`. */
export async function readProjectBuild(projectRoot: string, nowMs: number): Promise<ProjectBuildRead> {
  const resultFile = resultPath(projectRoot, RESULT_FILE_NAME);
  const resultText = await readTextFile(resultFile);
  if (resultText === undefined) {
    return { kind: 'none' };
  }

  const result = parseBuildResult(resultText);
  if (result === undefined) {
    return { kind: 'unreadable' };
  }

  const progressText = await readTextFile(resultPath(projectRoot, PROGRESS_FILE_NAME));
  const progress = (progressText === undefined ? undefined : parseBuildProgress(progressText));

  // A dead build stays "running" on disk for good; given when its record last
  // changed, build-status.js shows it only for a while after that.
  const view = viewBuild(result, progress, nowMs, KEEP_RESULT_MS, {
    isWriterAlive: isWriterAlive(result.pid, (pid) => process.kill(pid, 0)),
    lastActivityMs: await modifiedMsOf(resultPath(projectRoot, LOG_FILE_NAME)),
    recordChangedMs: await modifiedMsOf(resultFile),
  });
  if (view === undefined) {
    return { kind: 'none' };
  }

  const extras = extrasOf(resultText);
  const phase = view.phase;
  const holder = view.engineWait;

  return {
    kind: 'build',
    build: {
      projectRoot: projectRoot.replace(/\\/g, '/'),
      projectName: path.basename(projectRoot),
      phase,
      startedAt: result.startedAt,
      // A start time a moment ahead of this machine's clock would otherwise count below zero.
      elapsedMs: Math.max(0, view.elapsedMs),
      target: extras.target,
      platform: extras.platform,
      configuration: extras.configuration,
      engine: extras.engine,
      progress: (
        view.progress === undefined ?
        undefined :
        { done: view.progress.done, total: view.progress.total, action: view.progress.action }
      ),
      engineHolder: (
        holder === undefined ?
        undefined :
        {
          purpose: holder.holderPurpose ?? '',
          progress: (
            holder.holderProgress === undefined ?
            undefined :
            { done: holder.holderProgress.done, total: holder.holderProgress.total, action: '' }
          ),
        }
      ),
      errorCount: view.errorCount,
      warningCount: (result.state === 'completed' ? extras.warningCount : undefined),
      errors: (phase === 'failed' ? (result.errors ?? []) : []),
      isHookFailure: view.isHookFailure === true,
      isShared: extras.isShared,
      acceptsStopRequest: extras.acceptsStopRequest,
    },
    shouldNotifyFinish: shouldNotifyFinish(result),
  };
}

/** Reads the last lines of a project's build log, oldest first; empty when there is no log. */
export async function readLogTail(projectRoot: string, startedAt?: string): Promise<string[]> {
  let handle;
  try {
    handle = await open(resultPath(projectRoot, LOG_FILE_NAME), 'r');
  } catch {
    return [];
  }

  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);

    // Check after reading because the next run reuses the same log path.
    if (startedAt !== undefined) {
      const record = await readTextFile(resultPath(projectRoot, RESULT_FILE_NAME));
      if (record === undefined || parseBuildResult(record)?.startedAt !== startedAt) {
        throw new Error('Build log is no longer available for this run');
      }
    }

    const lines = buffer.toString('utf8').replace(/\r/g, '').split('\n');

    // A read that starts mid-file cuts its first line; an ended log has a trailing ''.
    const wholeLines = lines.slice((start > 0 ? 1 : 0)).filter((line, index, all) => (
      index < all.length - 1 || line !== ''
    ));

    return wholeLines.slice(-LOG_TAIL_LINES);
  } finally {
    await handle.close();
  }
}
