// The details the row opens: per account, the provider's service status with
// its official incidents, then the account's windows with a coloured bar, its
// balances and free-form lines, worded as Paseo's own Usage modal words them,
// and a Refresh that asks every source and status page for a fresh reading.

import { type PluginPopoverProps, useTranslation } from '@getpaseo/plugin/client';
import { ExternalLink, Icon, Markdown, ScrollView } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import type {
  ProviderStatusSnapshot,
  ProviderStatusView,
  UsageBalanceReading,
  UsageReportView,
  UsageWindowReading,
} from '../shared/contracts';
import {
  accountNameOf,
  arrangeReports,
  elapsedPercentOf,
  formatAgo,
  formatAmount,
  formatPercent,
  formatResetLabel,
  statusTextOf,
  usedPercentOf,
  windowToneOf,
} from './pinned';
import { type Translate, messages } from './translations';
import { stateColorOf, StatusLamp, type UsageTheme, UsageMeter, UsageSourceIcon } from './usage-line';

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high.
 */
const POPOVER_SIZE = { width: 400, maxHeight: 440 } as const;

/** The text sizes (the app's `fontSize.sm` and `base`). */
const SMALL_FONT_SIZE = 12;
const BASE_FONT_SIZE = 14;

/** The size of a source's icon in a card header. */
const CARD_ICON_SIZE = 16;

/** The outcome of the last Refresh press. */
type RefreshState = 'idle' | 'pending' | 'failed';

/** The style of a muted value pushed to the right end of its line. */
function trailingTextStyleOf(theme: UsageTheme): { marginLeft: 'auto'; color: string; fontSize: number } {
  return { marginLeft: 'auto', color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE };
}

/** One window: its name and share on a line, the bar below. */
function WindowRow({ theme, usageWindow, isRetained, nowMs }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The window to draw.
  usageWindow: UsageWindowReading;

  // Whether the reading is kept from before a failed attempt.
  isRetained: boolean;

  // The time the countdown counts from.
  nowMs: number;
}): ReactElement {
  const { t, locale } = useTranslation(messages);
  const usedPercent = usedPercentOf(usageWindow);
  const resetLabel = formatResetLabel(usageWindow.resetsAt, isRetained, nowMs, t);
  let trailing = resetLabel ?? '';
  if (usedPercent !== null) {
    const percent = formatPercent(usedPercent, locale);
    trailing = (
      resetLabel === null ?
      t('window.used', { percent }) :
      t('window.usedAndReset', { percent, reset: resetLabel })
    );
  }

  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: SMALL_FONT_SIZE }}>
          {usageWindow.label}
        </Text>
        <Text
          numberOfLines={1}
          style={{
            marginLeft: 'auto',
            color: theme.colors.foregroundMuted,
            fontSize: SMALL_FONT_SIZE,
            fontVariant: ['tabular-nums'],
          }}
        >
          {trailing}
        </Text>
      </View>
      {(
        usedPercent === null ?
        null :
        <UsageMeter
          theme={theme}
          percent={usedPercent}
          tone={windowToneOf(usageWindow)}
          elapsedPercent={elapsedPercentOf(usageWindow, nowMs)}
        />
      )}
    </View>
  );
}

/** A balance's amounts in words: `$12.50 left of $50.00`. */
function balanceTextOf(balance: UsageBalanceReading, t: Translate, locale: string): string {
  const amountOf = (value: number | null | undefined): string | null => (
    value === undefined || value === null ? null : formatAmount(value, balance.unit, locale)
  );
  const remaining = amountOf(balance.remaining);
  const used = amountOf(balance.used);
  const limit = amountOf(balance.limit);

  if (remaining !== null) {
    return (limit === null ? t('balance.left', { remaining }) : t('balance.leftOf', { remaining, limit }));
  }

  if (used !== null) {
    return (limit === null ? t('balance.used', { used }) : t('balance.usedOf', { used, limit }));
  }

  return (limit === null ? '' : limit);
}

/** A name and a value on one line, for balances and free-form lines. */
function LabeledLine({ theme, label, value }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The name on the left.
  label: string;

  // The value on the right.
  value: string;
}): ReactElement {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: SMALL_FONT_SIZE }}>
        {label}
      </Text>
      <Text numberOfLines={1} style={trailingTextStyleOf(theme)}>
        {value}
      </Text>
    </View>
  );
}

