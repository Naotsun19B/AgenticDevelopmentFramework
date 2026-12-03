// The report a harness leaves when a turn dies on an API error, for whoever
// resumes the work: a display outside the harness only learns that a turn
// failed, in free text, while the harness's own hook is told the failure by name.
//
// The pack's scripts/report_failure.py writes the file from the harness's hook;
// this module reads it. Pure shapes and text only.
// Keep this file free of imports: it is copied into each part that uses it.

/**
 * Where the reports live, relative to the framework's user data area: one
 * `<session id>.json` each, the newest failure of that session.
 */
export const FAILURE_REPORT_DIRECTORY = 'state/auto-resume/failures';

/**
 * How far apart the report and the end of the failed turn may be and still
 * belong together. An older report is an earlier failure of the same session.
 */
export const FAILURE_PAIRING_WINDOW_MS = 30_000;

/** One failed turn as the harness reported it. */
export interface FailureReport {
  /** The agent session the turn belonged to. */
  session_id: string;

  /** When the harness reported the failure, as an ISO time. */
  reported_at: string;

  /** The harness's word for the failure, such as `overloaded` or `server_error`. */
  error: string;

  /** The harness's details of the failure; null when it gave none. */
  details: string | null;

  /** The harness's own error line; null when it gave none. Never the agent's words. */
  message: string | null;
}

/** Returns a value as a text, or null when it is not one. */
function textOrNull(value: unknown): string | null {
  return (typeof value === 'string' && value !== '' ? value : null);
}

/**
 * Reads a file's text as the report it holds, or undefined when it is not one:
 * a report without its session, its time or its word is of no use to a reader.
 */
export function parseFailureReport(fileText: string): FailureReport | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    return undefined;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }

  const fields = parsed as Record<string, unknown>;
  const sessionId = textOrNull(fields.session_id);
  const reportedAt = textOrNull(fields.reported_at);
  const error = textOrNull(fields.error);
  if (sessionId === null || reportedAt === null || error === null || Number.isNaN(Date.parse(reportedAt))) {
    return undefined;
  }

  return {
    session_id: sessionId,
    reported_at: reportedAt,
    error,
    details: textOrNull(fields.details),
    message: textOrNull(fields.message),
  };
}

/** Whether a report belongs to the turn that ended at the given time. */
export function isReportOfTurn(
  report: Readonly<FailureReport>,
  turnEndedAtMs: number,
  windowMs: number = FAILURE_PAIRING_WINDOW_MS,
): boolean {
  return Math.abs(Date.parse(report.reported_at) - turnEndedAtMs) <= windowMs;
}

/** Everything the harness said about a failure besides its word, as one text for the classification. */
export function failureDetailsOf(report: Readonly<FailureReport>): string | undefined {
  const parts = [report.details, report.message].filter((part): part is string => part !== null);

  return (parts.length === 0 ? undefined : parts.join('\n'));
}
