import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** How a source rates a window or balance; `default` leaves the rating to the share used. */
export type UsageTone = 'default' | 'ok' | 'warning' | 'danger';

/** One quota window of a report, as the daemon's usage sources describe it. */
export interface UsageWindowReading {
  /** The window's ID within its source, such as `five_hour` or `weekly`. */
  id: string;

  /** The window's full name, such as `Session` or `Weekly`. */
  label: string;

  /** A few characters naming the window where space is tight, such as `5h`; empty shows the percent alone. */
  shortLabel?: string;

  /** Whether the source puts the window in the summary row by default. */
  summary?: boolean;

  /** The share used, from 0 to 100, when the source knows it. */
  usedPct?: number | null;

  /** The share left, from 0 to 100, when the source reports that instead. */
  remainingPct?: number | null;

  /** When the window starts over, as an ISO time. */
  resetsAt?: string | null;

  /** The source's own rating of the window. */
  tone?: UsageTone;
}

/** One balance of a report, such as prepaid credits. */
export interface UsageBalanceReading {
  /** The balance's ID within its source. */
  id: string;

  /** The balance's name. */
  label: string;

  /** The amount used, when known. */
  used?: number | null;

  /** The amount left, when known. */
  remaining?: number | null;

  /** The amount granted, when known. */
  limit?: number | null;

  /** What the amounts count. */
  unit: 'usd' | 'credits' | 'requests' | 'tokens';

  /** The source's own rating of the balance. */
  tone?: UsageTone;
}

/** One free-form line of a report, such as the plan's renewal date. */
export interface UsageDetailReading {
  /** The line's ID within its source. */
  id: string;

  /** The line's name. */
  label: string;

  /** The line's value, already worded by the source. */
  value: string;

  /** The source's own rating of the line. */
  tone?: UsageTone;
}

/** One account's report from one usage source, flattened for the client. */
export interface UsageReportView {
  /** The report's ID, stable across refreshes. */
  id: string;

  /** The usage source that wrote it, such as `claude` or a plugin's source. */
  sourceId: string;

  /** The source's display name, such as `Claude`. */
  sourceLabel: string;

  /** The account the report covers, when the source names one. */
  accountLabel: string | null;

  /** The source's SVG icon, or null to draw a gauge. */
  icon: string | null;

  /** Whether the report shows until the user turns it off; a source may start a report hidden. */
  isDefaultEnabled: boolean;

  /** How the latest attempt went. */
  status: 'available' | 'unavailable' | 'error';

  /** Why the latest attempt gave no readings, in words; null when it gave some. */
  problem: string | null;

  /** The plan's name, from the latest successful reading. */
  planLabel: string | null;

  /** The windows of the latest successful reading; empty when there has been none. */
  windows: UsageWindowReading[];

  /** The balances of the latest successful reading. */
  balances: UsageBalanceReading[];

  /** The free-form lines of the latest successful reading. */
  details: UsageDetailReading[];

  /** When the latest successful reading was taken, as an ISO time. */
  successfulAt: string | null;

  /** Whether the readings are kept from before a failed attempt. */
  isRetained: boolean;
}

/** What the row and its popover show. */
export interface UsageView {
  /** Every report the daemon has, in the daemon's order. */
  reports: UsageReportView[];

  /** When the list was last read from the daemon, as an ISO time; null before the first read. */
  fetchedAt: string | null;

  /** Why the last read from the daemon failed; null when it succeeded. */
  error: string | null;
}

/**
 * Streams the daemon's usage reports: the latest list when the client subscribes,
 * then again on each read while any client stays subscribed.
 */
export const usageWatch = defineSubscription({
  name: 'usage-status.watch',
  input: z.object({}),
  event: z.custom<UsageView>((value) => typeof value === 'object' && value !== null),
});

/** Asks every usage source for a fresh reading, past the daemon's cache, as the Usage modal's Refresh does. */
export const usageRefresh = defineRpc({
  name: 'usage-status.refresh',
  input: z.object({}),
  output: z.object({
    isRefreshed: z.boolean(),
    reason: z.string().nullable(),
  }),
});
