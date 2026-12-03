import type { PluginHostProps } from '@getpaseo/plugin/client';
import type { TextStyle, ViewStyle } from 'react-native';

/** The host theme's palette; every color the panel draws comes from here. */
export type ThemeColors = PluginHostProps['theme']['colors'];

/** The tones a pill or chip can take. */
export type Tone = 'muted' | 'accent' | 'success' | 'warning' | 'danger';

/** Every style the panel's views share, built once per theme and width. */
export interface PanelStyles {
  /** The panel's root view. */
  root: ViewStyle;

  /** Padding of the scrolled content. */
  content: ViewStyle;

  /** The row of view tabs. */
  tabBar: ViewStyle;

  /** One view tab. */
  tab: ViewStyle;

  /** The selected view tab. */
  tabActive: ViewStyle;

  /** A view tab's label. */
  tabLabel: TextStyle;

  /** The selected view tab's label. */
  tabLabelActive: TextStyle;

  /** A bordered block such as a feature or a work order stage. */
  card: ViewStyle;

  /** A card's title. */
  cardTitle: TextStyle;

  /** The cells of a feature card: side by side when wide, stacked when compact. */
  sectionRow: ViewStyle;

  /** One section cell of a feature card. */
  sectionCell: ViewStyle;

  /** A heading above a list. */
  heading: TextStyle;

  /** Ordinary text. */
  text: TextStyle;

  /** Secondary text such as dates and counts. */
  muted: TextStyle;

  /** An ID such as T-101, set apart from the text after it. */
  identifier: TextStyle;

  /** Items laid out on one line that wrap when they run out of room. */
  inline: ViewStyle;

  /** One pressable list row. */
  itemRow: ViewStyle;

  /** The unfolded body under a list row. */
  itemDetail: ViewStyle;

  /** A link-like pressable text. */
  link: TextStyle;

  /** The track of a progress bar. */
  barTrack: ViewStyle;

  /** A notice shown in place of an empty list. */
  notice: TextStyle;

  /** The search box of the Q&A view. */
  searchInput: TextStyle;
}

/** The color a tone paints with. */
export function toneColor(colors: ThemeColors, tone: Tone): string {
  switch (tone) {
    case 'accent':
      return colors.accent;
    case 'success':
      return colors.statusSuccess;
    case 'warning':
      return colors.statusWarning;
    case 'danger':
      return colors.statusDanger;
    default:
      return colors.foregroundMuted;
  }
}

/** Builds the panel's styles for one theme; `isCompact` is true on phones and narrow windows. */
export function createPanelStyles(colors: ThemeColors, isCompact: boolean): PanelStyles {
  const spacing = (isCompact ? 10 : 14);
  return {
    root: { flex: 1, backgroundColor: colors.surface0 },
    content: { padding: spacing, gap: spacing, paddingBottom: spacing * 3 },
    tabBar: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      paddingHorizontal: spacing,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface0,
    },
    tab: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: colors.surface1,
    },
    tabActive: { backgroundColor: colors.accent },
    tabLabel: { color: colors.foreground, fontSize: 13 },
    tabLabelActive: { color: colors.accentForeground, fontWeight: '600' },
    card: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      padding: spacing,
      gap: 8,
      backgroundColor: colors.surface1,
    },
    cardTitle: { color: colors.foreground, fontSize: 15, fontWeight: '600' },
    sectionRow: { flexDirection: (isCompact ? 'column' : 'row'), gap: spacing },
    sectionCell: {
      flex: (isCompact ? undefined : 1),
      minWidth: 0,
      gap: 6,
      padding: 8,
      borderRadius: 6,
      backgroundColor: colors.surface2,
    },
    heading: { color: colors.foreground, fontSize: 13, fontWeight: '600' },
    text: { color: colors.foreground, fontSize: 13, lineHeight: 19 },
    muted: { color: colors.foregroundMuted, fontSize: 12 },
    identifier: { color: colors.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] },
    inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
    itemRow: { flexDirection: 'row', gap: 6, paddingVertical: 4, alignItems: 'flex-start' },
    itemDetail: {
      marginLeft: 18,
      marginBottom: 6,
      paddingLeft: 8,
      borderLeftWidth: 2,
      borderLeftColor: colors.border,
      gap: 4,
    },
    link: { color: colors.accent, fontSize: 12 },
    barTrack: { height: 4, borderRadius: 2, backgroundColor: colors.surface0, overflow: 'hidden' },
    notice: { color: colors.foregroundMuted, fontSize: 13, paddingVertical: 8 },
    searchInput: {
      color: colors.foreground,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
      fontSize: 13,
      backgroundColor: colors.surface1,
    },
  };
}
