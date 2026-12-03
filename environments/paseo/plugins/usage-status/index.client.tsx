import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useMemo, useSyncExternalStore } from 'react';

import { resolvePinnedUsage } from './client/pinned';
import { usageDetailsOf } from './client/usage-details';
import { UsageLine, UsageLineContext } from './client/usage-line';
import { type UsageView, usageRefresh, usageWatch } from './shared/contracts';

/** The row's registered title, shown in Settings > Sidebar. */
const ITEM_TITLE = 'Usage (coloured)';

/** The latest view and the components drawing it, shared by the row and its popover. */
interface ViewStore {
  // The latest view, or the empty one shown until the daemon answers.
  current: UsageView;

  // The redraw callbacks of the mounted components.
  listeners: Set<() => void>;
}

/** Draws the store's latest view, redrawing on each new one. */
function useUsageView(store: ViewStore): UsageView {
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.current,
  );
}

/** The sidebar footer row and the details it opens. */
function usageItem(
  store: ViewStore,
  client: PluginClientContext,
): (props: PluginSidebarItemProps) => ReactElement | null {
  const refresh = async (): Promise<boolean> => {
    try {
      const result = await client.rpc(usageRefresh, {});
      return result.isRefreshed;
    } catch {
      return false;
    }
  };
  const UsageDetails = usageDetailsOf(() => useUsageView(store), refresh);

  return function UsageStatusRow({ openPopover, theme }: PluginSidebarItemProps): ReactElement | null {
    const view = useUsageView(store);
    const sources = useMemo(() => resolvePinnedUsage(view.reports), [view.reports]);
    const lineInput = useMemo(() => ({ theme, sources }), [theme, sources]);

    // Nothing while no window has a share, as the app's own row; the footer's
    // Usage icon still opens the app's Usage modal.
    if (sources.length === 0) {
      return null;
    }

    // The label stays empty: the icon slot draws the whole line.
    return (
      <UsageLineContext.Provider value={lineInput}>
        <SidebarRow icon={UsageLine} label='' onPress={() => openPopover(UsageDetails)} />
      </UsageLineContext.Provider>
    );
  };
}

/**
 * Adds a sidebar footer row with the usage summary, a copy of the app's own
 * Usage row whose meters are coloured by how much of each window is used. The
 * daemon side reads the usage reports, so the row only draws what it streams.
 * The app's own row is turned off in Settings > Sidebar on each device; a plugin
 * cannot change that setting.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store: ViewStore = {
    current: { reports: [], fetchedAt: null, error: null },
    listeners: new Set(),
  };

  const subscription = client.subscribe(usageWatch, {}, (view) => {
    store.current = view;
    for (const listener of store.listeners) {
      listener();
    }
  });

  const removeItem = client.addSidebarFooterItem({
    id: 'usage-status',
    title: ITEM_TITLE,
    Component: usageItem(store, client),
  });

  return () => {
    subscription();
    void removeItem();
  };
}
