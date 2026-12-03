// The details the row opens: each account's windows with a coloured bar, its
// balances and free-form lines, worded as Paseo's own Usage modal words them,
// and a Refresh that asks every source for a fresh reading.

import type { PluginPopoverProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { UsageBalanceReading, UsageReportView, UsageView, UsageWindowReading } from '../shared/contracts';
import {
  accountNameOf,
  arrangeReports,
  formatAgo,
  formatAmount,
  formatPercent,
  formatResetLabel,
  usedPercentOf,
  windowToneOf,
} from './pinned';
import { type UsageTheme, UsageMeter, UsageSourceIcon } from './usage-line';

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high.
 */
const POPOVER_SIZE = { width: 360, maxHeight: 440 } as const;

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
  const usedPercent = usedPercentOf(usageWindow);
  const resetLabel = formatResetLabel(usageWindow.resetsAt, isRetained, nowMs);
  const value = (usedPercent === null ? null : `${formatPercent(usedPercent)} used`);
  const trailing = [value, resetLabel].filter((part) => part !== null).join(' · ');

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
        <UsageMeter theme={theme} percent={usedPercent} tone={windowToneOf(usageWindow)} />
      )}
    </View>
  );
}

/** A balance's amounts in words: `$12.50 left of $50.00`. */
function balanceTextOf(balance: UsageBalanceReading): string {
  const amountOf = (value: number | null | undefined): string | null => (
    value === undefined || value === null ? null : formatAmount(value, balance.unit)
  );
  const remaining = amountOf(balance.remaining);
  const used = amountOf(balance.used);
  const limit = amountOf(balance.limit);

  if (remaining !== null) {
    return (limit === null ? `${remaining} left` : `${remaining} left of ${limit}`);
  }

  if (used !== null) {
    return (limit === null ? `${used} used` : `${used} used of ${limit}`);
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

/** One account's card. */
function ReportCard({ theme, report, nowMs }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The report to draw.
  report: UsageReportView;

  // The time the countdowns count from.
  nowMs: number;
}): ReactElement {
  const updated = formatAgo(report.successfulAt, nowMs);
  const footer = (updated === null ? 'No successful update' : `Updated ${updated}`);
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
          {accountNameOf(report)}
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
          <Text style={{ color: problemColor, fontSize: SMALL_FONT_SIZE }}>
            {report.problem}
          </Text>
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
      {report.balances.map((balance) => (
        <LabeledLine key={balance.id} theme={theme} label={balance.label} value={balanceTextOf(balance)} />
      ))}
      {report.details.map((detail) => (
        <LabeledLine key={detail.id} theme={theme} label={detail.label} value={detail.value} />
      ))}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{footer}</Text>
    </View>
  );
}

/**
 * Makes the details popover, reading the latest view through `useView` and
 * refreshing through `refresh`, which resolves to whether the refresh succeeded.
 */
export function usageDetailsOf(
  useView: () => UsageView,
  refresh: () => Promise<boolean>,
): (props: PluginPopoverProps) => ReactElement {
  return function UsageDetails({ theme, layout }: PluginPopoverProps): ReactElement {
    const view = useView();
    const [refreshState, setRefreshState] = useState<RefreshState>('idle');
    const nowMs = Date.now();
    const reports = arrangeReports(view.reports);

    const onRefresh = (): void => {
      setRefreshState('pending');
      void refresh().then((isRefreshed) => setRefreshState((isRefreshed ? 'idle' : 'failed')));
    };

    let status: string | null = null;
    if (view.error !== null) {
      status = `Unable to load usage: ${view.error}`;
    } else if (refreshState === 'failed') {
      status = 'Refresh failed';
    } else if (view.fetchedAt === null) {
      status = 'Loading usage...';
    } else if (reports.length === 0) {
      status = 'No usage data';
    }

    return (
      <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
        <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12), gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ color: theme.colors.foreground, fontSize: BASE_FONT_SIZE, fontWeight: '600' }}>
              Plan usage
            </Text>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel='Refresh'
              disabled={refreshState === 'pending'}
              onPress={onRefresh}
              style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4 }}
            >
              <Icon name='RefreshCw' size={SMALL_FONT_SIZE} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>
                {(refreshState === 'pending' ? 'Refreshing...' : 'Refresh')}
              </Text>
            </Pressable>
          </View>
          {(
            status === null ?
            null :
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{status}</Text>
          )}
          {reports.map((report) => <ReportCard key={report.id} theme={theme} report={report} nowMs={nowMs} />)}
        </ScrollView>
      </View>
    );
  };
}