/** A provider's service status: the state beside its lamp, the official details, and a link to the page. */
function StatusSection({ theme, status }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The status to draw.
  status: ProviderStatusView;
}): ReactElement {
  const { t } = useTranslation(messages);
  const stateText = statusTextOf(status, t);
  return (
    <View
      style={{
        gap: 6,
        paddingTop: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <StatusLamp theme={theme} state={status.state} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: stateColorOf(theme, status.state), fontSize: SMALL_FONT_SIZE }}>
          {stateText}
        </Text>
        <View style={{ marginLeft: 'auto' }}>
          <ExternalLink href={status.statusPageUrl} accessibilityLabel={t('details.openStatusPage')}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>
              {t('details.statusPage')}
            </Text>
          </ExternalLink>
        </View>
      </View>
      {(
        status.isTrouble ?
        (
          <ScrollView nestedScrollEnabled style={{ height: 96, flexGrow: 0 }}>
            <Markdown>{status.markdown}</Markdown>
          </ScrollView>
        ) :
        <Markdown>{status.markdown}</Markdown>
      )}
    </View>
  );
}

/** Compare the estimate to the actual quota reset, in the viewer's time zone. */
function WeeklyForecast({ theme, estimate, nowMs }: {
  // Colours for the details card.
  theme: UsageTheme;

  // Null until readings and imported events overlap.
  estimate: UsageReportView['weekly'];

  // The same clock as the quota countdown.
  nowMs: number;
}): ReactElement | null {
  const { t, locale } = useTranslation(messages);
  if (estimate === undefined) {
    return null;
  }

  const numbers = new Intl.NumberFormat(locale);
  const hasExpired = !estimate || estimate.reset <= nowMs || nowMs - estimate.at > 3600000;
  function prediction(): string {
    if (!estimate || hasExpired || estimate.remaining === null) {
      return t('details.collecting');
    }

    if (estimate.remaining === 0) {
      return t('details.exhausted');
    }

    if (estimate.eta === null) {
      return t('details.idle');
    }

    if (estimate.eta >= estimate.reset) {
      return t('details.safe');
    }

    return new Date(estimate.eta).toLocaleString(locale, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }

  return (
    <View style={{ gap: 4, padding: 8, borderRadius: 6, backgroundColor: theme.colors.surface2 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>
        {t('details.weekly')}{estimate?.source === 'antigravity' ? ' · Gemini' : ''}
        {estimate && ' · ' + t((estimate.basis === 'raw' ? 'details.raw' : 'details.weighted'))}
      </Text>
      {estimate?.capacity && !hasExpired ?
        <LabeledLine theme={theme} label={t('details.capacity')} value={numbers.format(estimate.capacity)} /> : null}
      {estimate?.current && !hasExpired ?
        <LabeledLine theme={theme} label={t('details.average')} value={numbers.format(estimate.current)} /> : null}
      {estimate && !hasExpired && estimate.remaining !== null && estimate.rate !== null ? <>
        <LabeledLine theme={theme} label={t('details.remaining')} value={numbers.format(estimate.remaining)} />
        <LabeledLine theme={theme} label={t('details.pace')} value={numbers.format(estimate.rate)} />
        <LabeledLine theme={theme} label={t('details.exhaustion')} value={prediction()} />
        {estimate.eta && estimate.eta < estimate.reset && estimate.remaining > 0 ?
          <Text style={{ color: theme.colors.statusWarning, fontSize: SMALL_FONT_SIZE }}>
            {t('details.early', { hours: ((estimate.reset - estimate.eta) / 3600000).toFixed(1) })}
          </Text> : null}
      </> : <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{prediction()}</Text>}
    </View>
  );
}

/** One account's card. */
function ReportCard({ theme, report, status, nowMs }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The report to draw.
  report: UsageReportView;

  // The provider's service status, drawn on the first card of each provider; null for none.
  status: ProviderStatusView | null;

  // The time the countdowns count from.
  nowMs: number;
}): ReactElement {
  const { t, locale } = useTranslation(messages);
  const updated = formatAgo(report.successfulAt, nowMs, t);
  const footer = (updated === null ? t('details.noSuccessfulUpdate') : t('details.updated', { ago: updated }));
  const problemColor = (report.status === 'error' ? theme.colors.statusDanger : theme.colors.statusWarning);

  return (
    <View
      style={{
        gap: 10,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <UsageSourceIcon svg={report.icon} size={CARD_ICON_SIZE} color={theme.colors.foreground} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: BASE_FONT_SIZE }}>
          {accountNameOf(report, t)}
        </Text>
        {(
          report.planLabel === null ?
          null :
          (
            <Text numberOfLines={1} style={trailingTextStyleOf(theme)}>
              {report.planLabel}
            </Text>
          )
        )}
      </View>
      {(
        report.problem === null ?
        null :
        (
          <ScrollView nestedScrollEnabled style={{ maxHeight: 64, flexGrow: 0 }}>
            <Text style={{ color: problemColor, fontSize: SMALL_FONT_SIZE }}>
              {report.problem}
            </Text>
          </ScrollView>
        )
      )}
      {report.windows.map((usageWindow) => (
        <WindowRow
          key={usageWindow.id}
          theme={theme}
          usageWindow={usageWindow}
          isRetained={report.isRetained}
          nowMs={nowMs}
        />
      ))}
      <WeeklyForecast theme={theme} estimate={report.weekly} nowMs={nowMs} />
      {report.balances.map((balance) => (
        <LabeledLine key={balance.id} theme={theme} label={balance.label} value={balanceTextOf(balance, t, locale)} />
      ))}
      {report.details.map((detail) => (
        <LabeledLine key={detail.id} theme={theme} label={detail.label} value={detail.value} />
      ))}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{footer}</Text>
      {(status === null ? null : <StatusSection theme={theme} status={status} />)}
    </View>
  );
}

/**
 * The status each card draws: a provider's status goes on the first of its
 * accounts' cards only, so several accounts do not repeat the same incidents.
 */
function cardStatusesOf(
  reports: readonly UsageReportView[],
  statuses: readonly ProviderStatusView[],
): (ProviderStatusView | null)[] {
  const drawnSourceIds = new Set<string>();
  return reports.map((report) => {
    const status = statuses.find((candidate) => candidate.sourceId === report.sourceId);
    if (status === undefined || drawnSourceIds.has(report.sourceId)) {
      return null;
    }

    drawnSourceIds.add(report.sourceId);
    return status;
  });
}

/**
 * Makes the details popover of one provider's row, showing the reports of the
 * usage source `sourceId`, reading the latest view through `useView` and
 * refreshing through `refresh`, which resolves to whether the refresh succeeded.
 */
export function providerDetailsOf(
  useView: () => ProviderStatusSnapshot,
  refresh: () => Promise<boolean>,
  sourceId: string,
): (props: PluginPopoverProps) => ReactElement {
  return function ProviderDetails({ theme, layout }: PluginPopoverProps): ReactElement {
    const { t } = useTranslation(messages);
    const view = useView();
    const [refreshState, setRefreshState] = useState<RefreshState>('idle');
    const nowMs = Date.now();
    const reports = arrangeReports(view.reports.filter((report) => report.sourceId === sourceId));
    const cardStatuses = cardStatusesOf(reports, view.statuses);

    const onRefresh = (): void => {
      setRefreshState('pending');
      void refresh().then((isRefreshed) => setRefreshState((isRefreshed ? 'idle' : 'failed')));
    };

    let status: string | null = null;
    if (view.error !== null) {
      status = t('details.loadFailed', { error: view.error });
    } else if (refreshState === 'failed') {
      status = t('details.refreshFailed');
    } else if (view.fetchedAt === null) {
      status = t('details.loading');
    } else if (reports.length === 0) {
      status = t('details.noData');
    }

    return (
      <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
        <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12), gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ color: theme.colors.foreground, fontSize: BASE_FONT_SIZE, fontWeight: '600' }}>
              {(reports.length > 0 ? reports[0].sourceLabel : t('details.providerFallback'))}
            </Text>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('details.refresh')}
              disabled={refreshState === 'pending'}
              onPress={onRefresh}
              style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4 }}
            >
              <Icon name='RefreshCw' size={SMALL_FONT_SIZE} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>
                {(refreshState === 'pending' ? t('details.refreshing') : t('details.refresh'))}
              </Text>
            </Pressable>
          </View>
          {(
            status === null ?
            null :
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{status}</Text>
          )}
          {reports.map((report, reportIndex) => (
            <ReportCard key={report.id} theme={theme} report={report} status={cardStatuses[reportIndex]} nowMs={nowMs} />
          ))}
        </ScrollView>
      </View>
    );
  };
}
