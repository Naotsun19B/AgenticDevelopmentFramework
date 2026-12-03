// @ts-check
// What a display says about an Unreal build, read from the files build.py
// writes under Saved/UnrealToolbox/. Pure functions; the display reads the files.
//
// Three displays copy this file in and decide a build's phase with viewBuild
// alone: the Claude Code status band (work-status-band), the Paseo plugin
// unreal-build and the VS Code extension unreal-build-progress. A display
// passes in what only it can observe (whether build.py's process is alive, when
// the build log last changed) and never decides a phase on its own, so the same
// record reads the same way everywhere. The rules are written down in §2.4 of
// the unreal-toolbox pack's README.
//
// An ES module with its types in JSDoc, so that every display loads it as it
// is: the band and Paseo import it, and the VS Code extension, which is
// CommonJS, loads it with a dynamic import(). Keep it free of imports.

/** Where build.py writes its result and progress, relative to the project root. */
export const RESULT_DIRECTORY = 'Saved/UnrealToolbox';

/** The result file build.py writes when a build starts, while it waits for the engine, and when it ends. */
export const RESULT_FILE = `${RESULT_DIRECTORY}/last-build.json`;

/** The progress file build.py rewrites every few seconds while UBT prints `[n/m]` lines. */
export const PROGRESS_FILE = `${RESULT_DIRECTORY}/build-progress.json`;

/** The log build.py streams the whole build into; when it last changed is the build's latest sign of life. */
export const LOG_FILE = `${RESULT_DIRECTORY}/last-build.log`;

/** A running build that has shown no sign of moving for this long is shown as stalled. */
export const DEFAULT_STALLED_AFTER_MS = 10 * 60 * 1000;

/** A running build older than this is taken for dead (build.py's own ceiling). */
export const DEFAULT_ABANDONED_AFTER_MS = 240 * 60 * 1000;

/** The fewest milliseconds a wait's heartbeat may stand still before the wait is doubted. */
const WAIT_HEARTBEAT_FLOOR_MS = 3 * 60 * 1000;

/** How many of build.py's heartbeats a wait may miss before it is doubted. */
const WAIT_HEARTBEAT_MISSED_BEATS = 6;

/**
 * What build.py records while another build holds the engine installation.
 *
 * @typedef {object} EngineWait
 * @property {string} since Local ISO time the wait began.
 * @property {string} [updatedAt] Local ISO time of the latest poll, rewritten on every one: the wait's heartbeat.
 * @property {number} [heartbeatSeconds] How often build.py polls, so how often `updatedAt` should move.
 * @property {string} [holderPurpose] What the holder said it is doing, such as `UnrealBuildTool (UE_5.8)`.
 * @property {HolderProgress} [holderProgress] The holder's own build progress, when it recorded where its project is.
 */

/**
 * How far the build holding the engine has got, as build.py read it from that project.
 *
 * @typedef {object} HolderProgress
 * @property {number} done Actions the holder has finished.
 * @property {number} total Actions in the holder's build.
 */

/**
 * The fields of last-build.json the displays read.
 *
 * @typedef {object} BuildResult
 * @property {'running' | 'completed'} state `running` from the start until build.py writes the end, then `completed`.
 * @property {string} startedAt Local ISO time build.py started, which includes any wait for the engine.
 * @property {string} [buildStartedAt] Local ISO time compiling started, once build.py held the engine.
 * @property {EngineWait} [engineWait] Present while the build waits for another build to release the engine.
 * @property {number} [pid] build.py's own process ID, to tell a dead build from a slow one.
 * @property {string} [finishedAt] Local ISO time the build ended, once completed.
 * @property {boolean} [isSucceeded] Whether the whole build, post-build hooks included, succeeded.
 * @property {boolean} isCancelled True when the build was stopped on purpose (`cancelled: true`).
 * @property {number} [errorCount] Compiler and linker errors counted in the output.
 * @property {string} [failureStage] Which stage failed: `compile`, `post_build_hook`, `cancelled`, ...
 * @property {number} [durationSeconds] Wall time of a completed build, in seconds.
 * @property {string[]} [errors] The first error lines of a failed build.
 * @property {boolean} [shouldNotify]
 *   True when build.py recorded `notify: true`: the build was started with `--notify` (by a person, or by an agent
 *   asked to), or a build riding along on it was.
 */

/**
 * The fields of build-progress.json the displays read.
 *
 * @typedef {object} BuildProgress
 * @property {number} done Actions finished so far.
 * @property {number} total Actions in this build.
 * @property {string} action What UBT is doing now, such as `Compile Module.Foo.cpp`.
 * @property {string} updatedAt Local ISO time the line was seen.
 */

