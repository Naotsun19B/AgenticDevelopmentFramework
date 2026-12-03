// Whether an agent's provider has used up a quota window, and when the work
// can go on: read from the usage the development environment reports for the
// agent. Pure functions; whoever runs the resume reads the usage.

/** One quota window of the usage reported for an agent. */
export interface UsageWindowReading {
  /** The window's ID within its source, such as a five-hour or a weekly window. */
  id: string;

  /** The window's name, when the source gives one. */
  label?: string;

  /** The share used, from 0 to 100, when the source knows it. */
  usedPct?: number | null;

  /** The share left, from 0 to 100, when the source reports that instead. */
  remainingPct?: number | null;

  /** When the window starts over, as an ISO time. */
  resetsAt?: string | null;
}

/** What the usage says about a failed turn. */
export type UsageLimitState =
  | {
    /** No window is used up. */
    kind: 'clear';
  }
  | {
    /** A window is used up and starts over later. */
    kind: 'exhausted';

    /** When the work can go on: the latest reset of the used-up windows plus the margin, in milliseconds. */
    resumeAtMs: number;
  }
  | {
    /** A window is used up, but no used-up window names a reset still to come: the reading may be old. */
    kind: 'exhausted-without-reset';
  };

/** Whether a window is used up. */
export function isWindowExhausted(usageWindow: Readonly<UsageWindowReading>): boolean {
  const usedPct = usageWindow.usedPct;
  const remainingPct = usageWindow.remainingPct;
  const isUsedUp = typeof usedPct === 'number' && Number.isFinite(usedPct) && usedPct >= 100;
  const isNoneLeft = typeof remainingPct === 'number' && Number.isFinite(remainingPct) && remainingPct <= 0;

  return isUsedUp || isNoneLeft;
}

/**
 * Reads the windows for a used-up quota. The work can go on once every
 * used-up window has started over, so the latest of their resets counts.
 */
export function usageLimitStateOf(
  windows: readonly Readonly<UsageWindowReading>[],
  nowMs: number,
  marginMs: number,
): UsageLimitState {
  const exhaustedWindows = windows.filter(isWindowExhausted);
  if (exhaustedWindows.length === 0) {
    return { kind: 'clear' };
  }

  const upcomingResetsMs = exhaustedWindows
    .map((usageWindow) => (typeof usageWindow.resetsAt === 'string' ? Date.parse(usageWindow.resetsAt) : Number.NaN))
    .filter((resetMs) => Number.isFinite(resetMs) && resetMs > nowMs);
  if (upcomingResetsMs.length === 0) {
    return { kind: 'exhausted-without-reset' };
  }

  return { kind: 'exhausted', resumeAtMs: Math.max(...upcomingResetsMs) + marginMs };
}
