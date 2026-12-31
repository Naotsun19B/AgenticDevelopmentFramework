// Where the Features panel sits. It can live in a main pane or in the Explorer sidebar, and what it
// draws and where it opens documents depend on which one holds it.

import type { PluginWorkspaceLayoutState } from '@getpaseo/plugin/client';

/** Whether the tab is in the Explorer while the Explorer is shown. */
export function isInExplorer(state: PluginWorkspaceLayoutState, tabId: string): boolean {
  return state.panes.some((pane) => pane.kind === 'explorer' && pane.tabIds.includes(tabId));
}

/**
 * The main pane that holds a tab of the panel, or null when none does. The Explorer does not count,
 * because it refuses the document tab.
 */
export function mainPaneIdOf(state: PluginWorkspaceLayoutState, panelId: string): string | null {
  const mainPaneIds = new Set(state.panes.filter((pane) => pane.kind === 'main').map((pane) => pane.id));
  const panelTab = state.tabs.find((layoutTab) => (
    layoutTab.panelId === panelId &&
    layoutTab.paneId !== null &&
    mainPaneIds.has(layoutTab.paneId)
  ));

  return panelTab?.paneId ?? null;
}