/**
 * How a display shows a build.
 *
 * `waiting`, `running` and `stalled` are a build still going. `interrupted` is
 * a running record whose build.py process is gone; `abandoned` is one recorded
 * as running for longer than build.py ever runs; `cancelled` is one stopped on
 * purpose; `succeeded` and `failed` are the rest of the finished ones.
 *
 * @typedef {'waiting' | 'running' | 'stalled' | 'abandoned' | 'interrupted' | 'succeeded' | 'failed' | 'cancelled'} BuildPhase
 */

/**
 * What a display observed about a running build beside its files. Every field
 * may be left out; a missing observation is never read as a sign of trouble.
 *
 * @typedef {object} BuildObservation
 * @property {boolean} [isWriterAlive]
 *   Whether build.py's process (the record's `pid`) is alive: see isWriterAlive. Undefined when the display cannot
 *   tell, or the record names no process.
 * @property {number} [lastActivityMs] When the build last showed it is moving, such as the log file's modification time.
 * @property {number} [recordChangedMs]
 *   When last-build.json last changed. Given, it is taken as the moment a dead or abandoned build ended, for its
 *   elapsed time and for how long it stays shown; left out, such a build stays shown and its time keeps counting.
 */

/**
 * The limits a display may set instead of the defaults.
 *
 * @typedef {object} BuildLimits
 * @property {number} [stalledAfterMs] How long a running build may show no sign of moving before it is stalled.
 * @property {number} [abandonedAfterMs] How long a running build may run before it is taken for dead.
 */

/**
 * One build as a display draws it.
 *
 * @typedef {object} BuildView
 * @property {BuildPhase} phase Which way the build stands.
 * @property {number} elapsedMs
 *   Milliseconds since compiling started (or the wait began), or the duration once completed; for a dead or abandoned
 *   build, up to when it ended when that is known.
 * @property {number} [silentMs]
 *   For a build still going: milliseconds since it last showed it is moving (its output, or a wait's heartbeat).
 * @property {EngineWait} [engineWait] The wait for the engine, while there is one; on a stalled view, the wait that stopped reporting.
 * @property {BuildProgress} [progress] Progress of a running build, when UBT has printed any for this run.
 * @property {number} [errorCount] Errors of a failed build.
 * @property {boolean} [isHookFailure] True when the build compiled but a post-build hook failed.
 * @property {string} startedAt The build's start time, which identifies it across polls.
 */

/**
 * Reads a JSON object out of text, or undefined for anything else.
 *
 * @param {string} text
 * @returns {Record<string, unknown> | undefined}
 */
function objectOf(text) {
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(text);

    return (typeof parsed === 'object' && parsed !== null ? /** @type {Record<string, unknown>} */ (parsed) : undefined);
  } catch {
    return undefined;
  }
}

/**
 * Reads the `engine_wait` object of last-build.json, or undefined when there is none.
 *
 * @param {unknown} value
 * @returns {EngineWait | undefined}
 */
function engineWaitOf(value) {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }

  const raw = /** @type {Record<string, unknown>} */ (value);
  if (typeof raw.since !== 'string') {
    return undefined;
  }

  const progress = raw.holder_progress;
  const holderProgress = (
    typeof progress === 'object' &&
    progress !== null &&
    typeof (/** @type {Record<string, unknown>} */ (progress)).done === 'number' &&
    typeof (/** @type {Record<string, unknown>} */ (progress)).total === 'number' ?
    /** @type {HolderProgress} */ (progress) :
    undefined
  );

  return {
    since: raw.since,
    updatedAt: (typeof raw.updated_at === 'string' ? raw.updated_at : undefined),
    heartbeatSeconds: (typeof raw.heartbeat_seconds === 'number' ? raw.heartbeat_seconds : undefined),
    holderPurpose: (typeof raw.holder_purpose === 'string' ? raw.holder_purpose : undefined),
    holderProgress: (holderProgress === undefined ? undefined : { done: holderProgress.done, total: holderProgress.total }),
  };
}

/**
 * Reads a process ID: a positive whole number, or undefined.
 *
 * @param {unknown} value
 * @returns {number | undefined}
 */
function pidOf(value) {
  return (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);
}

/**
 * Parses last-build.json, or returns undefined when it is not a build result.
 *
 * @param {string} text
 * @returns {BuildResult | undefined}
 */
