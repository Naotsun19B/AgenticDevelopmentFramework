// What the band says about rate-limit usage, read from the cache files the
// ai-usage-status VS Code extension shares, and the rules for refreshing the
// Claude cache when nothing else does. Pure functions; the hook module does
// the reading, writing and fetching.

/** The folder of the shared caches, relative to the framework's user data area. */
export const USAGE_CACHE_DIRECTORY = 'state/usage';

/** The shared Claude cache, in that folder. */
export const CLAUDE_CACHE_FILE = 'claude.json';

/** The shared Codex cache, in that folder. */
export const CODEX_CACHE_FILE = 'codex.json';

/** The statusLine command's cache in the user's `.claude` directory, used when the shared Claude cache is empty. */
export const STATUSLINE_CACHE_FILE = 'statusline_cache.json';

/** The endpoint `/usage` reads. */
export const USAGE_ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';

/** Readings older than this are drawn dim and marked stale. */
const STALE_AFTER_MS = 30 * 60 * 1000;

/** A claim older than this belongs to a fetcher that died; the next one may go. */
const CLAIM_TIMEOUT_MS = 60_000;

/** How long to stay away after a failure that gave no Retry-After. */
const DEFAULT_BACKOFF_MS = 300_000;

/** One rate-limit window. */
export interface UsageWindow {
  /** `5h`, `7d`, ... */
  label: string;

  /** Share used, 0 to 100. */
  percent: number;

  /** When the window resets, in epoch seconds. */
  resetsAt?: number;
}

/** The shared cache file's shape, as the VS Code extension writes it. */
export interface UsageCache {
  /** The windows of the last successful fetch. */
  windows?: UsageWindow[];

  /** When that fetch succeeded, in epoch milliseconds. */
  fetchedAt?: number;

  /** When a fetcher announced it is fetching, in epoch milliseconds. */
  claimedAt?: number;

  /** Until when nobody should fetch, in epoch milliseconds. */
  blockedUntil?: number;

  /** Why the last fetch failed. */
  error?: string;

  /** Whatever else the extension keeps (the plan name); carried through untouched. */
  [key: string]: unknown;
}

/** One provider's reading as the band draws it. */
export interface UsageReading {
  /** Short name drawn before the windows: `` for Claude, `cx` for Codex. */
  prefix: string;

  /** The windows, shortest first. */
  windows: readonly UsageWindow[];

  /** True when the reading is older than the stale threshold. */
  isStale: boolean;
}

/** Converts an epoch-seconds number or an ISO string to epoch seconds. */
function toEpochSeconds(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Date.parse(value);

    return (Number.isNaN(parsed) ? undefined : Math.round(parsed / 1000));
  }

  return undefined;
}

/** Parses a shared cache file; anything unreadable is an empty cache. */
export function parseUsageCache(text: string | undefined): UsageCache {
  if (text === undefined) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(text);

    return (typeof parsed === 'object' && parsed !== null ? parsed as UsageCache : {});
  } catch {
    return {};
  }
}

/** Reads the windows out of a usage endpoint response, or undefined when it has none. */
export function parseUsageResponse(text: string): UsageWindow[] | undefined {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }

  const pick = (block: unknown, label: string): UsageWindow | undefined => {
    const record = block as { utilization?: unknown; resets_at?: unknown } | null | undefined;
    if (record === null || record === undefined || typeof record.utilization !== 'number') {
      return undefined;
    }

    return { label, percent: record.utilization, resetsAt: toEpochSeconds(record.resets_at) };
  };
  const windows = [pick(payload.five_hour, '5h'), pick(payload.seven_day, '7d')]
    .filter((window): window is UsageWindow => window !== undefined);

  return (windows.length === 0 ? undefined : windows);
}

