// The summary the row shows and the words the popover uses, ported from Paseo's
// own Usage row with its defaults: percents read as the share used, each source's
// summary windows are pinned, and reports are ordered by source, then account.
// The app keeps the user's own pins and order on each device, out of a plugin's
// reach, so those defaults are what this row follows.

import type { UsageReportView, UsageTone, UsageWindowReading } from '../shared/contracts';

/** One summary window of one account, as the row shows it. */
export interface PinnedUsageWindow {
  /** The report and window IDs, unique within the row. */
  key: string;

  /** The window's short name (`5h`), empty for none, or its label when the source sends none. */
  shortLabel: string;

  /** The bare period (`5h`, `wk`, `mo`) shown when the short names do not fit. */
  compactLabel: string;

  /** The share used, from 0 to 100. */
  percent: number;

  /** The share used as the row writes it, such as `31%`. */
  percentText: string;

  /** The window's rating, which colours its meter. */
  tone: UsageTone;
}

/** One account's summary windows, under its source's icon. */
export interface PinnedUsageSource {
  /** The report ID. */
  key: string;

  /** The source's SVG icon, or null to draw a gauge. */
  icon: string | null;

  /** Whether the latest attempt failed, so the readings are kept from before it. */
  hasError: boolean;

  /** The windows shown, in the report's order. */
  windows: PinnedUsageWindow[];
}

/** How much of each window the one-line summary has room for. */
export type PinnedUsageLayout = 'meters' | 'labels' | 'compact' | 'percents';

/** The narrowest meter; one narrower reads as noise rather than a share. */
export const MIN_METER_WIDTH = 16;

/** The space between a meter and its text. */
export const METER_GAP = 4;

/** A short label made of a count and a unit, such as `5h` or `30d`. */
const DURATION_TOKEN_PATTERN = /^\d+[smhd]$/i;

/** Milliseconds in a minute, an hour and a day. */
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The share used of a window, from whichever share its source reports. */
export function usedPercentOf(usageWindow: UsageWindowReading): number | null {
  if (usageWindow.usedPct !== undefined && usageWindow.usedPct !== null) {
    return usageWindow.usedPct;
  }

  if (usageWindow.remainingPct !== undefined && usageWindow.remainingPct !== null) {
    return 100 - usageWindow.remainingPct;
  }

  return null;
}

/** The source's rating of a window, or one from how much of it is used: past 90% danger, from 70% warning. */
export function windowToneOf(usageWindow: UsageWindowReading): UsageTone {
  if (usageWindow.tone !== undefined) {
    return usageWindow.tone;
  }

  const usedPercent = usedPercentOf(usageWindow);
  if (usedPercent === null) {
    return 'default';
  }

  if (usedPercent > 90) {
    return 'danger';
  }

  return (usedPercent >= 70 ? 'warning' : 'default');
}

/** A share held between 0 and 100. */
export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** A share as the device's locale writes a whole percent, such as `31%`. */
export function formatPercent(value: number): string {
  const formatter = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 });
  return formatter.format(clampPercent(value) / 100);
}

/** The source, with the account when the report names one: `Claude (work)`. */
export function accountNameOf(report: UsageReportView): string {
  return (report.accountLabel === null ? report.sourceLabel : `${report.sourceLabel} (${report.accountLabel})`);
}

/** A bare period from a word of a short label, or null when the word is not one. */
function normalizePeriodToken(token: string): string | null {
  const lowered = token.toLowerCase();
  if (lowered === 'wk' || lowered === 'weekly') {
    return 'wk';
  }

  if (lowered === 'mo' || lowered === 'monthly') {
    return 'mo';
  }

  return (DURATION_TOKEN_PATTERN.test(token) ? lowered : null);
}

/**
 * The bare period of a short label (`5h`, `wk`, `mo`), so a tight row keeps the
 * shorthands instead of dropping every label when one window is scoped.
 */
function compactShortLabel(shortLabel: string): string {
  const trimmed = shortLabel.trim();
  if (trimmed === '') {
    return '';
  }

  const exact = normalizePeriodToken(trimmed);
  if (exact !== null) {
    return exact;
  }

  const words = trimmed.split(/\s+/);
  if (words.length > 1) {
    return normalizePeriodToken(words[0]) ?? normalizePeriodToken(words[words.length - 1]) ?? '';
  }

  return '';
}

/** The widths the row measured, or null for each not measured yet. */
export interface PinnedUsageWidths {
  /** The width the row has for its line. */
  available: number | null;

  /** The line's width with short labels and no meters. */
  labelsWidth: number | null;

  /** The line's width with bare periods. */
  compactWidth: number | null;

  /** The line's width with percents alone. */
  percentsWidth: number | null;
}

/**
 * The richest layout that fits on one line: every window's meter, else its short
 * label, else its bare period, else its percent alone. Meters are all or none.
 * Until the widths are known it shows labels, which never flashes meters that
 * turn out not to fit.
 */