export function parseBuildResult(text) {
  const raw = objectOf(text);
  if (
    raw === undefined ||
    (raw.state !== 'running' && raw.state !== 'completed') ||
    typeof raw.started_at !== 'string'
  ) {
    return undefined;
  }

  return {
    state: raw.state,
    startedAt: raw.started_at,
    buildStartedAt: (typeof raw.build_started_at === 'string' ? raw.build_started_at : undefined),
    engineWait: engineWaitOf(raw.engine_wait),
    pid: pidOf(raw.pid),
    finishedAt: (typeof raw.finished_at === 'string' ? raw.finished_at : undefined),
    isSucceeded: (typeof raw.succeeded === 'boolean' ? raw.succeeded : undefined),
    isCancelled: raw.cancelled === true,
    errorCount: (typeof raw.error_count === 'number' ? raw.error_count : undefined),
    failureStage: (typeof raw.failure_stage === 'string' ? raw.failure_stage : undefined),
    durationSeconds: (typeof raw.duration_seconds === 'number' ? raw.duration_seconds : undefined),
    errors: (
      Array.isArray(raw.errors) ?
      raw.errors.filter(/** @type {(line: unknown) => line is string} */ ((line) => typeof line === 'string')) :
      undefined
    ),
    shouldNotify: (typeof raw.notify === 'boolean' ? raw.notify : undefined),
  };
}

/**
 * Whether a display that notifies should announce this build's end.
 *
 * Only a record that says `notify: true` is announced. A record without the field
 * (written by an older build.py) is not: an agent's builds are the many, and the
 * person who starts a build from a display is the one waiting to hear of its end.
 *
 * @param {BuildResult} result
 * @returns {boolean}
 */
export function shouldNotifyFinish(result) {
  return result.shouldNotify === true;
}

/**
 * Parses build-progress.json, or returns undefined when it is not a progress record.
 *
 * @param {string} text
 * @returns {BuildProgress | undefined}
 */
export function parseBuildProgress(text) {
  const raw = objectOf(text);
  if (
    raw === undefined ||
    typeof raw.done !== 'number' ||
    typeof raw.total !== 'number' ||
    typeof raw.updated_at !== 'string'
  ) {
    return undefined;
  }

  return {
    done: raw.done,
    total: raw.total,
    action: (typeof raw.action === 'string' ? raw.action : ''),
    updatedAt: raw.updated_at,
  };
}

/**
 * Whether the process that wrote a running record is alive, for the
 * `isWriterAlive` observation. Undefined when the record names no process:
 * build.py always records its PID, so only a record from an older build.py
 * lacks one, and that gives no reason to doubt the build.
 *
 * The probe belongs to the display, since only a display on the build's own
 * machine can run it: `(pid) => process.kill(pid, 0)` in Node. A probe that
 * throws EPERM found a process this user cannot signal, which for a liveness
 * question means alive.
 *
 * @param {number | undefined} pid The record's `pid`, as parseBuildResult read it.
 * @param {(pid: number) => unknown} probeProcess Throws when there is no process of that ID.
 * @returns {boolean | undefined}
 */
export function isWriterAlive(pid, probeProcess) {
  if (pid === undefined) {
    return undefined;
  }

  try {
    probeProcess(pid);
    return true;
  } catch (error) {
    return (typeof error === 'object' && error !== null && /** @type {{ code?: unknown }} */ (error).code === 'EPERM');
  }
}

/**
 * Decides how to show a build at `nowMs`, or undefined when there is nothing
 * to show (a finished build older than `keepResultMs`).
 *
 * Progress counts only when it was written after this build started, so a
 * file left over from an earlier run never shows its percentage.
 *
 * A build waiting for the engine is shown as waiting while its heartbeat moves.
 * Its own output cannot move until the wait ends, so the stall and age checks
 * start counting from when compiling started, not from when build.py did.
 *
 * @param {BuildResult} result
 * @param {BuildProgress | undefined} progress
 * @param {number} nowMs
 * @param {number} keepResultMs How long a finished build stays shown; Infinity keeps it.
 * @param {BuildObservation} [observation] What the display observed beside the files.
 * @param {BuildLimits} [limits] Limits that replace the defaults.
 * @returns {BuildView | undefined}
 */
