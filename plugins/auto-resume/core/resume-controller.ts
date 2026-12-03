// One session's run of failures and resumes, and what each event does to it.
// Pure functions: whoever runs the resume owns the timer, the sending and the
// files, and keeps one run per session.

import { delayForAttempt, type FailureVerdict, resumesInLastHour } from './resume-policy';
import type { ResumeSettings } from './resume-settings';
import type { ResumePhase, ResumeSessionStatus } from './session-status';

/** A resume that waits for its time. */
export interface PendingResume {
  /** The failure it resumes from. */
  label: string;

  /** When it is to be sent, in milliseconds since the epoch. */
  dueAtMs: number;
}

/** Where a session stands between its failures and its resumes. */
export interface ResumeRun {
  /** Resumes sent since the last turn that ended with an answer. */
  consecutiveCount: number;

  /** When each resume of the last hour was sent, for the hourly limit. */
  resumedAtMs: readonly number[];

  /** When the current run of failures began; null once a turn ends with an answer. */
  streakStartedAtMs: number | null;

  /** The resume waiting for its time, if any. */
  pending: PendingResume | null;

  /** The failure the run gave up on at a limit; null while it has not given up. */
  gaveUpLabel: string | null;
}

/** A session that has not failed. */
export const IDLE_RUN: ResumeRun = {
  consecutiveCount: 0,
  resumedAtMs: [],
  streakStartedAtMs: null,
  pending: null,
  gaveUpLabel: null,
};

/** What a failure leads to. */
export type FailureDecision =
  | {
    /** A resume was scheduled. */
    kind: 'scheduled';

    /** The run with the resume pending. */
    run: ResumeRun;

    /** The wait before the resume. */
    delayMs: number;

    /** Which resume in a row it is, from 1. */
    attempt: number;
  }
  | {
    /** A limit was reached, a retry cannot fix the failure, or resumes are off. */
    kind: 'gave-up' | 'not-resumable' | 'off';

    /** The run as it stands after the failure. */
    run: ResumeRun;
  };

/**
 * Decides what a failed turn leads to. A newer failure replaces a pending
 * resume whatever it leads to, so its caller drops the timer of the old one:
 * the turn the old resume was for is no longer the session's last.
 */
export function decideOnFailure(
  run: Readonly<ResumeRun>,
  verdict: Readonly<FailureVerdict>,
  nowMs: number,
  settings: Readonly<ResumeSettings>,
): FailureDecision {
  if (!verdict.shouldResume) {
    return { kind: 'not-resumable', run: { ...run, pending: null } };
  }

  if (!settings.isEnabled) {
    return { kind: 'off', run: { ...run, pending: null } };
  }

  const streakStartedAtMs = run.streakStartedAtMs ?? nowMs;
  const isAtLimit = (
    run.consecutiveCount >= settings.maxConsecutive ||
    resumesInLastHour(run.resumedAtMs, nowMs) >= settings.maxPerHour
  );
  if (isAtLimit) {
    return { kind: 'gave-up', run: { ...run, streakStartedAtMs, pending: null, gaveUpLabel: verdict.label } };
  }

  // A used-up quota waits for its reset however many resumes ran; it still counts toward both limits.
  const delayMs = (
    verdict.dueAtMs === undefined ?
      delayForAttempt(run.consecutiveCount, settings.delaysSeconds) :
      Math.max(0, verdict.dueAtMs - nowMs)
  );

  return {
    kind: 'scheduled',
    run: {
      ...run,
      streakStartedAtMs,
      pending: { label: verdict.label, dueAtMs: nowMs + delayMs },
      gaveUpLabel: null,
    },
    delayMs,
    attempt: run.consecutiveCount + 1,
  };
}

/** The run after its pending resume was sent. */
export function runAfterResume(run: Readonly<ResumeRun>, nowMs: number): ResumeRun {
  return {
    ...run,
    consecutiveCount: run.consecutiveCount + 1,
    resumedAtMs: [...run.resumedAtMs, nowMs].filter((at) => nowMs - at < 60 * 60 * 1000),
    pending: null,
  };
}

/** The run after its pending resume was dropped: by a person, by a new turn, or because it could not be sent. */
export function runAfterCancel(run: Readonly<ResumeRun>): ResumeRun {
  return { ...run, pending: null };
}

/** The run after a turn ended with an answer: the failures are over, and only the hourly count is kept. */
export function runAfterAnswer(run: Readonly<ResumeRun>): ResumeRun {
  return { ...IDLE_RUN, resumedAtMs: run.resumedAtMs };
}

/** What a display shows for a run. */
export function phaseOfRun(run: Readonly<ResumeRun>): ResumePhase {
  if (run.pending !== null) {
    return 'waiting';
  }

  return (run.gaveUpLabel === null ? 'idle' : 'gave_up');
}

/** The status published for a run, as the session's status file holds it. */
export function statusOfRun(
  run: Readonly<ResumeRun>,
  sessionId: string,
  agentId: string,
  nowMs: number,
  settings: Readonly<ResumeSettings>,
): ResumeSessionStatus {
  const phase = phaseOfRun(run);
  const hasStreak = phase !== 'idle' && run.streakStartedAtMs !== null;

  return {
    session_id: sessionId,
    agent_id: agentId,
    updated_at: new Date(nowMs).toISOString(),
    phase,
    label: run.pending?.label ?? run.gaveUpLabel,
    due_at: (run.pending === null ? null : new Date(run.pending.dueAtMs).toISOString()),
    attempt: run.consecutiveCount + 1,
    max_consecutive: settings.maxConsecutive,
    streak_started_at: (hasStreak ? new Date(run.streakStartedAtMs ?? nowMs).toISOString() : null),
  };
}

/** Returns a time the file holds in milliseconds, or null when it holds none. */
function timeOfStatus(value: string | null | undefined): number | null {
  const timeMs = (typeof value === 'string' ? Date.parse(value) : Number.NaN);

  return (Number.isNaN(timeMs) ? null : timeMs);
}

/**
 * Rebuilds a run from the status file a supervisor wrote before it stopped, so
 * a waiting resume outlives a restart. Only a waiting or given-up status has a
 * run worth rebuilding. The times of the past hour's resumes are not in the
 * file, so the hourly limit starts over.
 *
 * @returns The run, or undefined when the status holds nothing to carry on with.
 */
export function runOfStatus(status: Readonly<Partial<ResumeSessionStatus>>): ResumeRun | undefined {
  const label = (typeof status.label === 'string' && status.label !== '' ? status.label : null);
  const attempt = (typeof status.attempt === 'number' && Number.isInteger(status.attempt) ? status.attempt : 1);
  const run: ResumeRun = {
    ...IDLE_RUN,
    consecutiveCount: Math.max(0, attempt - 1),
    streakStartedAtMs: timeOfStatus(status.streak_started_at),
  };
  if (label === null) {
    return undefined;
  }

  if (status.phase === 'waiting') {
    const dueAtMs = timeOfStatus(status.due_at);

    return (dueAtMs === null ? undefined : { ...run, pending: { label, dueAtMs } });
  }

  return (status.phase === 'gave_up' ? { ...run, gaveUpLabel: label } : undefined);
}
