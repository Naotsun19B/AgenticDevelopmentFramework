// What a display says about an Unreal build, read from the files build.py
// writes under Saved/UnrealToolbox/. Pure functions; the display polls the files.
//
// Every display that shows a build (a status band, a badge, a status bar item)
// decides its phase with parseBuildResult / parseBuildProgress / viewBuild and
// formats with formatDuration, so that all of them agree. A display that sends a
// notification when a build ends asks shouldNotifyFinish whether to send it. The
// file is copied into each display, so keep it free of imports.

/** Where build.py writes its result and progress, relative to the project root. */
export const RESULT_DIRECTORY = 'Saved/UnrealToolbox';

/** The result file build.py writes when a build starts and when it ends. */
export const RESULT_FILE = `${RESULT_DIRECTORY}/last-build.json`;

/** The progress file build.py rewrites every few seconds while UBT prints `[n/m]` lines. */
export const PROGRESS_FILE = `${RESULT_DIRECTORY}/build-progress.json`;

/** A running build older than this is taken for dead (build.py's own ceiling). */
const ABANDONED_AFTER_MS = 240 * 60 * 1000;

/** A running build whose progress has not moved for this long is shown as stalled. */
const STALLED_AFTER_MS = 10 * 60 * 1000;

/** The fewest minutes a wait's heartbeat may stand still before the wait is doubted. */
const WAIT_HEARTBEAT_FLOOR_MS = 3 * 60 * 1000;

/** How many of build.py's heartbeats a wait may miss before it is doubted. */
const WAIT_HEARTBEAT_MISSED_BEATS = 6;

/** What build.py records while another build holds the engine installation. */
export interface EngineWait {
  /** Local ISO time the wait began. */
  since: string;

  /** Local ISO time of the latest poll, rewritten on every one: the wait's heartbeat. */
  updatedAt?: string;

  /** How often build.py polls, so how often `updatedAt` should move. */
  heartbeatSeconds?: number;

  /** What the holder said it is doing, such as `UnrealBuildTool (UE_5.8)`. */
  holderPurpose?: string;

  /** The holder's own build progress, when it recorded where its project is. */
  holderProgress?: HolderProgress;
}

/** How far the build holding the engine has got, as build.py read it from that project. */
export interface HolderProgress {
  /** Actions the holder has finished. */
  done: number;

  /** Actions in the holder's build. */
  total: number;
}

/** The fields of last-build.json the band reads. */
export interface BuildResult {
  /** `running` from the start until build.py writes the end, then `completed`. */
  state: 'running' | 'completed';

  /** Local ISO time build.py started, which includes any wait for the engine. */
  startedAt: string;

  /** Local ISO time compiling started, once build.py held the engine. */
  buildStartedAt?: string;

  /** Present while the build waits for another build to release the engine. */
  engineWait?: EngineWait;

  /** Local ISO time the build ended, once completed. */
  finishedAt?: string;

  /** Whether the whole build, post-build hooks included, succeeded. */
  isSucceeded?: boolean;

  /** Compiler and linker errors counted in the output. */
  errorCount?: number;

  /** Which stage failed: `compile`, `post_build_hook`, ... */
  failureStage?: string;

  /** Wall time of a completed build, in seconds. */
  durationSeconds?: number;

  /** The first error lines of a failed build. */
  errors?: string[];

  /**
   * True when build.py recorded `notify: true`: the build was started with `--notify` (by a
   * person, or by an agent asked to), or a build riding along on it was.
   */
  shouldNotify?: boolean;
}

/** The fields of build-progress.json the band reads. */
export interface BuildProgress {
  /** Actions finished so far. */
  done: number;

  /** Actions in this build. */
  total: number;

  /** What UBT is doing now, such as `Compile Module.Foo.cpp`. */
  action: string;

  /** Local ISO time the line was seen. */
  updatedAt: string;
}

/** How the band shows a build. */
export type BuildPhase = 'waiting' | 'running' | 'stalled' | 'abandoned' | 'succeeded' | 'failed';

