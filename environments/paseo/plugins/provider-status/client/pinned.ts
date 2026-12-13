// The summary the row shows and the words the popover uses, ported from Paseo's
// own Usage row with its defaults: percents read as the share used, each source's
// summary windows are pinned, and reports are ordered by source, then account.
// The app keeps the user's own pins and order on each device, out of a plugin's
// reach, so those defaults are what this row follows, plus the windows the
// user adds in the plugin's settings. Each provider also carries its service
// status, drawn as a lamp beside its icon.

import type {
  ProviderStatusSettings,
  ProviderStatusView,
  UsageReportView,
  UsageTone,
  UsageWindowReading,
} from '../shared/contracts';
import type { Translate } from './translations';

/** One summary window of one account, as the row shows it. */
export interface PinnedUsageWindow {
  /** Original reading, including the reset schedule behind the meter. */
  reading: UsageWindowReading;

  /** The report and window IDs, unique within the row. */
  key: string;

  /** The window's name as the row shows it: Paseo's own name (`Session`, `Weekly`), or the scope alone (`Fable`). */
  rowLabel: string;

  /** The bare period (`5h`, `wk`, `mo`) shown when the short names do not fit. */
  compactLabel: string;

  /** The share used, from 0 to 100. */
  percent: number;

  /** The share used as the row writes it, such as `31%`. */
  percentText: string;

  /** The window's rating, which colours its meter. */
  tone: UsageTone;
}

/** A provider's service status as the row shows it beside the provider's icon. */
export interface PinnedStatus {
  /** The display state, which colours the lamp. */
  state: string;

  /** The words after the lamp, such as `Partial Outage · 1h 12m`; null while nothing is wrong. */
  text: string | null;
}

/** One account's summary windows, under its source's icon. */
export interface PinnedUsageSource {
  /** The report ID. */
  key: string;

  /** The source's SVG icon, or null to draw a gauge. */
  icon: string | null;

  /** Whether the latest attempt failed, so the readings are kept from before it. */
  hasError: boolean;

  /** The provider's service status; null when no status page is defined for it. */
  status: PinnedStatus | null;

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

/** The usage source whose Fable weekly window the settings can add. */
const CLAUDE_SOURCE_ID = 'claude';

/** The shared Gemini pool's windows, in the order shown on the Antigravity row. */
const GEMINI_WINDOWS = [
  { id: 'gemini-5h', label: '5h' },
  { id: 'gemini-weekly', label: 'Weekly' },
] as const;

/** The start of the ID Claude's source gives a weekly window scoped to one model. */
const MODEL_WEEKLY_ID_PREFIX = 'weekly_model_';

/** The model name in a scoped window's label (`Weekly · Fable`). */
const FABLE_NAME_PATTERN = /\bfable\b/i;

/** Separates a scope from a period in a window's label (`Weekly · Fable`, `Code review · Weekly`). */
const LABEL_PART_SEPARATOR = ' · ';

/** A label part that names only a period, as Paseo words them: `Session`, `Weekly`, `5-hour`. */
const PERIOD_LABEL_PATTERN = /^(session|daily|weekly|monthly|\d+-(second|minute|hour|day))$/i;

/** The message that names each display state; a state not listed shows the daemon's own words. */
const SERVICE_STATE_KEYS = {
  checking: 'serviceState.checking',
  operational: 'serviceState.operational',
  suspected_issue: 'serviceState.suspectedIssue',
  degraded_performance: 'serviceState.degradedPerformance',
  partial_outage: 'serviceState.partialOutage',
  major_outage: 'serviceState.majorOutage',
  monitoring: 'serviceState.monitoring',
  maintenance: 'serviceState.maintenance',
  unknown: 'serviceState.unknown',
} as const;

/** Milliseconds in a minute, an hour and a day. */
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The elapsed share of the reset interval, independent of how much quota was used. */
export function elapsedPercentOf(usageWindow: Readonly<UsageWindowReading>, nowMs: number): number | null {
  const remainingMs = Date.parse(usageWindow.resetsAt ?? '') - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs < 0) {
    return null;
  }

