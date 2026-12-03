import type { PluginCleanup } from '@getpaseo/plugin';
import {
  type PluginClientContext,
  type PluginSidebarItemProps,
  type PluginText,
  useTranslation,
} from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useMemo, useSyncExternalStore } from 'react';

import { arrangeReports, resolvePinnedUsage } from './client/pinned';
import { providerDetailsOf } from './client/provider-details';
import { type SaveOutcome, settingsScreenOf } from './client/settings-screen';
import { messages } from './client/translations';
import { UsageLine, UsageLineContext } from './client/usage-line';
import {
  DEFAULT_SETTINGS,
  type ProviderStatusSettings,
  type ProviderStatusSnapshot,
  providerStatusRefresh,
  providerStatusSaveSettings,
  providerStatusWatch,
} from './shared/contracts';

/** The start of each provider row's ID; the usage source's ID follows. */
const ITEM_ID_PREFIX = 'provider-status-';

/** The settings tab's icon under Settings > Plugins. */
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

/** A provider row's ID: the usage source's ID in the characters an item ID may hold. */
function itemIdOf(sourceId: string): string {
  return `${ITEM_ID_PREFIX}${sourceId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/** A provider row's title in Settings > Sidebar, where the user shows or hides it. */
function itemTitleOf(sourceLabel: string): PluginText {
  return messages.message('sidebar.itemTitle', { source: sourceLabel });
}

/** One provider's sidebar footer row and the details it opens. */
function providerItem(
  store: SnapshotStore,
  client: PluginClientContext,
  sourceId: string,
): (props: PluginSidebarItemProps) => ReactElement | null {
  const refresh = async (): Promise<boolean> => {
    try {
      const result = await client.rpc(providerStatusRefresh, {});
      return result.isRefreshed;
    } catch {
      return false;
    }
  };
  const ProviderDetails = providerDetailsOf(() => useSnapshot(store), refresh, sourceId);

  return function ProviderStatusRow({ openPopover, theme }: PluginSidebarItemProps): ReactElement | null {
    const { t, locale } = useTranslation(messages);
    const snapshot = useSnapshot(store);
    const sources = useMemo(
      () => resolvePinnedUsage(
        snapshot.reports.filter((report) => report.sourceId === sourceId),
        snapshot.statuses,
        snapshot.settings,
        t,
        locale,
      ),
      [snapshot.reports, snapshot.statuses, snapshot.settings, t, locale],
    );
    const lineInput = useMemo(() => ({ theme, sources }), [theme, sources]);

    // Nothing while the provider has neither a window nor a status to show, as
    // the app's own Usage row; a provider no longer connected keeps its row
    // registered but draws nothing.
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
 * Adds a sidebar footer row per connected provider with its usage and service
 * status on one line, and a settings tab for the windows the rows show. A row
 * is registered when its provider first appears in the usage reports, so each
 * one is listed under its own title in Settings > Sidebar, where the user shows
 * or hides it on each device. The daemon side reads the usage reports and the
 * status pages, so the client only draws what it streams. The rows replace the
 * app's own Usage row, which is turned off in Settings > Sidebar as well; a
 * plugin cannot change those settings.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store: SnapshotStore = {
    current: { reports: [], statuses: [], settings: DEFAULT_SETTINGS, fetchedAt: null, error: null },
    listeners: new Set(),
  };

  // The remover of each registered provider row, keyed by its usage source's ID.
  const removeItems = new Map<string, PluginCleanup>();

  // Registers a row for each provider the reports name that has none yet, in card order.
  const registerNewProviders = (snapshot: ProviderStatusSnapshot): void => {
    for (const report of arrangeReports(snapshot.reports)) {
      if (removeItems.has(report.sourceId)) {
        continue;
      }

      removeItems.set(report.sourceId, client.addSidebarFooterItem({
        id: itemIdOf(report.sourceId),
        title: itemTitleOf(report.sourceLabel),
        Component: providerItem(store, client, report.sourceId),
      }));
    }
  };

  const subscription = client.subscribe(providerStatusWatch, {}, (snapshot) => {
    publish(store, snapshot);
    registerNewProviders(snapshot);
  });

  const save = async (settings: ProviderStatusSettings): Promise<SaveOutcome> => {
    try {
      const result = await client.rpc(providerStatusSaveSettings, settings);
      publish(store, { ...store.current, settings: result.settings });
      return { settings: result.settings, reason: result.reason };
    } catch (error) {
      return { settings: store.current.settings, reason: (error instanceof Error ? error.message : String(error)) };
    }
  };

  const removeSettings = client.addSettingsScreen({
    id: 'provider-status',
    title: messages.message('settings.title'),
    icon: SETTINGS_ICON,
    Component: settingsScreenOf(() => useSnapshot(store).settings, save),
  });

  return () => {
    subscription();
    for (const removeItem of removeItems.values()) {
      void removeItem();
    }

    removeItems.clear();
    void removeSettings();
  };
}