/** One build as the band draws it. */
export interface BuildView {
  /** Which way the build stands. */
  phase: BuildPhase;

  /** Milliseconds since compiling started (or the wait began), or the duration once completed. */
  elapsedMs: number;

  /** The wait for the engine, while there is one; on a stalled view, the wait that stopped reporting. */
  engineWait?: EngineWait;

  /** Progress of a running build, when UBT has printed any for this run. */
  progress?: BuildProgress;

  /** Errors of a failed build. */
  errorCount?: number;

  /** True when the build compiled but a post-build hook failed. */
  isHookFailure?: boolean;

  /** The build's start time, which identifies it across polls. */
  startedAt: string;
}

/** Reads a JSON object out of text, or undefined for anything else. */
function objectOf(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);

    return (typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined);
  } catch {
    return undefined;
  }
}

/** Reads the `engine_wait` object of last-build.json, or undefined when there is none. */
function engineWaitOf(value: unknown): EngineWait | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  if (typeof raw.since !== 'string') {
    return undefined;
  }

  const progress = raw.holder_progress as Record<string, unknown> | null | undefined;
  const hasProgress = (
    typeof progress === 'object' &&
    progress !== null &&
    typeof progress.done === 'number' &&
    typeof progress.total === 'number'
  );

  return {
    since: raw.since,
    updatedAt: (typeof raw.updated_at === 'string' ? raw.updated_at : undefined),
    heartbeatSeconds: (typeof raw.heartbeat_seconds === 'number' ? raw.heartbeat_seconds : undefined),
    holderPurpose: (typeof raw.holder_purpose === 'string' ? raw.holder_purpose : undefined),
    holderProgress: (hasProgress ? { done: progress.done as number, total: progress.total as number } : undefined),
  };
}

