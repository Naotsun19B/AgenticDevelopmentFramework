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

  /** How the latest attempt went; `not_fetched` while the daemon has not asked the source yet. */
  status: 'available' | 'unavailable' | 'error' | 'not_fetched';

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

/** One provider's service status, as its status page and local detection read it. */
export interface ProviderStatusView {
  /** The usage source the status belongs to, such as `claude` or `codex`. */
  sourceId: string;

  /** The display state, such as `operational`, `suspected_issue` or `major_outage`. */
  state: string;

  /** The state in words, such as `Partial Outage`. */
  stateLabel: string;

  /** Whether the state means something is wrong, so the row names it. */
  isTrouble: boolean;

  /** How long the state has lasted, such as `1h 12m`; null when the state is not timed. */
  elapsedText: string | null;

  /** The details in markdown: the official incidents, local observations and when the page was read. */
  markdown: string;

  /** The status page a person opens. */
  statusPageUrl: string;
}

/** The choices the user makes in Settings > Plugins > Provider status. */
export interface ProviderStatusSettings {
  /** Whether Claude's Fable weekly window joins the row's summary. */
  showClaudeFableWeekly: boolean;
}

/** The settings used when the user has made no choice. */
export const DEFAULT_SETTINGS: ProviderStatusSettings = { showClaudeFableWeekly: false };

/** What the row, its popover and the settings screen show. */
export interface ProviderStatusSnapshot {
  /** Every usage report the daemon has, in the daemon's order. */
  reports: UsageReportView[];

  /** The service status of each connected provider whose status page is defined. */
  statuses: ProviderStatusView[];

  /** The user's choices. */
  settings: ProviderStatusSettings;

  /** When the reports were last read from the daemon, as an ISO time; null before the first read. */
  fetchedAt: string | null;

  /** Why the last read of the reports failed; null when it succeeded. */
  error: string | null;
}

/** The settings as they cross the wire. */
const SETTINGS_SCHEMA = z.object({
  showClaudeFableWeekly: z.boolean(),
});

/**
 * Streams the providers' usage and status: the latest snapshot when the client
 * subscribes, then again whenever a reading, a state or a setting changes.
 */
export const providerStatusWatch = defineSubscription({
  name: 'provider-status.watch',
  input: z.object({}),
  event: z.custom<ProviderStatusSnapshot>((value) => typeof value === 'object' && value !== null),
});

/** Reads every usage source past the daemon's cache and every watched status page again. */
export const providerStatusRefresh = defineRpc({
  name: 'provider-status.refresh',
  input: z.object({}),
  output: z.object({
    isRefreshed: z.boolean(),
    reason: z.string().nullable(),
  }),
});

/** Saves the user's choices; answers the settings as saved. */
export const providerStatusSaveSettings = defineRpc({
  name: 'provider-status.save-settings',
  input: SETTINGS_SCHEMA,
  output: z.object({
    isSaved: z.boolean(),
    reason: z.string().nullable(),
    settings: SETTINGS_SCHEMA,
  }),
});
