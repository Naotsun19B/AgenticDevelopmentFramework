import type { PluginClientContext } from '@getpaseo/plugin/client';

import { FoldersPanel } from './client/folders-panel';

/** The panel's ID, which the Command Center item opens. */
const PANEL_ID = 'folders';

/**
 * Adds the Folders panel to the Explorer, beside Files and Changes, and a
 * Command Center item that opens it there.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removePanel = client.addWorkspacePanel({
    id: PANEL_ID,
    title: 'Folders',
    icon: 'FolderTree',
    locations: ['explorer'],
    Component: FoldersPanel,
  });

  const removeCommand = client.addCommandCenterItem({
    id: 'open-folders',
    title: 'Folders: Add folder to workspace',
    icon: 'FolderTree',
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel(PANEL_ID, { location: 'explorer' });
    },
  });

  return () => {
    void removePanel();
    void removeCommand();
  };
}
