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

  const delayMs = delayForAttempt(run.consecutiveCount, settings.delaysSeconds);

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
  nowMs: number,
  settings: Readonly<ResumeSettings>,
): ResumeSessionStatus {
  const phase = phaseOfRun(run);
  const hasStreak = phase !== 'idle' && run.streakStartedAtMs !== null;

  return {
    session_id: sessionId,
    updated_at: new Date(nowMs).toISOString(),
    phase,
    label: run.pending?.label ?? run.gaveUpLabel,
    due_at: (run.pending === null ? null : new Date(run.pending.dueAtMs).toISOString()),
    attempt: run.consecutiveCount + 1,
    max_consecutive: settings.maxConsecutive,
    streak_started_at: (hasStreak ? new Date(run.streakStartedAtMs ?? nowMs).toISOString() : null),
  };
}
