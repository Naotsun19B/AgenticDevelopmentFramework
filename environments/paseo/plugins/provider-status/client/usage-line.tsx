// The row's one line, drawn as Paseo's own Usage row draws it: each account's
// icon, then per window a meter, the percent and the window's name. The percent
// and the name sit in slots of a fixed width, measured from `100%` and
// `Session`, so every meter of a row gets the same width and the columns line
// up from row to row; a longer name is cut short with an ellipsis. Off-screen
// copies measure the line with names, bare periods and percents alone; the
// richest layout that fits is shown. Unlike the app's row, which greys its meters out, each meter is
// coloured by its window's rating: green, then yellow from 70%, red past 90%.
// A provider with a status page also gets a lamp after its icon, coloured by its
// service state, and the state's name while something is wrong.

import type { PluginIconProps, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { createContext, Fragment, type ReactElement, useCallback, useContext, useState } from 'react';
import { type LayoutChangeEvent, Text, type TextStyle, View } from 'react-native';

import type { UsageTone } from '../shared/contracts';
import {
  choosePinnedUsageLayout,
  clampPercent,
  elapsedPercentOf,
  METER_GAP,
  MIN_METER_WIDTH,
  type PinnedUsageLayout,
  type PinnedUsageSource,
  type PinnedUsageWidths,
  type PinnedUsageWindow,
} from './pinned';

/** The app's theme, as the host hands it to a plugin. */
export type UsageTheme = PluginSidebarItemProps['theme'];

/** What the line draws, handed down past the host's row, which passes its icon only a size and a colour. */
export interface UsageLineInput {
  /** The colours to draw with. */
  theme: UsageTheme;

  /** The accounts and windows to show. */
  sources: readonly PinnedUsageSource[];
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

/** The text the percent slot is sized to: the widest percent. */
const PERCENT_SLOT_REFERENCE = '100%';

/** The text the name slot is sized to: the longest of Paseo's window names. */
const LABEL_SLOT_REFERENCE = 'Session';

/** The type of the percents and the window names, and of the slot references measured from it. */
const SLOT_TEXT_STYLE: TextStyle = { fontSize: PERCENT_FONT_SIZE, fontVariant: ['tabular-nums'] };

/** The gap between a percent and the window's name. */
const PERCENT_TO_LABEL_GAP = 4;

/** Wide enough that nothing inside the measuring copies wraps or shrinks. */
const MEASURE_WIDTH = 10000;

/** The widths before anything is measured. */
const UNMEASURED: PinnedUsageWidths = { available: null, labelsWidth: null, compactWidth: null, percentsWidth: null };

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
export function UsageMeter({ theme, percent, tone, elapsedPercent }: {
  // The colours to draw with.
  theme: UsageTheme;

  // The share used, from 0 to 100.
  percent: number;

  // Position of the current time within the reset interval.
  elapsedPercent: number | null;

  // The window's rating.
  tone: UsageTone;
}): ReactElement {
  return (
    <View
      style={{
        height: METER_HEIGHT,
        borderRadius: METER_RADIUS,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <View
        style={{
          width: `${clampPercent(percent)}%`,
          height: '100%',
          borderRadius: METER_RADIUS,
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
            top: -3,
            bottom: -3,
            width: 4,
            backgroundColor: '#ffffff',
            borderWidth: 1,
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

/** The words after a window's percent in a layout. */
function windowSuffixOf(usageWindow: PinnedUsageWindow, layout: PinnedUsageLayout): string {
  if (layout === 'percents') {
    return '';
  }

  return (layout === 'compact' ? usageWindow.compactLabel : usageWindow.rowLabel);
}

/** The fixed widths of the percent and name slots, or null for each not measured yet. */
interface SlotWidths {
  // The width of `100%`.
  percent: number | null;

  // The width of `Session`.
  label: number | null;
}

/** The line's items as direct children of one row, so every meter shares the leftover width equally. */
function PinnedUsageLine({ input, layout, slots }: {
  // What to draw.
  input: UsageLineInput;

  // How much of each window to draw.
  layout: PinnedUsageLayout;

  // The fixed widths of the percent and name slots.
  slots: SlotWidths;
}): ReactElement {
  const { theme, sources } = input;
  // Bare periods are already short and come into play only when the row is
  // tight, so only the names and the percents beside meters get fixed slots.
  const hasFixedSlots = (layout === 'meters' || layout === 'labels');
  return (
    <>
      {sources.map((source, sourceIndex) => (
        <Fragment key={source.key}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: ICON_TO_ERROR_GAP,
              marginLeft: (sourceIndex === 0 ? 0 : SOURCE_GAP),
            }}
          >
            <UsageSourceIcon svg={source.icon} size={SOURCE_ICON_SIZE} color={theme.colors.foregroundMuted} />
            {(source.status === null ? null : <StatusLamp theme={theme} state={source.status.state} />)}
            {(
              source.status === null || source.status.text === null ?
              null :
              (
                <Text
                  numberOfLines={1}
                  style={{
                    flexShrink: 0,
                    color: stateColorOf(theme, source.status.state),
                    fontSize: PERCENT_FONT_SIZE,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {source.status.text}
                </Text>
              )
            )}
            {(
              source.hasError ?
              <Icon name='TriangleAlert' size={ERROR_ICON_SIZE} color={theme.colors.statusDanger} /> :
              null
            )}
          </View>
          {source.windows.map((usageWindow, windowIndex) => {
            const leadGap = (windowIndex === 0 ? ICON_TO_WINDOW_GAP : WINDOW_GAP);
            const suffix = windowSuffixOf(usageWindow, layout);
            return (
              <Fragment key={usageWindow.key}>
                {(
                  layout === 'meters' ?
                  (
                    <View
                      style={{
                        flexGrow: 1,
                        flexShrink: 1,
                        flexBasis: 0,
                        minWidth: MIN_METER_WIDTH,
                        marginLeft: leadGap,
                        marginRight: METER_GAP,
                      }}
                    >
                      <UsageMeter
                        theme={theme}
                        percent={usageWindow.percent}
                        tone={usageWindow.tone}
                        elapsedPercent={elapsedPercentOf(usageWindow.reading, Date.now())}
                      />
                    </View>
                  ) :
                  null
                )}
                <Text
                  numberOfLines={1}
                  style={{
                    ...SLOT_TEXT_STYLE,
                    flexShrink: 0,
                    marginLeft: (layout === 'meters' ? 0 : leadGap),
                    color: theme.colors.foreground,
                    ...(hasFixedSlots && slots.percent !== null ? { width: slots.percent, textAlign: 'right' as const } : {}),
                  }}
                >
                  {usageWindow.percentText}
                </Text>
                {(
                  suffix === '' ?
                  null :
                  (
                    <Text
                      numberOfLines={1}
                      ellipsizeMode='tail'
                      style={{
                        ...SLOT_TEXT_STYLE,
                        flexShrink: 0,
                        marginLeft: PERCENT_TO_LABEL_GAP,
                        color: theme.colors.foregroundMuted,
                        ...(hasFixedSlots && slots.label !== null ? { width: slots.label } : {}),
                      }}
                    >
                      {suffix}
                    </Text>
                  )
                )}
              </Fragment>
            );
          })}
        </Fragment>
      ))}
    </>
  );
}

/** The width a layout event reports. */
function layoutWidthOf(event: LayoutChangeEvent): number {
  return event.nativeEvent.layout.width;
}

/**
 * The whole line, drawn in the row's icon slot: the host's row offers no other
 * place for content of its own, and the slot is a direct child of the row's
 * button, so the line can take the button's width. The row hands its icon a size
 * and a colour; the line takes its colours from the theme instead.
 */
export function UsageLine(_props: PluginIconProps): ReactElement | null {
  const input = useContext(UsageLineContext);
  const [widths, setWidths] = useState<PinnedUsageWidths>(UNMEASURED);
  const [slots, setSlots] = useState<SlotWidths>({ percent: null, label: null });

  const measure = useCallback((key: keyof PinnedUsageWidths) => (event: LayoutChangeEvent): void => {
    const width = layoutWidthOf(event);
    setWidths((current) => (current[key] === width ? current : { ...current, [key]: width }));
  }, []);

  // Rounded up so a slot never cuts its own reference text by a fraction of a pixel.
  const measureSlot = useCallback((key: keyof SlotWidths) => (event: LayoutChangeEvent): void => {
    const width = Math.ceil(layoutWidthOf(event));
    setSlots((current) => (current[key] === width ? current : { ...current, [key]: width }));
  }, []);

  if (input === null) {
    return null;
  }

  const windowCount = input.sources.reduce((count, source) => count + source.windows.length, 0);
  const layout = choosePinnedUsageLayout(widths, windowCount);
  const measuredStyle = { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center' } as const;

  return (
    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' }}>
      <View
        style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' }}
        onLayout={measure('available')}
      >
        <PinnedUsageLine input={input} layout={layout} slots={slots} />
      </View>
      <View
        style={{ position: 'absolute', top: 0, left: 0, width: MEASURE_WIDTH, opacity: 0 }}
        pointerEvents='none'
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
        aria-hidden
      >
        <View style={measuredStyle}>
          <Text style={SLOT_TEXT_STYLE} onLayout={measureSlot('percent')}>{PERCENT_SLOT_REFERENCE}</Text>
        </View>
        <View style={measuredStyle}>
          <Text style={SLOT_TEXT_STYLE} onLayout={measureSlot('label')}>{LABEL_SLOT_REFERENCE}</Text>
        </View>
        <View style={measuredStyle} onLayout={measure('labelsWidth')}>
          <PinnedUsageLine input={input} layout='labels' slots={slots} />
        </View>
        <View style={measuredStyle} onLayout={measure('compactWidth')}>
          <PinnedUsageLine input={input} layout='compact' slots={slots} />
        </View>
        <View style={measuredStyle} onLayout={measure('percentsWidth')}>
          <PinnedUsageLine input={input} layout='percents' slots={slots} />
        </View>
      </View>
    </View>
  );
}
