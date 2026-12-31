import type { PluginClientContext } from '@getpaseo/plugin/client';

import { DocumentReaderPanel } from './client/document-reader';
import { DOCUMENT_PANEL_ID, FEATURES_PANEL_ID } from './client/document-request';
import { createFeaturesPanel } from './client/features-panel';
import { QaPanel } from './client/qa-panel';
import { requestQaFeature } from './client/qa-request';
import { messages } from './client/translations';
import { watchOpenOnCreate } from './client/vendored-modules/open-on-create/open-on-create';

/** The panel's ID, shared by its registration and everything that opens it. */
const PANEL_ID = FEATURES_PANEL_ID;

/** The panel's Lucide icon. */
const PANEL_ICON = 'LayoutList';

/** The Q&A panel's ID and Lucide icon. */
const QA_PANEL_ID = 'qa-history';
const QA_PANEL_ICON = 'MessagesSquare';

/** The document tab's Lucide icon. */
const DOCUMENT_PANEL_ICON = 'FileText';

/**
 * Adds the Features panel, which can sit in a workspace tab or in the Explorer, and a
 * Command Center item that opens it. Also adds the Q&A panel to the Explorer, beside
 * Files and Folders, for every workspace, with its own Command Center item: the log is
 * kept whether or not the workspace has an .ai-work folder. Paseo removes every
 * registration when the plugin stops. In a workspace that workspace-bootstrap created
 * for a newly added project, the Q&A panel opens by itself in the Explorer, before
 * Folders. A document chosen in either panel opens in a document tab among the Features
 * tab's tabs, or in the focused pane when no Features tab is open.
 */
export default function contribute(client: PluginClientContext): () => void {
  // A feature card's Q&A link opens the Q&A panel narrowed to that feature.
  const openQa = (workspaceId: string, feature: string | null): void => {
    requestQaFeature(workspaceId, feature);
    client.openPanel(QA_PANEL_ID, { workspaceId, location: 'explorer' });
  };

  client.addWorkspacePanel({
    id: PANEL_ID,
    title: messages.message('panel.featuresTitle'),
    icon: PANEL_ICON,
    locations: ['workspace', 'explorer'],
    Component: createFeaturesPanel(openQa, (selector) => client.composers(selector)),
  });
  client.addCommandCenterItem({
    id: 'open-features',
    title: messages.message('commands.openFeatures'),
    icon: PANEL_ICON,
    keywords: ['features', 'ai-work', 'workorder', '機能'],
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel(PANEL_ID);
    },
  });

  client.addWorkspacePanel({
    id: DOCUMENT_PANEL_ID,
    title: messages.message('panel.documentTitle'),
    icon: DOCUMENT_PANEL_ICON,
    Component: DocumentReaderPanel,
  });

  client.addWorkspacePanel({
    id: QA_PANEL_ID,
    title: messages.message('panel.qaTitle'),
    icon: QA_PANEL_ICON,
    locations: ['explorer'],
    Component: QaPanel,
  });
  client.addCommandCenterItem({
    id: 'open-qa-history',
    title: messages.message('commands.openQa'),
    icon: QA_PANEL_ICON,
    keywords: ['qa', 'q&a', 'question', 'history', 'askuserquestion'],
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel(QA_PANEL_ID, { location: 'explorer' });
    },
  });

  // Opens the Q&A panel in a new workspace's Explorer before Folders, so Folders ends in front.
  return watchOpenOnCreate(client, 'qa-history', (workspaceId) => {
    client.openPanel(QA_PANEL_ID, { workspaceId, location: 'explorer' });
  });
}