/** Parses last-build.json, or returns undefined when it is not a build result. */
export function parseBuildResult(text: string): BuildResult | undefined {
  const raw = objectOf(text);
  const isResult = (
    raw !== undefined &&
    (raw.state === 'running' || raw.state === 'completed') &&
    typeof raw.started_at === 'string'
  );
  if (!isResult || raw === undefined) {
    return undefined;
  }

  return {
    state: raw.state as BuildResult['state'],
    startedAt: raw.started_at as string,
    buildStartedAt: (typeof raw.build_started_at === 'string' ? raw.build_started_at : undefined),
    engineWait: engineWaitOf(raw.engine_wait),
    finishedAt: (typeof raw.finished_at === 'string' ? raw.finished_at : undefined),
    isSucceeded: (typeof raw.succeeded === 'boolean' ? raw.succeeded : undefined),
    errorCount: (typeof raw.error_count === 'number' ? raw.error_count : undefined),
    failureStage: (typeof raw.failure_stage === 'string' ? raw.failure_stage : undefined),
    durationSeconds: (typeof raw.duration_seconds === 'number' ? raw.duration_seconds : undefined),
    errors: (
      Array.isArray(raw.errors) ?
      raw.errors.filter((line): line is string => typeof line === 'string') :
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
 */
export function shouldNotifyFinish(result: BuildResult): boolean {
  return result.shouldNotify === true;
}

/** Parses build-progress.json, or returns undefined when it is not a progress record. */
export function parseBuildProgress(text: string): BuildProgress | undefined {
  const raw = objectOf(text);
  const isProgress = (
    raw !== undefined &&
    typeof raw.done === 'number' &&
    typeof raw.total === 'number' &&
    typeof raw.updated_at === 'string'
  );
  if (!isProgress || raw === undefined) {
    return undefined;
  }

  return {
    done: raw.done as number,
    total: raw.total as number,
    action: (typeof raw.action === 'string' ? raw.action : ''),
    updatedAt: raw.updated_at as string,
  };
}

/**
 * Decides how to show a build at `nowMs`, or undefined when there is nothing
 * to show (a result older than `keepResultMs`).
 *
 * Progress counts only when it was written after this build started, so a
 * file left over from an earlier run never shows its percentage.
 *
 * A build waiting for the engine is shown as waiting while its heartbeat moves.
 * Its own progress cannot move until the wait ends, so the stall and age checks
 * start counting from when compiling started, not from when build.py did.
 */
export function viewBuild(
  result: BuildResult,
  progress: BuildProgress | undefined,
  nowMs: number,
  keepResultMs: number,
): BuildView | undefined {
  const startedMs = Date.parse(result.startedAt);
  if (Number.isNaN(startedMs)) {
    return undefined;
  }

  if (result.state === 'completed') {
    const finishedMs = Date.parse(result.finishedAt ?? '');
    if (Number.isNaN(finishedMs) || nowMs - finishedMs > keepResultMs) {
      return undefined;
    }

    const isSucceeded = result.isSucceeded === true;

    return {
      phase: (isSucceeded ? 'succeeded' : 'failed'),
      elapsedMs: (result.durationSeconds === undefined ? finishedMs - startedMs : result.durationSeconds * 1000),
      errorCount: (isSucceeded ? undefined : result.errorCount),
      isHookFailure: (!isSucceeded && result.failureStage === 'post_build_hook'),
      startedAt: result.startedAt,
    };
  }

  const wait = result.engineWait;
  if (wait !== undefined) {
    const sinceMs = Date.parse(wait.since);
    const waitedMs = nowMs - (Number.isNaN(sinceMs) ? startedMs : sinceMs);
    const beatMs = Date.parse(wait.updatedAt ?? '');

    // An unreadable heartbeat is taken at its word rather than called a stall.
    const isBeating = (Number.isNaN(beatMs) || nowMs - beatMs < heartbeatLimitMs(wait));

    return {
      phase: (isBeating ? 'waiting' : 'stalled'),
      elapsedMs: waitedMs,
      engineWait: wait,
      startedAt: result.startedAt,
    };
  }

  const compileStartedMs = Date.parse(result.buildStartedAt ?? '');
  const sinceMs = (Number.isNaN(compileStartedMs) ? startedMs : compileStartedMs);
  const elapsedMs = nowMs - sinceMs;
  const progressMs = (progress === undefined ? Number.NaN : Date.parse(progress.updatedAt));
  const currentProgress = (progressMs >= sinceMs ? progress : undefined);
  const lastMovedMs = (currentProgress === undefined ? sinceMs : progressMs);

  let phase: BuildPhase = 'running';
  if (elapsedMs > ABANDONED_AFTER_MS) {
    phase = 'abandoned';
  } else if (currentProgress !== undefined && nowMs - lastMovedMs > STALLED_AFTER_MS) {
    phase = 'stalled';
  }

  return { phase, elapsedMs, progress: currentProgress, startedAt: result.startedAt };
}

/** How long a wait's heartbeat may stand still before the wait is doubted. */
function heartbeatLimitMs(wait: EngineWait): number {
  const beatMs = (wait.heartbeatSeconds ?? 0) * 1000;

  return Math.max(WAIT_HEARTBEAT_FLOOR_MS, beatMs * WAIT_HEARTBEAT_MISSED_BEATS);
}

/** Formats a duration as `4m12s`, or `1h03m` past an hour. */
export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const twoDigits = (value: number): string => String(value).padStart(2, '0');

  return (hours > 0 ? `${hours}h${twoDigits(minutes)}m` : `${minutes}m${twoDigits(seconds)}s`);
}

/** Draws a ten-cell bar for a share between 0 and 1. */
function progressBar(share: number): string {
  const filled = Math.max(0, Math.min(10, Math.round(share * 10)));

  return `${'▓'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

/** Renders a build as the band's text, without colour. */
export function buildText(view: BuildView): string {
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
  }
}

/** Renders the toast for a build that just finished. */
export function buildToast(view: BuildView): string {
  if (view.phase === 'succeeded') {
    return `UE ビルドが成功しました（${formatDuration(view.elapsedMs)}）`;
  }

  const cause = (view.isHookFailure === true ? 'ビルド後フック' : `エラー ${view.errorCount ?? '?'} 件`);

  return `UE ビルドが失敗しました（${cause}）`;
}