export function choosePinnedUsageLayout(widths: PinnedUsageWidths, windowCount: number): PinnedUsageLayout {
  const { available, labelsWidth, compactWidth, percentsWidth } = widths;
  if (
    available === null ||
    labelsWidth === null ||
    compactWidth === null ||
    percentsWidth === null
  ) {
    return 'labels';
  }

  if (labelsWidth + windowCount * (MIN_METER_WIDTH + METER_GAP) <= available) {
    return 'meters';
  }

  if (labelsWidth <= available) {
    return 'labels';
  }

  if (compactWidth <= available && compactWidth > percentsWidth) {
    return 'compact';
  }

  return (percentsWidth < labelsWidth ? 'percents' : 'labels');
}

/**
 * Reports in the app's default card order: by source, then account, then ID.
 * Those a source starts hidden are left out.
 */
export function arrangeReports(reports: readonly UsageReportView[]): UsageReportView[] {
  return reports
    .filter((report) => report.isDefaultEnabled)
    .sort((first, second) => (
      first.sourceLabel.localeCompare(second.sourceLabel) ||
      (first.accountLabel ?? '').localeCompare(second.accountLabel ?? '') ||
      first.id.localeCompare(second.id)
    ));
}

/**
 * The windows pinned by default, as `sourceId/windowId`: each source's windows
 * marked for the summary, else its first window with a share.
 */
function defaultPinsOf(reports: readonly UsageReportView[]): Set<string> {
  const pins = new Set<string>();
  for (const report of reports) {
    const withPercent = report.windows.filter((usageWindow) => usedPercentOf(usageWindow) !== null);
    const marked = withPercent.filter((usageWindow) => usageWindow.summary === true);
    for (const usageWindow of (marked.length > 0 ? marked : withPercent.slice(0, 1))) {
      pins.add(`${report.sourceId}/${usageWindow.id}`);
    }
  }

  return pins;
}

/**
 * The row's summary: one group per account in card order, each with its pinned
 * windows in its report's order. Accounts with nothing to show are left out.
 */
export function resolvePinnedUsage(reports: readonly UsageReportView[]): PinnedUsageSource[] {
  const pins = defaultPinsOf(reports);
  return arrangeReports(reports).flatMap((report) => {
    const isPinned = (usageWindow: UsageWindowReading): boolean => pins.has(`${report.sourceId}/${usageWindow.id}`);
    const windows = report.windows
      .filter((usageWindow) => usedPercentOf(usageWindow) !== null && isPinned(usageWindow))
      .map((usageWindow): PinnedUsageWindow => {
        const percent = usedPercentOf(usageWindow) ?? 0;
        const shortLabel = usageWindow.shortLabel ?? usageWindow.label;
        return {
          key: `${report.id}/${usageWindow.id}`,
          shortLabel,
          compactLabel: compactShortLabel(shortLabel),
          percent,
          percentText: formatPercent(percent),
          tone: windowToneOf(usageWindow),
        };
      });

    if (windows.length === 0) {
      return [];
    }

    return [{ key: report.id, icon: report.icon, hasError: report.status === 'error', windows }];
  });
}

/** A time span as two units, floored, so a countdown keeps moving: `2d 23h`, `4h 59m`, `37m`. */
function formatSpan(milliseconds: number): string {
  const days = Math.floor(milliseconds / DAY_MS);
  const hours = Math.floor((milliseconds % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((milliseconds % HOUR_MS) / MINUTE_MS);
  if (days === 1 && hours === 0) {
    return '24h';
  }

  if (days > 0) {
    return (hours > 0 ? `${days}d ${hours}h` : `${days}d`);
  }

  if (hours > 0) {
    return (minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`);
  }

  return `${minutes}m`;
}

/** When a window starts over, as the Usage modal words it: `resets in 2h 5m`; null without a time. */
export function formatResetLabel(
  resetsAt: string | null | undefined,
  isRetained: boolean,
  nowMs: number,
): string | null {
  if (resetsAt === undefined || resetsAt === null) {
    return null;
  }

  const remainingMs = Date.parse(resetsAt) - nowMs;
  if (!Number.isFinite(remainingMs)) {
    return null;
  }

  if (remainingMs <= 0) {
    return (isRetained ? 'Reset time passed' : 'resetting now');
  }

  return `resets in ${formatSpan(remainingMs)}`;
}

/** How long ago a time was, as the Usage modal words it: `just now`, `5m ago`; null without a time. */
export function formatAgo(isoTime: string | null, nowMs: number): string | null {
  if (isoTime === null) {
    return null;
  }

  const elapsedMs = nowMs - Date.parse(isoTime);
  if (!Number.isFinite(elapsedMs)) {
    return null;
  }

  if (elapsedMs < MINUTE_MS) {
    return 'just now';
  }

  if (elapsedMs >= DAY_MS) {
    return `${Math.floor(elapsedMs / DAY_MS)}d ago`;
  }

  if (elapsedMs >= HOUR_MS) {
    return `${Math.floor(elapsedMs / HOUR_MS)}h ago`;
  }

  return `${Math.floor(elapsedMs / MINUTE_MS)}m ago`;
}

/** A balance amount as the device's locale writes it: `$1,234.50`, `12K`. */
export function formatAmount(value: number, unit: 'usd' | 'credits' | 'requests' | 'tokens'): string {
  switch (unit) {
    case 'usd':
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(value);
    case 'tokens':
      return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
    default:
      return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  }
}