export function viewBuild(result, progress, nowMs, keepResultMs, observation = {}, limits = {}) {
  const startedMs = Date.parse(result.startedAt);
  if (Number.isNaN(startedMs)) {
    return undefined;
  }

  if (result.state === 'completed') {
    return completedView(result, startedMs, nowMs, keepResultMs);
  }

  const stalledAfterMs = limits.stalledAfterMs ?? DEFAULT_STALLED_AFTER_MS;
  const abandonedAfterMs = limits.abandonedAfterMs ?? DEFAULT_ABANDONED_AFTER_MS;
  const compileStartedMs = Date.parse(result.buildStartedAt ?? '');
  const sinceMs = (Number.isNaN(compileStartedMs) ? startedMs : compileStartedMs);
  const progressMs = (progress === undefined ? Number.NaN : Date.parse(progress.updatedAt));
  const currentProgress = (progressMs >= sinceMs ? progress : undefined);

  // A process known to be gone ends the build, whatever its record still says.
  if (observation.isWriterAlive === false) {
    return endedView('interrupted', result, sinceMs, nowMs, keepResultMs, observation, currentProgress);
  }

  const wait = result.engineWait;
  if (wait !== undefined) {
    const waitSinceMs = Date.parse(wait.since);
    const waitedMs = nowMs - (Number.isNaN(waitSinceMs) ? startedMs : waitSinceMs);
    const beatMs = Date.parse(wait.updatedAt ?? '');

    // An unreadable heartbeat is taken at its word rather than called a stall.
    if (Number.isNaN(beatMs) || nowMs - beatMs < heartbeatLimitMs(wait)) {
      return {
        phase: 'waiting',
        elapsedMs: waitedMs,
        silentMs: (Number.isNaN(beatMs) ? 0 : Math.max(0, nowMs - beatMs)),
        engineWait: wait,
        startedAt: result.startedAt,
      };
    }

    // A heartbeat that stopped no longer proves life, so the age guard applies again.
    if (nowMs - sinceMs > abandonedAfterMs) {
      return endedView('abandoned', result, sinceMs, nowMs, keepResultMs, observation, undefined);
    }

    return {
      phase: 'stalled',
      elapsedMs: waitedMs,
      silentMs: nowMs - beatMs,
      engineWait: wait,
      startedAt: result.startedAt,
    };
  }

  const elapsedMs = nowMs - sinceMs;
  if (elapsedMs > abandonedAfterMs) {
    return endedView('abandoned', result, sinceMs, nowMs, keepResultMs, observation, currentProgress);
  }

  // The latest sign of life: compiling starting, a progress line, or other output.
  // Output counts before the first progress line too, so a build held up before
  // UBT plans its actions (another build holding UBT's mutex) still stalls.
  const lastMovedMs = Math.max(
    sinceMs,
    (currentProgress === undefined ? sinceMs : progressMs),
    (Number.isFinite(observation.lastActivityMs) ? /** @type {number} */ (observation.lastActivityMs) : sinceMs),
  );
  const silentMs = Math.max(0, nowMs - lastMovedMs);

  return {
    phase: (silentMs >= stalledAfterMs ? 'stalled' : 'running'),
    elapsedMs,
    silentMs,
    progress: currentProgress,
    startedAt: result.startedAt,
  };
}

/**
 * The view of a completed record, or undefined once it is older than `keepResultMs`.
 *
 * @param {BuildResult} result
 * @param {number} startedMs
 * @param {number} nowMs
 * @param {number} keepResultMs
 * @returns {BuildView | undefined}
 */
function completedView(result, startedMs, nowMs, keepResultMs) {
  const finishedMs = Date.parse(result.finishedAt ?? '');
  if (Number.isNaN(finishedMs) || nowMs - finishedMs > keepResultMs) {
    return undefined;
  }

  const elapsedMs = (result.durationSeconds === undefined ? finishedMs - startedMs : result.durationSeconds * 1000);

  // Stopped on purpose: not a failure of the code, so not shown as one.
  if (result.isCancelled) {
    return { phase: 'cancelled', elapsedMs, startedAt: result.startedAt };
  }

  const isSucceeded = result.isSucceeded === true;

  return {
    phase: (isSucceeded ? 'succeeded' : 'failed'),
    elapsedMs,
    errorCount: (isSucceeded ? undefined : result.errorCount),
    isHookFailure: (!isSucceeded && result.failureStage === 'post_build_hook'),
    startedAt: result.startedAt,
  };
}

/**
 * The view of a running record that is no longer running: its process is gone,
 * or it is older than build.py ever runs. When the display knows when the
 * record last changed, that is when the build ended; it stays shown for
 * `keepResultMs` after that, and its time stops there.
 *
 * @param {'interrupted' | 'abandoned'} phase
 * @param {BuildResult} result
 * @param {number} sinceMs When compiling started, or build.py did.
 * @param {number} nowMs
 * @param {number} keepResultMs
 * @param {BuildObservation} observation
 * @param {BuildProgress | undefined} progress This build's progress, to show where it got to.
 * @returns {BuildView | undefined}
 */
