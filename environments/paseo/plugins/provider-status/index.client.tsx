import type { PluginCleanup } from '@getpaseo/plugin';
import {
  type PluginClientContext,
  type PluginSidebarItemProps,
  type PluginText,
  useTranslation,
} from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useMemo, useSyncExternalStore } from 'react';
import { Pressable } from 'react-native';

import { arrangeReports, mobileRowsOf, resolvePinnedUsage } from './client/pinned';
import { providerDetailsOf } from './client/provider-details';
import { messages } from './client/translations';
import { updateCardsOf } from './client/update-card';
import { UsageLine, UsageLineContext } from './client/usage-line';
import {
  DEFAULT_SETTINGS,
  type ProviderStatusSnapshot,
  providerStatusRefresh,
  providerStatusWatch,
} from './shared/contracts';
import { registerMeter } from './client/vendored-modules/sidebar-meters/register';

/** The start of each provider row's ID; the usage source's ID follows. */
const ITEM_ID_PREFIX = 'provider-status-';

/** The ID of the update cards' item; no provider row can have it. */
const UPDATES_ITEM_ID = 'provider-updates';

/** The latest snapshot and the components drawing it, shared by the row and its popover. */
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

  return function ProviderStatusRow({ openPopover, theme, layout }: PluginSidebarItemProps): ReactElement | null {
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

    // Use the full row for the meter and text on touch screens.
    if (layout.compact || layout.platform !== 'web') {
      return (
        <>
          {mobileRowsOf(sources).map(({ source, label }) => (
            <Pressable
              key={source.key}
              accessibilityRole='button'
              accessibilityLabel={label}
              onPress={() => openPopover(ProviderDetails)}
              style={{
                alignSelf: 'stretch',
                flexDirection: 'row',
                alignItems: 'center',
                minHeight: 44,
                paddingHorizontal: 12,
                paddingVertical: 6,
              }}
            >
              <UsageLineContext.Provider value={{ theme, sources: [source], isCompact: true }}>
                <UsageLine />
              </UsageLineContext.Provider>
            </Pressable>
          ))}
        </>
      );
    }

    // On desktop the icon slot draws the whole line.
    return (
      <UsageLineContext.Provider value={lineInput}>
        <SidebarRow icon={UsageLine} label='' onPress={() => openPopover(ProviderDetails)} />
      </UsageLineContext.Provider>
    );
  };
}

/**
 * Adds a responsive sidebar row per connected provider with its usage and service
 * status on one line. The windows the rows show are chosen in Plugin Settings,
 * which writes the settings file the daemon side follows. A row
 * is registered when its provider first appears in the usage reports, so each
 * one is listed under its own title in Settings > Sidebar, where the user shows
 * or hides it on each device. The daemon side reads the usage reports and the
 * status pages, so the client only draws what it streams. The rows replace the
 * app's own Usage row, which is turned off in Settings > Sidebar as well; a
 * plugin cannot change those settings.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store: SnapshotStore = {
    current: { reports: [], statuses: [], updates: [], settings: DEFAULT_SETTINGS, fetchedAt: null, error: null },
    listeners: new Set(),
  };

  // Registered before the provider rows, so the cards sit above them, near the app's own update card.
  const removeUpdates = registerMeter(client, {
    id: UPDATES_ITEM_ID,
    title: messages.message('updates.itemTitle'),
    Component: updateCardsOf(client, () => useSnapshot(store).updates),
  });

  // The remover of each registered provider row, keyed by its usage source's ID.
  const removeItems = new Map<string, PluginCleanup>();

  // Registers a row for each provider the reports name that has none yet, in card order.
  const registerNewProviders = (snapshot: ProviderStatusSnapshot): void => {
    for (const report of arrangeReports(snapshot.reports)) {
      if (removeItems.has(report.sourceId)) {
        continue;
      }

      removeItems.set(report.sourceId, registerMeter(client, {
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

  return () => {
    subscription();
    void removeUpdates();
    for (const removeItem of removeItems.values()) {
      void removeItem();
    }

    removeItems.clear();
  };
}
