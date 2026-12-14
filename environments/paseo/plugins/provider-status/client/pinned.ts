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

  /** Period, with a name for optional windows. */
  rowLabel: string;

  /** Local reset date and time, omitted for additional quotas. */
  resetText: string;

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

  /** The windows in display order, with optional quotas last. */
  windows: PinnedUsageWindow[];
}

/** The usage source whose Fable weekly window the settings can add. */
const CLAUDE_SOURCE_ID = 'claude';

/** The shared Gemini pool's windows, in the order shown on the Antigravity row. */
const GEMINI_WINDOWS = ['gemini-5h', 'gemini-weekly'] as const;

/** The start of the ID Claude's source gives a weekly window scoped to one model. */
const MODEL_WEEKLY_ID_PREFIX = 'weekly_model_';

/** The model name in a scoped window's label (`Weekly · Fable`). */
const FABLE_NAME_PATTERN = /\bfable\b/i;

/** Translation keys for the states reported by the daemon. */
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

  let seconds = usageWindow.durationSeconds;
  if (seconds === undefined) {
    const period = periodOf(usageWindow);
    if (period === '5h') {
      seconds = 5 * 3600;
    } else if (period === '7d') {
      seconds = 7 * 86400;
    } else if (period === '1m') {
      // Copilot resets on a UTC calendar boundary. Clamp end-of-month renewals.
      const reset = new Date(nowMs + remainingMs);
      const start = new Date(reset);
      start.setUTCDate(0);
      start.setUTCDate(Math.min(reset.getUTCDate(), start.getUTCDate()));
      seconds = (reset.getTime() - start.getTime()) / 1000;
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

/** Match both daemon IDs and labels when the source omits the duration. */
function periodOf(reading: UsageWindowReading): string {
  const names = [reading.id, reading.shortLabel, reading.label];
  if (
    reading.durationSeconds === 18000 ||
    names.some((name) => /^(five_hour|5h|5-hour|gemini-5h)$/i.test(name ?? ''))
  ) {
    return '5h';
  }

  if (
    reading.durationSeconds === 604800 ||
    names.some((name) => /^(weekly|wk|7-day|weekly_model_.+|seven_day|7d|gemini-weekly)$/i.test(name ?? ''))
  ) {
    return '7d';
  }

  if (names.some((name) => /^(monthly|1m|mo|credits|inline|chat|completions|premium_interactions)$/i.test(name ?? ''))) {
    return '1m';
  }

  return '';
}

/** Keep the time in the device zone and use Paseo's language for both date and clock. */
function resetTextOf(reading: UsageWindowReading, period: string, locale: string): string {
  const reset = Date.parse(reading.resetsAt ?? '');
  if (!Number.isFinite(reset) || period === '') {
    return '';
  }

  const clock = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(reset);
  if (period === '5h') {
    return clock;
  }

  const dateOptions: Intl.DateTimeFormatOptions = (
    period === '7d' ?
    { weekday: (locale.startsWith('ja') ? 'long' : 'short') } :
    { month: 'numeric', day: 'numeric' }
  );
  const date = new Intl.DateTimeFormat(locale, dateOptions).format(reset);
  const compactDate = (locale.startsWith('ja') && period === '7d' ? date.replace(/日$/, '') : date);
  return [compactDate, clock].join(' ');
}

/** Prefer Credits, retaining the primary limited quota for plans without Credits. */
function sidebarWindows(
  report: UsageReportView,
  settings: Readonly<ProviderStatusSettings>,
): UsageWindowReading[] {
  const available = report.windows.filter((reading) => usedPercentOf(reading) !== null);
  if (report.sourceId === 'antigravity') {
    return GEMINI_WINDOWS.flatMap((id) => available.filter((reading) => reading.id === id));
  }

  if (report.sourceId === 'copilot-quotas' || report.sourceId === 'copilot') {
    const inline = available.find((reading) => reading.id === 'completions' || reading.label === 'Inline');
    const primary = available.find((reading) => reading.label === 'Credits') ??
      available.find((reading) => reading !== inline);
    return [
      ...(primary === undefined ? [] : [primary]),
      ...(settings.showCopilotInline && inline !== undefined ? [inline] : []),
    ];
  }

  const standard = available.filter((reading) => !isClaudeFableWeekly(report, reading));
  // Some reports mark only one of the two regular quotas for the summary.
  const hasRegularPair = report.sourceId === 'claude' || report.sourceId === 'codex';
  const marked = standard.filter((reading) => (
    reading.summary || (hasRegularPair && ['5h', '7d'].includes(periodOf(reading)) &&
      !reading.id.startsWith(MODEL_WEEKLY_ID_PREFIX) && !reading.label.includes(' · '))
  ));
  const windows = (marked.length > 0 ? marked : standard.slice(0, 1));
  const order = (reading: UsageWindowReading): number => {
    const period = periodOf(reading);
    return (period === '5h' ? 0 : (period === '7d' ? 1 : 2));
  };
  windows.sort((first, second) => order(first) - order(second));
  if (settings.showClaudeFableWeekly) {
    windows.push(...available.filter((reading) => isClaudeFableWeekly(report, reading)));
  }

  return windows;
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
  return arrangeReports(reports).flatMap((report) => {
    const windows = sidebarWindows(report, settings)
      .map((usageWindow): PinnedUsageWindow => {
        const percent = usedPercentOf(usageWindow) ?? 0;
        const isCopilot = report.sourceId === 'copilot-quotas' || report.sourceId === 'copilot';
        const isInline = isCopilot && (usageWindow.id === 'completions' || usageWindow.label === 'Inline');
        const isFable = isClaudeFableWeekly(report, usageWindow);
        const period = (isCopilot ? '1m' : periodOf(usageWindow));
        const label = (isFable ? 'Fable 7d' : (isInline ? 'Inline 1m' : period));
        return {
          key: `${report.id}/${usageWindow.id}`,
          reading: usageWindow,
          rowLabel: label || usageWindow.label,
          resetText: (isInline || isFable ? '' : resetTextOf(usageWindow, period, locale)),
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

/** The mobile More sheet gives the row label the space beside the icon.
 * Keep each label with its meter even when an account has a third window.
 */
export function mobileRowsOf(sources: readonly PinnedUsageSource[]): {
  /** One account with at most one pair of quotas. */
  source: PinnedUsageSource;

  /** Text rendered by the host beside the meter. */
  label: string;
}[] {
  return sources.flatMap((source) => {
    const count = Math.max(1, Math.ceil(source.windows.length / 2));
    return Array.from({ length: count }, (_, index) => {
      const windows = source.windows.slice(index * 2, index * 2 + 2);
      const label = windows.map((item) => (
        [item.percentText, item.rowLabel, item.resetText].filter(Boolean).join(' ')
      )).join('  ');
      return {
        source: {
          ...source,
          key: `${source.key}-${index}`,
          windows,
          status: (index === 0 ? source.status : null),
          hasError: index === 0 && source.hasError,
        },
        label,
      };
    });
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
