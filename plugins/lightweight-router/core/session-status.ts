// The session's latest status lines, published as one small file per session for
// displays that are not part of the agent's own screen: one reads these files and
// shows each agent's latest routing and turn-ending verdicts.
//
// Whoever judges the turns writes the file; displays only read it. Files of
// sessions long gone are removed by this pack's scripts/prune_sessions.py.
// Keep this file free of imports: it is copied into each part that uses it.

/**
 * Where the files live, relative to the framework's user data area: one
 * `<session id>.json` each.
 */
export const SESSION_STATUS_DIRECTORY = 'state/lightweight-router/sessions';

/** How long a file may go unwritten before the pack's script removes it. */
export const STALE_STATUS_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** One published status line and when it was shown. */
export interface StatusLine {
  /** The status line exactly as the status bar shows it. */
  line: string;

  /** When it was shown, as an ISO time. */
  at: string;
}

/** The routing classifier's latest verdict. */
export interface RouteStatus extends StatusLine {
  /** The recommended route's short name, such as `primary` or `source-explorer`. */
  route: string;

  /** The classifier's confidence, or null when it fell back. */
  confidence: number | null;
}

/** The turn-ending guard's latest verdict. */
export interface GuardStatus extends StatusLine {
  /** What the guard blocked the stop for, or null when it let the turn end. */
  block: string | null;

  /** `model` when the classifier decided, `regex` when the regexes did. */
  source: string;
}

/** What one session's file holds. */
export interface SessionStatus {
  /** The agent session the file belongs to. */
  session_id: string;

  /** When the file was last written, as an ISO time. */
  updated_at: string;

  /** The idle line: the mode, whether the guard is on, and the provider. */
  idle?: StatusLine;

  /** The latest routing verdict, absent until the first one. */
  route?: RouteStatus;

  /** The latest turn-ending verdict, absent until the first one. */
  guard?: GuardStatus;
}

/** A session's status with one part replaced. */
export function withStatusPart(
  status: Readonly<SessionStatus>,
  part: Partial<Pick<SessionStatus, 'idle' | 'route' | 'guard'>>,
  at: string,
): SessionStatus {
  return { ...status, ...part, updated_at: at };
}

/** The file's text. */
export function serializeSessionStatus(status: Readonly<SessionStatus>): string {
  return `${JSON.stringify(status, null, 2)}\n`;
}

/**
 * Reads a file's text as the status it holds, or undefined when it is not one.
 *
 * Every field may be missing: a reader must cope with a file an older writer left.
 */
export function parseSessionStatus(fileText: string): Partial<SessionStatus> | undefined {
  try {
    const parsed: unknown = JSON.parse(fileText);

    return (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined);
  } catch {
    return undefined;
  }
}
