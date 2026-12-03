// The per-session status file a resume is published in, for displays that are
// not part of the agent's own screen: one reads it to show a pending resume and
// to notify once per run of failures. Pure shapes and text only.
//
// Whoever runs the resume writes the file; displays only read it. Files of
// sessions long gone are removed by this pack's scripts/prune_sessions.py.
// Keep this file free of imports: it is copied into each part that uses it.

/**
 * Where the files live, relative to the framework's user data area: one
 * `<session id>.json` each.
 */
export const SESSION_STATUS_DIRECTORY = 'state/auto-resume/sessions';

/** What the session's resume is doing. */
export type ResumePhase = 'idle' | 'waiting' | 'gave_up';

/** One session's published resume status. */
export interface ResumeSessionStatus {
  /** The agent session the file belongs to. */
  session_id: string;

  /**
   * The agent of the development environment the session runs in, so a
   * restarted supervisor finds whom to resume. Files of older writers lack it.
   */
  agent_id: string;

  /** When the file was last written, as an ISO time. */
  updated_at: string;

  /** Idle, waiting for a scheduled resume, or given up at a limit. */
  phase: ResumePhase;

  /** The failure's label, such as `overloaded` or `usage_limit`; null when idle. */
  label: string | null;

  /** When the waiting resume fires, as an ISO time; null unless waiting. */
  due_at: string | null;

  /** Which resume in a row the waiting one is, from 1. */
  attempt: number;

  /** Most resumes in a row before giving up. */
  max_consecutive: number;

  /**
   * When the current run of failures began, as an ISO time; null when idle. The
   * same value for every resume of one run, so a reader can notify once per run.
   */
  streak_started_at: string | null;
}

/** Writes a status as the file's text. */
export function serializeResumeStatus(status: ResumeSessionStatus): string {
  return `${JSON.stringify(status, null, 2)}\n`;
}

/**
 * Reads a file's text as the status it holds, or undefined when it is not one.
 *
 * Every field may be missing: a reader must cope with a file an older writer left.
 */
export function parseResumeStatus(fileText: string): Partial<ResumeSessionStatus> | undefined {
  try {
    const parsed: unknown = JSON.parse(fileText);

    return (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined);
  } catch {
    return undefined;
  }
}