/** Reads the statusLine cache's windows, the fallback for Claude. */
export function parseStatuslineCache(text: string | undefined): UsageWindow[] {
  const cache = parseUsageCache(text);
  const pick = (block: unknown, label: string): UsageWindow | undefined => {
    const record = block as { used_percentage?: unknown; resets_at?: unknown } | null | undefined;
    if (record === null || record === undefined || typeof record.used_percentage !== 'number') {
      return undefined;
    }

    return { label, percent: record.used_percentage, resetsAt: toEpochSeconds(record.resets_at) };
  };

  return [pick(cache.five_hour, '5h'), pick(cache.seven_day, '7d')]
    .filter((window): window is UsageWindow => window !== undefined);
}

/** Builds the reading for one provider from its cache. */
export function readingOf(
  prefix: string,
  cache: UsageCache,
  fallback: readonly UsageWindow[],
  nowMs: number,
): UsageReading | undefined {
  const hasCache = (cache.windows !== undefined && cache.windows.length > 0 && cache.fetchedAt !== undefined);
  if (hasCache) {
    return {
      prefix,
      windows: cache.windows ?? [],
      isStale: nowMs - (cache.fetchedAt ?? 0) > STALE_AFTER_MS,
    };
  }

  // The statusLine cache carries no fetch time, so its age is unknown: drawn as stale.
  return (fallback.length === 0 ? undefined : { prefix, windows: fallback, isStale: true });
}

/**
 * Decides whether this session should fetch now: the cache is older than the
 * interval, nobody else is fetching, and the endpoint has not asked to wait.
 */
export function shouldFetch(cache: UsageCache, nowMs: number, intervalMs: number): boolean {
  if (cache.blockedUntil !== undefined && cache.blockedUntil > nowMs) {
    return false;
  }

  if (cache.fetchedAt !== undefined && nowMs - cache.fetchedAt < intervalMs) {
    return false;
  }

  return !(cache.claimedAt !== undefined && nowMs - cache.claimedAt < CLAIM_TIMEOUT_MS);
}

/** The cache with this session's claim on the next fetch. */
export function withClaim(cache: UsageCache, nowMs: number): UsageCache {
  return { ...cache, claimedAt: nowMs };
}

/**
 * The cache after a fetch: the new windows, or a back-off and the reason.
 *
 * A 429 waits as long as its Retry-After says; any other failure five minutes.
 */
export function withFetchResult(
  cache: UsageCache,
  nowMs: number,
  outcome: { windows: UsageWindow[] } | { error: string; retryAfterSeconds?: number },
): UsageCache {
  const { claimedAt: _claimedAt, ...rest } = cache;

  if ('windows' in outcome) {
    const { blockedUntil: _blockedUntil, error: _error, ...clean } = rest;

    return { ...clean, windows: outcome.windows, fetchedAt: nowMs };
  }

  const backoffMs = (outcome.retryAfterSeconds === undefined ? DEFAULT_BACKOFF_MS : outcome.retryAfterSeconds * 1000);

  return { ...rest, blockedUntil: nowMs + backoffMs, error: outcome.error };
}

/**
 * The colour of a usage share, the same formula as statusline.py and the
 * VS Code extension: green to yellow below half, yellow to red above.
 */
export function usageColor(percent: number): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const red = (clamped < 50 ? Math.floor(clamped * 5.1) : 255);
  const green = (clamped < 50 ? 200 : Math.max(Math.floor(200 - (clamped - 50) * 4), 0));
  const blue = (clamped < 50 ? 80 : 60);
  const hex = (value: number): string => value.toString(16).padStart(2, '0');

  return `#${hex(red)}${hex(green)}${hex(blue)}`;
}

/** Formats a reset time: the clock time for a 5-hour window, the date for longer ones. */
export function formatReset(window: UsageWindow): string {
  if (window.resetsAt === undefined) {
    return '';
  }

  const resetDate = new Date(window.resetsAt * 1000);
  if (window.label === '5h') {
    const hours = String(resetDate.getHours()).padStart(2, '0');
    const minutes = String(resetDate.getMinutes()).padStart(2, '0');

    return `→${hours}:${minutes}`;
  }

  return `→${resetDate.getMonth() + 1}/${resetDate.getDate()}`;
}
