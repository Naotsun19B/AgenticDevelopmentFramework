import type { PluginClientContext } from '@getpaseo/plugin/client';

import { FoldersPanel } from './client/folders-panel';
import { messages } from './client/translations';
import { fileSearch } from './shared/contracts';
import { FILE_ATTACHMENT_SOURCE_ID } from './shared/file-attachment';
import { watchOpenOnCreate } from './client/vendored-modules/open-on-create/open-on-create';

/** The panel's ID, which the Command Center item opens. */
const PANEL_ID = 'folders';

/**
 * Adds the Folders panel to the Explorer, beside Files and Changes, and a
 * Command Center item that opens it there. Opens the panel by itself in a
 * workspace that workspace-bootstrap created for a newly added project, after
 * the Q&A panel, so Folders is the tab in front. Adds Folders as a source of
 * composer attachments, for the tree's "Add to chat".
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

  // The tree's "Add to chat" attaches files under this source, which also lets the composer's
  // attachment picker find files in the roots of the open Folders panels.
  const removeAttachmentSource = client.addAttachmentSource({
    id: FILE_ATTACHMENT_SOURCE_ID,
    title: messages.message('panel.title'),
    icon: 'FolderTree',
    pickerTitle: messages.message('panel.title'),
    searchPlaceholder: messages.message('menu.searchFiles'),
    search: fileSearch,
  });

  return () => {
    stopOpenOnCreate();
    void removeAttachmentSource();
    void removePanel();
    void removeCommand();
  };
}
