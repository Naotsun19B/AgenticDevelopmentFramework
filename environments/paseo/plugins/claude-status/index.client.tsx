import type {
  PluginClientContext,
  PluginIconProps,
  PluginPopoverProps,
  PluginSidebarItemProps,
} from '@getpaseo/plugin/client';
import { Markdown, ScrollView, SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ComponentType, type ReactElement, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';

import { type ClaudeStatusView, claudeStatusWatch } from './shared/contracts';

/** The row's registered title, shown in Settings > Sidebar. */
const ITEM_TITLE = 'Claude status';

/** Where the status page lives; linked under the details. */
const STATUS_PAGE_URL = 'https://status.claude.com/';

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high.
 */
const POPOVER_SIZE = { width: 380, maxHeight: 400 } as const;

/** The theme colour the state is written in; mirrors the extension's status bar colours. */
type LampColor = 'statusSuccess' | 'statusWarning' | 'statusDanger' | 'accent' | 'foregroundMuted';

/** The state colour for each display state: green when fine, yellow when troubled, red on a major outage. */
const STATE_LAMP_COLORS: Readonly<Record<string, LampColor>> = {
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

/** The heading before the state, as the extension's status bar entry reads. */
const HEADING = 'Claude: ';

/** The font size of the row's labels (the app's `fontSize.base`). */
const LABEL_FONT_SIZE = 14;

/** The share of the icon slot the lamp fills. */
const LAMP_SCALE = 0.7;

/** The gap between the lamp and the heading (the row's own icon-to-label gap). */
const LAMP_GAP = 8;

/** The icon of each colour and state text, made once so a redraw keeps the same component. */
const statusIcons = new Map<string, ComponentType<PluginIconProps>>();

/**
 * The row's whole content drawn in its icon slot: a dot and the state in the
 * state's colour, after the heading in the colour the row hands its icon (muted,
 * or bright while hovered, as the row's own label). The row offers no colour for
 * its label and puts its trailing slot on the far right, so the state is drawn
 * here to sit right after the heading.
 */
function statusIconOf(stateColor: string, stateText: string): ComponentType<PluginIconProps> {
  const key = `${stateColor}|${stateText}`;
  const cached = statusIcons.get(key);
  if (cached !== undefined) {
    return cached;
  }

  function StatusLine({ size, color }: PluginIconProps): ReactElement {
    const diameter = Math.round(size * LAMP_SCALE);
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: diameter, height: diameter, borderRadius: diameter / 2, backgroundColor: stateColor }} />
        </View>
        <Text numberOfLines={1} style={{ marginLeft: LAMP_GAP, fontSize: LABEL_FONT_SIZE, color }}>
          {HEADING}
          <Text style={{ color: stateColor }}>{stateText}</Text>
        </Text>
      </View>
    );
  }

  statusIcons.set(key, StatusLine);
  return StatusLine;
}

/** The latest view and the components drawing it, shared by the row and its popover. */
interface ViewStore {
  // The latest view, or the one shown until the daemon answers.
  current: ClaudeStatusView;

  // The redraw callbacks of the mounted components.
  listeners: Set<() => void>;
}

/** Draws the store's latest view, redrawing on each new one. */
function useStatusView(store: ViewStore): ClaudeStatusView {
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.current,
  );
}

/** The sidebar footer row and the details it opens. */
function statusItem(store: ViewStore): (props: PluginSidebarItemProps) => ReactElement {
  function StatusDetails({ theme, layout }: PluginPopoverProps): ReactElement {
    const view = useStatusView(store);
    return (
      <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
        <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12) }}>
          <Markdown>{`${view.markdown}\n\n[Open status.claude.com](${STATUS_PAGE_URL})`}</Markdown>
        </ScrollView>
      </View>
    );
  }

  return function ClaudeStatusRow({ openPopover, theme }: PluginSidebarItemProps): ReactElement {
    const view = useStatusView(store);
    const stateColor = theme.colors[STATE_LAMP_COLORS[view.state] ?? 'foregroundMuted'];
    const stateText = (view.label.startsWith(HEADING) ? view.label.slice(HEADING.length) : view.label);

    // The label stays empty: the icon slot draws the heading and the state.
    return (
      <SidebarRow
        icon={statusIconOf(stateColor, stateText)}
        label=''
        onPress={() => openPopover(StatusDetails)}
      />
    );
  };
}

/**
 * Adds a sidebar footer row with the Claude service status, the counterpart of
 * the claude-status-monitor extension's status bar entry; pressing it opens the
 * same details the extension shows as its tooltip. The daemon runs the monitor,
 * so the row only draws what it streams.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store: ViewStore = {
    current: { state: 'checking', label: 'Claude: Checking', markdown: '**Claude Status**\n\nStarting...' },
    listeners: new Set(),
  };

  const subscription = client.subscribe(claudeStatusWatch, {}, (view) => {
    store.current = view;
    for (const listener of store.listeners) {
      listener();
    }
  });

  const removeItem = client.addSidebarFooterItem({
    id: 'claude-status',
    title: ITEM_TITLE,
    Component: statusItem(store),
  });

  return () => {
    subscription();
    void removeItem();
  };
}
