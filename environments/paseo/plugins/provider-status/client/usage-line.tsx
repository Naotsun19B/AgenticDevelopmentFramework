// Each account keeps its meters visible even before layout and on narrow phones.
// Only the labels and incident text can scroll. The sidebar button owns the row.

import type { PluginIconProps, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui';
import { createContext, Fragment, type ReactElement, useContext, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Text, View } from 'react-native';

import type { UsageTone } from '../shared/contracts';
import { clampPercent, elapsedPercentOf, type PinnedUsageSource } from './pinned';

/** The app's theme, as the host hands it to a plugin. */
export type UsageTheme = PluginSidebarItemProps['theme'];

/** What the line draws, handed down past the host's row, which passes its icon only a size and a colour. */
export interface UsageLineInput {
  /** The colours to draw with. */
  theme: UsageTheme;

  /** The accounts and windows to show. */
  sources: readonly PinnedUsageSource[];

  /** Compact rows use a wrapping label beside each meter. */
  isCompact?: boolean;
}

/** Carries the line's input from the row's item to the line drawn in the row's icon slot. */
export const UsageLineContext = createContext<UsageLineInput | null>(null);

/** The size of a source's icon and of its error mark (the app's own). */
const SOURCE_ICON_SIZE = 14;
const ERROR_ICON_SIZE = 12;

/** The diameter of a provider's status lamp. */
const LAMP_DIAMETER = 8;

/** The size of the percents (the app's `fontSize.sm`). */
const PERCENT_FONT_SIZE = 12;

/** The gaps of the line (the app's `spacing` 1, 1.5, 2 and 3). */
const ICON_TO_ERROR_GAP = 4;
const ICON_TO_WINDOW_GAP = 6;
const WINDOW_GAP = 8;
const SOURCE_GAP = 12;

/** The meter's track (the app's own). */
const METER_HEIGHT = 6;
const METER_RADIUS = 3;

/** Reserve a readable track even when the labels exceed the sidebar width. */
const MIN_METER_WIDTH = 36;
const INCIDENT_WIDTH = 72;
const CLOCK_INTERVAL_MS = 60000;

/** The theme colour a service state is drawn in. */
type StateColorKey = 'statusSuccess' | 'statusWarning' | 'statusDanger' | 'accent' | 'foregroundMuted';

/** The colour of each display state: green when fine, yellow when troubled, red on a major outage. */
const STATE_COLOR_KEYS: Readonly<Record<string, StateColorKey>> = {
  checking: 'foregroundMuted',
  operational: 'statusSuccess',
  suspected_issue: 'statusWarning',
  degraded_performance: 'statusWarning',
  partial_outage: 'statusWarning',
  major_outage: 'statusDanger',
  monitoring: 'statusWarning',
  maintenance: 'accent',
  unknown: 'foregroundMuted',
};

/** The colour a service state is drawn in; muted for a state not listed. */
export function stateColorOf(theme: UsageTheme, state: string): string {
  return theme.colors[STATE_COLOR_KEYS[state] ?? 'foregroundMuted'];
}

/** A provider's status lamp: a dot in its state's colour. */
export function StatusLamp({ theme, state }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The display state.
  state: string;
}): ReactElement {
  return (
    <View
      style={{
        width: LAMP_DIAMETER,
        height: LAMP_DIAMETER,
        borderRadius: LAMP_DIAMETER / 2,
        backgroundColor: stateColorOf(theme, state),
      }}
    />
  );
}

/** The fill colour of a rating: the app's meter colours. */
function fillColorOf(theme: UsageTheme, tone: UsageTone): string {
  switch (tone) {
    case 'warning':
      return theme.colors.statusWarning;
    case 'danger':
      return theme.colors.statusDanger;
    default:
      return theme.colors.statusSuccess;
  }
}

