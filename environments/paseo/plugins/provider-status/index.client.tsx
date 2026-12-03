import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useMemo, useSyncExternalStore } from 'react';

import { resolvePinnedUsage } from './client/pinned';
import { providerDetailsOf } from './client/provider-details';
import { type SaveOutcome, settingsScreenOf } from './client/settings-screen';
import { UsageLine, UsageLineContext } from './client/usage-line';
import {
  DEFAULT_SETTINGS,
  type ProviderStatusSettings,
  type ProviderStatusSnapshot,
  providerStatusRefresh,
  providerStatusSaveSettings,
  providerStatusWatch,
} from './shared/contracts';

/** The row's registered title, shown in Settings > Sidebar. */
const ITEM_TITLE = 'Provider status';

/** The settings tab's title and icon under Settings > Plugins. */
const SETTINGS_TITLE = 'Provider status';
const SETTINGS_ICON = 'Gauge';

/** The latest snapshot and the components drawing it, shared by the row, its popover and the settings tab. */
interface SnapshotStore {
  // The latest snapshot, or the empty one shown until the daemon answers.
  current: ProviderStatusSnapshot;

  // The redraw callbacks of the mounted components.
  listeners: Set<() => void>;
}

/** Replaces the store's snapshot and redraws every component drawing it. */
function publish(store: SnapshotStore, snapshot: ProviderStatusSnapshot): void {
  store.current = snapshot;
  for (const listener of store.listeners) {
    listener();
  }
}

/** Draws the store's latest snapshot, redrawing on each new one. */
function useSnapshot(store: SnapshotStore): ProviderStatusSnapshot {
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.current,
  );
}

/** The sidebar footer row and the details it opens. */
function providerItem(
  store: SnapshotStore,
  client: PluginClientContext,
): (props: PluginSidebarItemProps) => ReactElement | null {
  const refresh = async (): Promise<boolean> => {
    try {
      const result = await client.rpc(providerStatusRefresh, {});
      return result.isRefreshed;
    } catch {
      return false;
    }
  };
  const ProviderDetails = providerDetailsOf(() => useSnapshot(store), refresh);

  return function ProviderStatusRow({ openPopover, theme }: PluginSidebarItemProps): ReactElement | null {
    const snapshot = useSnapshot(store);
    const sources = useMemo(
      () => resolvePinnedUsage(snapshot.reports, snapshot.statuses, snapshot.settings),
      [snapshot.reports, snapshot.statuses, snapshot.settings],
    );
    const lineInput = useMemo(() => ({ theme, sources }), [theme, sources]);

    // Nothing while no provider has a window or a status to show, as the app's
    // own Usage row; the footer's Usage icon still opens the app's Usage modal.
    if (sources.length === 0) {
      return null;
    }

    // The label stays empty: the icon slot draws the whole line.
    return (
      <UsageLineContext.Provider value={lineInput}>
        <SidebarRow icon={UsageLine} label='' onPress={() => openPopover(ProviderDetails)} />
      </UsageLineContext.Provider>
    );
  };
}

/**
 * Adds a sidebar footer row with each connected provider's usage and service
 * status on one line, and a settings tab for the windows the row shows. The
 * daemon side reads the usage reports and the status pages, so the client only
 * draws what it streams. It replaces the app's own Usage row, which is turned
 * off in Settings > Sidebar on each device; a plugin cannot change that setting.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store: SnapshotStore = {
    current: { reports: [], statuses: [], settings: DEFAULT_SETTINGS, fetchedAt: null, error: null },
    listeners: new Set(),
  };

  const subscription = client.subscribe(providerStatusWatch, {}, (snapshot) => publish(store, snapshot));

  const save = async (settings: ProviderStatusSettings): Promise<SaveOutcome> => {
    try {
      const result = await client.rpc(providerStatusSaveSettings, settings);
      publish(store, { ...store.current, settings: result.settings });
      return { settings: result.settings, reason: result.reason };
    } catch (error) {
      return { settings: store.current.settings, reason: (error instanceof Error ? error.message : String(error)) };
    }
  };

  const removeItem = client.addSidebarFooterItem({
    id: 'provider-status',
    title: ITEM_TITLE,
    Component: providerItem(store, client),
  });

  const removeSettings = client.addSettingsScreen({
    id: 'provider-status',
    title: SETTINGS_TITLE,
    icon: SETTINGS_ICON,
    Component: settingsScreenOf(() => useSnapshot(store).settings, save),
  });

  return () => {
    subscription();
    void removeItem();
    void removeSettings();
  };
}