function endedView(phase, result, sinceMs, nowMs, keepResultMs, observation, progress) {
  const endedMs = (Number.isFinite(observation.recordChangedMs) ? /** @type {number} */ (observation.recordChangedMs) : nowMs);
  if (nowMs - endedMs > keepResultMs) {
    return undefined;
  }

  return { phase, elapsedMs: Math.max(0, endedMs - sinceMs), progress, startedAt: result.startedAt };
}

/**
 * How long a wait's heartbeat may stand still before the wait is doubted.
 *
 * @param {EngineWait} wait
 * @returns {number}
 */
function heartbeatLimitMs(wait) {
  const beatMs = (wait.heartbeatSeconds ?? 0) * 1000;

  return Math.max(WAIT_HEARTBEAT_FLOOR_MS, beatMs * WAIT_HEARTBEAT_MISSED_BEATS);
}

/**
 * Whether a phase is a build still going, whose elapsed time keeps counting.
 *
 * @param {BuildPhase} phase
 * @returns {boolean}
 */
export function isLivePhase(phase) {
  return (phase === 'waiting' || phase === 'running' || phase === 'stalled');
}

/**
 * Formats a duration as `4m12s`, or `1h03m` past an hour.
 *
 * @param {number} milliseconds
 * @returns {string}
 */
export function formatDuration(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  /** @param {number} value */
  const twoDigits = (value) => String(value).padStart(2, '0');

  return (hours > 0 ? `${hours}h${twoDigits(minutes)}m` : `${minutes}m${twoDigits(seconds)}s`);
}

/**
 * Draws a ten-cell bar for a share between 0 and 1.
 *
 * @param {number} share
 * @returns {string}
 */
function progressBar(share) {
  const filled = Math.max(0, Math.min(10, Math.round(share * 10)));

  return `${'▓'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

/**
 * Renders a build as the status band's text, without colour.
 *
 * @param {BuildView} view
 * @returns {string}
 */
export function buildText(view) {
  const elapsed = formatDuration(view.elapsedMs);

  switch (view.phase) {
    case 'succeeded':
      return `UE ✔ build succeeded · ${elapsed}`;
    case 'failed':
      return (
        view.isHookFailure === true ?
        `UE ✖ post-build hook failed · ${elapsed}` :
        `UE ✖ build failed (${view.errorCount ?? '?'} errors) · ${elapsed}`
      );
    case 'cancelled':
      return `UE ■ build cancelled · ${elapsed}`;
    case 'interrupted':
      return `UE ? build interrupted after ${elapsed} (its process is gone)`;
    case 'abandoned':
      return `UE ? build still marked running after ${elapsed} (process may have died)`;
    case 'waiting': {
      const holder = view.engineWait?.holderProgress;
      const holderNote = (
        holder === undefined || holder.total === 0 ?
        '' :
        ` (holder ${Math.floor((holder.done / holder.total) * 100)}% [${holder.done}/${holder.total}])`
      );

      return `UE waiting for engine${holderNote} · ${elapsed}`;
    }
    case 'stalled':
    case 'running': {
      // A stalled wait never compiled anything, so it has no progress to lay out.
      if (view.phase === 'stalled' && view.engineWait !== undefined) {
        return `UE waiting for engine · ${elapsed} · wait no longer updated`;
      }

      const stalledNote = (view.phase === 'stalled' ? ' · no progress for 10m+' : '');
      if (view.progress === undefined || view.progress.total === 0) {
        return `UE building · ${elapsed}${stalledNote}`;
      }

      const share = view.progress.done / view.progress.total;
      const percent = Math.floor(share * 100);
      const counts = `[${view.progress.done}/${view.progress.total}]`;

      return `UE ${progressBar(share)} ${percent}% ${counts} ${view.progress.action} · ${elapsed}${stalledNote}`;
    }
    default:
      return '';
  }
}

/**
 * Renders the status band's toast for a build that just ended.
 *
 * @param {BuildView} view
 * @returns {string}
 */
export function buildToast(view) {
  switch (view.phase) {
    case 'succeeded':
      return `UE ビルドが成功しました（${formatDuration(view.elapsedMs)}）`;
    case 'cancelled':
      return 'UE ビルドを取り消しました';
    case 'interrupted':
      return 'UE ビルドが中断されました（ビルドのプロセスがありません）';
    default: {
      const cause = (view.isHookFailure === true ? 'ビルド後フック' : `エラー ${view.errorCount ?? '?'} 件`);

      return `UE ビルドが失敗しました（${cause}）`;
    }
  }
}
