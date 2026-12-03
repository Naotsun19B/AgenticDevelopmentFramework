// When a turn that died on an API error is worth resuming, how long to wait,
// and what to say. Pure functions; whoever runs the resume owns timers and state.

/** Whether a failure is resumed, and the short label shown and sent for it. */
export interface FailureVerdict {
  /** True for transient failures that a later request is likely to get past. */
  shouldResume: boolean;

  /** A short name of the failure for notices, the history and the resume prompt. */
  label: string;
}

/** Transient-looking details of an `unknown` error: a stalled stream or a dropped connection. */
const TRANSIENT_DETAILS = /stall|idle timeout|ECONNREFUSED|ECONNRESET/i;

/** Details that name an overload whatever the error word. */
const OVERLOAD_DETAILS = /\b529\b|overload/i;

/**
 * Classifies a failure by the word the agent reports for it and its details.
 *
 * Overloads, server errors and transport drops are resumed. A usage limit is
 * left to the agent's own handling of it, and everything about the account, the
 * request or the model is left alone because a retry cannot fix it.
 */
export function classifyFailure(error: string, details: string | undefined): FailureVerdict {
  const detailText = details ?? '';

  if (error === 'overloaded' || OVERLOAD_DETAILS.test(detailText)) {
    return { shouldResume: true, label: 'overloaded' };
  }

  if (error === 'server_error') {
    return { shouldResume: true, label: 'server_error' };
  }

  if (error === 'unknown' && TRANSIENT_DETAILS.test(detailText)) {
    return { shouldResume: true, label: 'connection' };
  }

  return { shouldResume: false, label: error };
}

/**
 * Picks the wait before the next resume from how many resumes ran in a row,
 * holding at the last delay once the list runs out.
 */
export function delayForAttempt(consecutiveCount: number, delaysSeconds: readonly number[]): number {
  const index = Math.min(consecutiveCount, delaysSeconds.length - 1);

  return (delaysSeconds[index] ?? 60) * 1000;
}

/** Counts the resumes that started within the hour before `nowMs`. */
export function resumesInLastHour(resumedAtMs: readonly number[], nowMs: number): number {
  return resumedAtMs.filter((at) => nowMs - at < 60 * 60 * 1000).length;
}

/**
 * The prompt that resumes the work.
 *
 * It says what happened and what to do, because a bare "continue" was
 * answered with "No response requested." every time it was injected.
 */
export function resumePrompt(label: string): string {
  return [
    `[auto-resume] 直前のターンは API エラー（${label}）で中断しました。`,
    '中断前に進めていた作業を、最後に完了した手順の次から再開してください。',
    '完了済みの手順（コミット・ビルド・ファイル編集）は繰り返さず、必要なら現状を確認してから続けてください。',
  ].join('\n');
}

/** Parses the comma-separated delay setting, falling back when nothing valid is left. */
export function parseDelays(value: string, fallback: readonly number[]): number[] {
  const delays = value
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((seconds) => Number.isFinite(seconds) && seconds > 0);

  return (delays.length === 0 ? [...fallback] : delays);
}
