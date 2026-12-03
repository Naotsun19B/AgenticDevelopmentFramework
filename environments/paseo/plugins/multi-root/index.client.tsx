import type { PluginClientContext } from '@getpaseo/plugin/client';

import { FoldersPanel } from './client/folders-panel';
import { messages } from './client/translations';
import { watchOpenOnCreate } from './client/vendored-modules/open-on-create/open-on-create';

/** The panel's ID, which the Command Center item opens. */
const PANEL_ID = 'folders';

/**
 * Adds the Folders panel to the Explorer, beside Files and Changes, and a
 * Command Center item that opens it there. Opens the panel by itself in a
 * workspace that workspace-bootstrap created for a newly added project, after
 * the Q&A panel, so Folders is the tab in front.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removePanel = client.addWorkspacePanel({
    id: PANEL_ID,
    title: messages.message('panel.title'),
    icon: 'FolderTree',
    locations: ['explorer'],
    Component: FoldersPanel,
  });

  const removeCommand = client.addCommandCenterItem({
    id: 'open-folders',
    title: messages.message('command.openFolders'),
    icon: 'FolderTree',
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel(PANEL_ID, { location: 'explorer' });
    },
  });

  const stopOpenOnCreate = watchOpenOnCreate(client, 'folders', (workspaceId) => {
    client.openPanel(PANEL_ID, { workspaceId, location: 'explorer' });
  });

  return () => {
    stopOpenOnCreate();
    void removePanel();
    void removeCommand();
  };
}