/** A window's share as a bar coloured by its rating. The caller sizes the track's width. */
export function UsageMeter({ theme, percent, tone, elapsedPercent, segment }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The share used, from 0 to 100.
  percent: number;

  // Position of the current time within the reset interval.
  elapsedPercent: number | null;

  // The window's rating.
  tone: UsageTone;

  // Only the outer edge of a divided meter is rounded.
  segment?: 'top' | 'bottom';
}): ReactElement {
  const corners = {
    borderTopLeftRadius: (segment === 'bottom' ? 0 : METER_RADIUS),
    borderTopRightRadius: (segment === 'bottom' ? 0 : METER_RADIUS),
    borderBottomLeftRadius: (segment === 'top' ? 0 : METER_RADIUS),
    borderBottomRightRadius: (segment === 'top' ? 0 : METER_RADIUS),
  };
  return (
    <View
      style={{
        height: (segment === undefined ? METER_HEIGHT : METER_HEIGHT / 2),
        ...corners,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <View
        style={{
          width: `${clampPercent(percent)}%`,
          height: '100%',
          ...corners,
          backgroundColor: fillColorOf(theme, tone),
        }}
      />
      {elapsedPercent !== null && (
        <View
          pointerEvents='none'
          style={{
            position: 'absolute',
            left: `${elapsedPercent}%`,
            marginLeft: -2,
            top: (segment === 'bottom' ? 0 : -3),
            bottom: (segment === 'top' ? 0 : -3),
            width: 4,
            backgroundColor: '#ffffff',
            borderWidth: 1,
            borderTopWidth: (segment === 'bottom' ? 0 : 1),
            borderBottomWidth: (segment === 'top' ? 0 : 1),
            borderColor: '#252525',
            borderRadius: 1,
          }}
        />
      )}
    </View>
  );
}

/** A source's icon: its own SVG, else a gauge. */
export function UsageSourceIcon({ svg, size, color }: {
  // The source's SVG, or null for none.
  svg: string | null;

  // The icon's size.
  size: number;

  // The icon's colour, for a gauge and for `currentColor` in an SVG.
  color: string;
}): ReactElement {
  if (svg === null) {
    return <Icon name='Gauge' size={size} color={color} />;
  }

  return <Icon icon={{ svg }} size={size} color={color} />;
}

/** Pause at both ends so the first and last words can be read in full. */
const INCIDENT_PAUSE_MS = 1200;
const INCIDENT_SPEED = 28;

/** Measure the unconstrained text inside the fixed viewport, then pan only the overflow. */
function IncidentTicker({ text, color }: {
  // Localized incident state and elapsed time.
  text: string;

  // Severity color from the current theme.
  color: string;
}): ReactElement {
  const offset = useRef(new Animated.Value(0)).current;
  const [overflow, setOverflow] = useState(0);

  useEffect(() => {
    offset.setValue(0);
    if (overflow <= 0) {
      return;
    }

    const move = (toValue: number): Animated.CompositeAnimation => Animated.timing(offset, {
      toValue,
      delay: INCIDENT_PAUSE_MS,
      duration: Math.round(overflow * 1000 / INCIDENT_SPEED),
      easing: Easing.linear,
      isInteraction: false,
      useNativeDriver: false,
    });
    const animation = Animated.loop(Animated.sequence([move(-overflow), move(0)]));
    animation.start();
    return () => animation.stop();
  }, [offset, overflow]);

  return (
    <ScrollView
      horizontal
      scrollEnabled={false}
      showsHorizontalScrollIndicator={false}
      style={{ width: INCIDENT_WIDTH, flexGrow: 0, flexShrink: 0, overflow: 'hidden' }}
      onContentSizeChange={(width) => setOverflow(Math.max(0, Math.ceil(width) - INCIDENT_WIDTH))}
    >
      <Animated.View style={{ transform: [{ translateX: offset }] }}>
        <Text numberOfLines={1} style={{ color, fontSize: PERCENT_FONT_SIZE }}>{text}</Text>
      </Animated.View>
    </ScrollView>
  );
}

/** Desktop uses the sidebar icon slot. Compact layouts mount this line directly in a button. */
export function UsageLine(_props: Partial<PluginIconProps>): ReactElement | null {
  const input = useContext(UsageLineContext);
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  if (input === null) {
    return null;
  }

  const { theme, sources, isCompact } = input;
  const rowSize = { flex: 1, minWidth: 0 };
  const meterSize = { flexGrow: 1, flexBasis: MIN_METER_WIDTH, minWidth: MIN_METER_WIDTH };
  return (
    <View style={{ ...rowSize, flexDirection: 'row', alignItems: 'center', gap: SOURCE_GAP }}>
      {sources.map((source) => (
        <View
          key={source.key}
          style={{ ...rowSize, flexDirection: 'row', alignItems: 'center', gap: ICON_TO_WINDOW_GAP }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: ICON_TO_ERROR_GAP }}>
            <UsageSourceIcon svg={source.icon} size={SOURCE_ICON_SIZE} color={theme.colors.foregroundMuted} />
            {source.status !== null && <StatusLamp theme={theme} state={source.status.state} />}
            {source.hasError && <Icon name='TriangleAlert' size={ERROR_ICON_SIZE} color={theme.colors.statusDanger} />}
          </View>
          {source.status !== null && source.status.text !== null && (
            <IncidentTicker
              key={source.status.state}
              text={source.status.text}
              color={stateColorOf(theme, source.status.state)}
            />
          )}
          {source.windows.map((reading, index) => {
            if (index % 2 !== 0) {
              return null;
            }

            const pair = source.windows.slice(index, index + 2);
            return (
              <Fragment key={reading.key}>
                <View style={meterSize}>
                  {pair.map((item, position) => (
                    <UsageMeter
                      key={item.key}
                      theme={theme}
                      percent={item.percent}
                      tone={item.tone}
                      elapsedPercent={elapsedPercentOf(item.reading, nowMs)}
                      segment={(pair.length === 1 ? undefined : (position === 0 ? 'top' : 'bottom'))}
                    />
                  ))}
                </View>
                {(
                  isCompact ?
                  (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: WINDOW_GAP, flexShrink: 1 }}>
                      {pair.map((item) => (
                        <Text
                          key={item.key}
                          style={{ color: theme.colors.foreground, fontSize: PERCENT_FONT_SIZE, flexShrink: 1 }}
                        >
                          {[item.percentText, item.rowLabel, item.resetText].filter(Boolean).join(' ')}
                        </Text>
                      ))}
                    </View>
                  ) :
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={{ flexGrow: 0, flexShrink: 1, minWidth: 0 }}
                    contentContainerStyle={{ alignItems: 'center', gap: WINDOW_GAP }}
                  >
                    {pair.map((item) => (
                      <Text
                        key={item.key}
                        numberOfLines={1}
                        style={{ fontSize: PERCENT_FONT_SIZE, fontVariant: ['tabular-nums'], color: theme.colors.foreground }}
                      >
                        {item.percentText} {item.rowLabel}
                        {item.resetText !== '' && (
                          <Text style={{ color: theme.colors.foregroundMuted }}> {item.resetText}</Text>
                        )}
                      </Text>
                    ))}
                  </ScrollView>
                )}
              </Fragment>
            );
          })}
        </View>
      ))}
    </View>
  );
}