  // Some sources identify fixed windows by name alone.
  let seconds = usageWindow.durationSeconds;
  if (seconds === undefined) {
    const names = [usageWindow.id, usageWindow.shortLabel, usageWindow.label];
    if (names.some((name) => /^(five_hour|5h|5-hour|gemini-5h)$/i.test(name ?? ''))) {
      seconds = 5 * 3600;
    } else if (names.some((name) => /^(weekly|weekly_model_.+|seven_day|7d|gemini-weekly)$/i.test(name ?? ''))) {
      seconds = 7 * 86400;
    }
  }

  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  return clampPercent((1 - remainingMs / (seconds * 1000)) * 100);
}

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

/** A share as the app's language writes a whole percent, such as `31%`. */
export function formatPercent(value: number, locale: string): string {
  const formatter = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  return formatter.format(clampPercent(value) / 100);
}

/** The source, with the account when the report names one: `Claude (work)`. */
export function accountNameOf(report: UsageReportView, t: Translate): string {
  return (
    report.accountLabel === null ?
    report.sourceLabel :
    t('details.accountName', { source: report.sourceLabel, account: report.accountLabel })
  );
}

/** Whether a value is one of the keys of a table. */
function isKeyOf<TTable extends object>(table: TTable, key: string): key is Extract<keyof TTable, string> {
  return Object.prototype.hasOwnProperty.call(table, key);
}

/**
 * A service status in words, with how long it has lasted when it is timed:
 * `Partial Outage · 1h 12m`. A state this plugin does not know keeps the
 * daemon's own name for it.
 */
