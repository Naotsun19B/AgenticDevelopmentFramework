// Stops a running UE build the way the VS Code unreal-task-bar does.
//
// A build other sessions may be waiting on (it holds the repository lease, or
// holds or waits for the engine lease) is asked to stop through build.py's stop
// request, so it releases its leases on the way out: a holder killed from
// outside is not reliably seen as dead on Windows, and its leases would block
// the others until their TTL ran out. Any other build has its process tree
// ended, as Visual Studio and Rider do, and is then recorded as cancelled,
// since build.py can no longer write its own result.

import { execFile } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';

import type { UnrealStopOutcome } from '../shared/contracts';
import { isProcessAlive, isSharedRecord, RESULT_FILE_NAME, resultPath } from './build-files';

/** The file build.py polls for a stop request, next to its result file. */
const STOP_REQUEST_FILE_NAME = 'stop-request.json';

/** How long a build gets to leave 'running' after its process tree was ended. */
const KILL_SETTLE_MS = 5000;

/** How often the result file is read while waiting for the build to end. */
const SETTLE_POLL_MS = 500;

/** Who the stop request and the cancelled record name as the stopper. */
const STOPPER_NAME = 'paseo unreal-build';

/** A build recorded as running with a live process. */
interface RunningBuild {
  // The parsed last-build.json.
  record: Record<string, unknown>;

  // build.py's process ID.
  pid: number;
}

/** Reads last-build.json as an object, or undefined when it is missing or half-written. */
async function readRecord(projectRoot: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(resultPath(projectRoot, RESULT_FILE_NAME), 'utf8'));
    return (typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined);
  } catch {
    return undefined;
  }
}

/** Writes a JSON file through a temporary file, so a reader never sees half of it. */
async function writeJsonAtomically(filePath: string, value: unknown): Promise<void> {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(value, null, 2), 'utf8');
  await rename(temporaryPath, filePath);
}

/** The build of `startedAt` if it is still recorded as running with a live process. */
async function findRunningBuild(projectRoot: string, startedAt: string): Promise<RunningBuild | undefined> {
  const record = await readRecord(projectRoot);
  if (record === undefined || record.state !== 'running' || record.started_at !== startedAt) {
    return undefined;
  }

  const pid = record.pid;
  if (typeof pid !== 'number' || !isProcessAlive(pid)) {
    return undefined;
  }

  return { record, pid };
}

/** Ends a process and everything it started. */
function killProcessTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    execFile('taskkill', ['/T', '/F', '/PID', String(pid)], (error, _stdout, stderr) => {
      if (error !== null) {
        console.error(`[unreal-build] taskkill ${pid}: ${(stderr || error.message).trim()}`);
      }
      resolve();
    });
  });
}

/** Waits until the build is no longer running with a live process, or the time runs out. */
async function waitForBuildToEnd(projectRoot: string, startedAt: string, timeoutMs: number): Promise<void> {
  const deadlineMs = Date.now() + timeoutMs;
  while (Date.now() < deadlineMs) {
    if (await findRunningBuild(projectRoot, startedAt) === undefined) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }
}

/**
 * Records the stopped build as cancelled rather than leaving it 'running', which
 * would read as a crash. Only the record of that very build is touched, and only
 * once its process is gone.
 */
async function recordCancelled(projectRoot: string, startedAt: string): Promise<void> {
  const record = await readRecord(projectRoot);
  if (
    record === undefined ||
    record.state !== 'running' ||
    record.started_at !== startedAt ||
    (typeof record.pid === 'number' && isProcessAlive(record.pid))
  ) {
    return;
  }

  const startedMs = Date.parse(startedAt);
  const finishedAt = new Date();
  const { engine_wait: _engineWait, ...rest } = record;
  try {
    await writeJsonAtomically(resultPath(projectRoot, RESULT_FILE_NAME), {
      ...rest,
      state: 'completed',
      exit_code: null,
      succeeded: false,
      finished_at: finishedAt.toISOString(),
      duration_seconds: (
        Number.isNaN(startedMs) ?
        null :
        Math.round((finishedAt.getTime() - startedMs) / 100) / 10
      ),
      error_count: 0,
      errors: [],
      warning_count: 0,
      failure_stage: 'cancelled',
      cancelled: true,
      cancelled_by: `${STOPPER_NAME} (process tree ended)`,
      post_build_hooks: [],
    });
  } catch (error: unknown) {
    console.error('[unreal-build] could not record the cancellation:', error);
  }
}

/**
 * Stops the build of `startedAt` in a project. A shared build is asked to stop
 * unless `isForced`; the caller offers a force stop when it has not ended in time.
 */
export async function stopBuild(projectRoot: string, startedAt: string, isForced: boolean): Promise<UnrealStopOutcome> {
  const build = await findRunningBuild(projectRoot, startedAt);
  if (build === undefined) {
    return 'not-running';
  }

  if (!isForced && isSharedRecord(build.record)) {
    if (typeof build.record.stop_request_path !== 'string' || build.record.stop_request_path === '') {
      // A build.py from before stop requests existed never reads one.
      return 'needs-force';
    }

    await writeJsonAtomically(resultPath(projectRoot, STOP_REQUEST_FILE_NAME), {
      schema: 1,
      pid: build.pid,
      requested_at: new Date().toISOString(),
      requested_by: STOPPER_NAME,
    });
    return 'requested';
  }

  await killProcessTree(build.pid);
  await waitForBuildToEnd(projectRoot, startedAt, KILL_SETTLE_MS);
  await recordCancelled(projectRoot, startedAt);
  return 'ended';
}
