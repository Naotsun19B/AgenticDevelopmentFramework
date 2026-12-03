// When a turn that died on an API error is worth resuming, how long to wait,
// and what to say. Pure functions; whoever runs the resume owns timers and state.

import type { FailureWords, TransientFailureRule } from './provider-profile';
import type { UsageLimitState } from './usage-limit';

/** The label of a failure that waits for a used-up quota to start over. */
export const USAGE_LIMIT_LABEL = 'usage_limit';

/** Whether a failure is resumed, and the short label shown and sent for it. */
export interface FailureVerdict {
  /** True for failures that a later request is likely to get past. */
  shouldResume: boolean;

  /** A short name of the failure for notices, the history and the resume prompt. */
  label: string;

  /**
   * When the resume is due, in milliseconds since the epoch, for a failure that
   * waits for a used-up quota. Left out for a failure that waits the configured delays.
   */
  dueAtMs?: number;
}

/** What the harness reported about a failed turn. */
export interface ReportedFailure {
  /** The harness's word for the failure. */
  error: string;

  /** Everything else the harness said about it, as one text; undefined when it said nothing. */
  details: string | undefined;
}

/** Whether a text matches a regular expression given as a text; one that is not a valid expression never matches. */
function matchesPattern(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch {
    return false;
  }
}

/** Whether a rule of the provider's profile matches the report. */
function matchesRule(rule: Readonly<TransientFailureRule>, report: Readonly<ReportedFailure>): boolean {
  const isErrorMatched = rule.errors === undefined || rule.errors.includes(report.error);
  const detailText = report.details ?? '';
  const areDetailsMatched = (
    rule.details === undefined ||
    rule.details.some((pattern) => matchesPattern(detailText, pattern))
  );

  return isErrorMatched && areDetailsMatched;
}

/** Returns the transient failure the report names, or undefined when it names none. */
function transientRuleOf(
  words: Readonly<FailureWords>,
  report: Readonly<ReportedFailure>,
): TransientFailureRule | undefined {
  return words.transient.find((rule) => matchesRule(rule, report));
}

/**
 * Whether the usage must be read to classify the failure: when the harness
 * reported none, or named a usage limit that may be a short rate limit.
 */
export function needsUsageReading(
  words: Readonly<FailureWords>,
  report: Readonly<ReportedFailure> | undefined,
): boolean {
  if (report === undefined) {
    return true;
  }

  return transientRuleOf(words, report) === undefined && words.usageLimitErrors.includes(report.error);
}

/**
 * Classifies a failure by the harness's report of it, read with the provider's
 * words, and by the provider's usage at the time.
 *
 * Failures the words call transient are resumed after the configured waits. A
 * used-up quota with a reset to come is resumed at the reset, reported or not.
 * A word for a usage limit with no used-up quota is a short rate limit, resumed
 * after the waits. Without a reading of the usage, such a word is left alone,
 * as is everything a retry cannot fix.
 *
 * @param words - How the provider's reports are read.
 * @param report - The harness's report, or undefined when none came.
 * @param usage - What the usage says, or undefined when it could not be read or is not to be used.
 */
export function classifyFailure(
  words: Readonly<FailureWords>,
  report: Readonly<ReportedFailure> | undefined,
  usage: Readonly<UsageLimitState> | undefined,
): FailureVerdict {
  if (report !== undefined) {
    const transientRule = transientRuleOf(words, report);
    if (transientRule !== undefined) {
      return { shouldResume: true, label: transientRule.label };
    }

    if (!words.usageLimitErrors.includes(report.error)) {
      return { shouldResume: false, label: report.error };
    }
  }

  if (usage?.kind === 'exhausted') {
    return { shouldResume: true, label: USAGE_LIMIT_LABEL, dueAtMs: usage.resumeAtMs };
  }

  if (usage?.kind === 'exhausted-without-reset') {
    return { shouldResume: true, label: report?.error ?? USAGE_LIMIT_LABEL };
  }

  if (report !== undefined && usage?.kind === 'clear') {
    return { shouldResume: true, label: report.error };
  }

  return { shouldResume: false, label: report?.error ?? 'unreported' };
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
  const cause = (
    label === USAGE_LIMIT_LABEL ?
      '[auto-resume] 直前のターンは利用上限で中断しました。上限のリセット後に再開しています。' :
      `[auto-resume] 直前のターンは API エラー（${label}）で中断しました。`
  );

  return [
    cause,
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