export function statusTextOf(status: ProviderStatusView, t: Translate): string {
  const state = (isKeyOf(SERVICE_STATE_KEYS, status.state) ? t(SERVICE_STATE_KEYS[status.state]) : status.stateLabel);
  return (status.elapsedText === null ? state : t('serviceState.withElapsed', { state, elapsed: status.elapsedText }));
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

/**
 * A window's name as the row shows it: Paseo's own name of the window, with
 * the period dropped from a scoped window's name so the scope is what remains
 * (`Weekly · Fable` -> `Fable`). The row's label slot has a fixed width, so the
 * scope alone keeps it from being cut short.
 */
export function rowLabelOf(usageWindow: UsageWindowReading): string {
  const parts = usageWindow.label.split(LABEL_PART_SEPARATOR).map((part) => part.trim()).filter((part) => part !== '');
  if (parts.length < 2) {
    return usageWindow.label.trim();
  }

  const scopeParts = parts.filter((part) => !PERIOD_LABEL_PATTERN.test(part));
  return (scopeParts.length > 0 ? scopeParts.join(LABEL_PART_SEPARATOR) : usageWindow.label.trim());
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

/** Whether a window is Claude's weekly window scoped to the Fable model. */
export function isClaudeFableWeekly(report: UsageReportView, usageWindow: UsageWindowReading): boolean {
  return (
    report.sourceId === CLAUDE_SOURCE_ID &&
    usageWindow.id.startsWith(MODEL_WEEKLY_ID_PREFIX) &&
    FABLE_NAME_PATTERN.test(usageWindow.label)
  );
}

/**
 * The windows pinned, as `sourceId/windowId`: each source's windows marked for
 * the summary, else its first window with a share, and the windows the user
 * added in the settings.
 */
function pinsOf(reports: readonly UsageReportView[], settings: Readonly<ProviderStatusSettings>): Set<string> {
  const pins = new Set<string>();
  for (const report of reports) {
    const withPercent = report.windows.filter((usageWindow) => usedPercentOf(usageWindow) !== null);
    const marked = withPercent.filter((usageWindow) => usageWindow.summary === true);
    for (const usageWindow of (marked.length > 0 ? marked : withPercent.slice(0, 1))) {
      pins.add(`${report.sourceId}/${usageWindow.id}`);
    }

    if (settings.showClaudeFableWeekly) {
      for (const usageWindow of withPercent.filter((candidate) => isClaudeFableWeekly(report, candidate))) {
        pins.add(`${report.sourceId}/${usageWindow.id}`);
      }
    }
  }

  return pins;
}

/** A status as the row shows it: the state's name and how long it has lasted, only while something is wrong. */
function pinnedStatusOf(status: ProviderStatusView, t: Translate): PinnedStatus {
  if (!status.isTrouble) {
    return { state: status.state, text: null };
  }

  return { state: status.state, text: statusTextOf(status, t) };
}

/**
 * The row's summary: one group per account in card order, each with its
 * provider's status and its pinned windows. The Antigravity row shows the
 * short and weekly windows of the shared Gemini pool. Accounts with
 * neither a window nor a status to show are left out.
 */
export function resolvePinnedUsage(
  reports: readonly UsageReportView[],
  statuses: readonly ProviderStatusView[],
  settings: Readonly<ProviderStatusSettings>,
  t: Translate,
  locale: string,
): PinnedUsageSource[] {
  const pins = pinsOf(reports, settings);
  return arrangeReports(reports).flatMap((report) => {
    const isPinned = (usageWindow: UsageWindowReading): boolean => pins.has(`${report.sourceId}/${usageWindow.id}`);
    const rowWindows = (
      report.sourceId === 'antigravity' ?
      GEMINI_WINDOWS.flatMap(({ id, label }) => {
        const reading = report.windows.find((usageWindow) => usageWindow.id === id);
        return (reading === undefined ? [] : [{ ...reading, label, shortLabel: label }]);
      }) :
      report.windows.filter(isPinned)
    );
    const windows = rowWindows
      .filter((usageWindow) => usedPercentOf(usageWindow) !== null)
      .map((usageWindow): PinnedUsageWindow => {
        const percent = usedPercentOf(usageWindow) ?? 0;
        const shortLabel = usageWindow.shortLabel ?? usageWindow.label;
        return {
          key: `${report.id}/${usageWindow.id}`,
          reading: usageWindow,
          rowLabel: rowLabelOf(usageWindow),
          compactLabel: compactShortLabel(shortLabel),
          percent,
          percentText: formatPercent(percent, locale),
          tone: windowToneOf(usageWindow),
        };
      });

    const status = statuses.find((candidate) => candidate.sourceId === report.sourceId);
    if (windows.length === 0 && status === undefined) {
      return [];
    }

    return [{
      key: report.id,
      icon: report.icon,
      hasError: report.status === 'error',
      status: (status === undefined ? null : pinnedStatusOf(status, t)),
      windows,
    }];
  });
}

/** A time span as two units, floored, so a countdown keeps moving: `2d 23h`, `4h 59m`, `37m`. */
function formatSpan(milliseconds: number, t: Translate): string {
  const days = Math.floor(milliseconds / DAY_MS);
  const hours = Math.floor((milliseconds % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((milliseconds % HOUR_MS) / MINUTE_MS);
  if (days === 1 && hours === 0) {
    return t('span.hours', { hours: 24 });
  }

  if (days > 0) {
    return (hours > 0 ? t('span.daysHours', { days, hours }) : t('span.days', { days }));
  }

  if (hours > 0) {
    return (minutes > 0 ? t('span.hoursMinutes', { hours, minutes }) : t('span.hours', { hours }));
  }

  return t('span.minutes', { minutes });
}

/** When a window starts over, as the Usage modal words it: `resets in 2h 5m`; null without a time. */
export function formatResetLabel(
  resetsAt: string | null | undefined,
  isRetained: boolean,
  nowMs: number,
  t: Translate,
): string | null {
  if (resetsAt === undefined || resetsAt === null) {
    return null;
  }

  const remainingMs = Date.parse(resetsAt) - nowMs;
  if (!Number.isFinite(remainingMs)) {
    return null;
  }

  if (remainingMs <= 0) {
    return (isRetained ? t('window.resetTimePassed') : t('window.resettingNow'));
  }

  return t('window.resetsIn', { span: formatSpan(remainingMs, t) });
}

/** How long ago a time was, as the Usage modal words it: `just now`, `5m ago`; null without a time. */
export function formatAgo(isoTime: string | null, nowMs: number, t: Translate): string | null {
  if (isoTime === null) {
    return null;
  }

  const elapsedMs = nowMs - Date.parse(isoTime);
  if (!Number.isFinite(elapsedMs)) {
    return null;
  }

  if (elapsedMs < MINUTE_MS) {
    return t('ago.justNow');
  }

  if (elapsedMs >= DAY_MS) {
    return t('ago.days', { days: Math.floor(elapsedMs / DAY_MS) });
  }

  if (elapsedMs >= HOUR_MS) {
    return t('ago.hours', { hours: Math.floor(elapsedMs / HOUR_MS) });
  }

  return t('ago.minutes', { minutes: Math.floor(elapsedMs / MINUTE_MS) });
}

/** A balance amount as the app's language writes it: `$1,234.50`, `12K`. */
export function formatAmount(value: number, unit: 'usd' | 'credits' | 'requests' | 'tokens', locale: string): string {
  switch (unit) {
    case 'usd':
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(value);
    case 'tokens':
      return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  }
}
