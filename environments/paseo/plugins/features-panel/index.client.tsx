import type { PluginButtonRegistration, PluginClientContext, PluginText } from '@getpaseo/plugin/client';
import { Dimensions } from 'react-native';

import { DocumentReaderPanel } from './client/document-reader';
import { DOCUMENT_PANEL_ID, FEATURES_PANEL_ID } from './client/document-request';
import { createFeaturesPanel } from './client/features-panel';
import { featuresLocationFor } from './client/panel-placement';
import { QaPanel } from './client/qa-panel';
import { requestQaFeature } from './client/qa-request';
import { messages } from './client/translations';
import { watchOpenOnCreate } from './client/vendored-modules/open-on-create/open-on-create';
import { aiWorkPresence } from './shared/contracts';

/** The panel's ID, shared by its registration and everything that opens it. */
const PANEL_ID = FEATURES_PANEL_ID;

/** The panel's Lucide icon. */
const PANEL_ICON = 'LayoutList';

/** The Q&A panel's ID and Lucide icon. */
const QA_PANEL_ID = 'qa-history';
const QA_PANEL_ICON = 'MessagesSquare';

/** The document tab's Lucide icon. */
const DOCUMENT_PANEL_ICON = 'FileText';

/** How many workspaces one page of the listing asks for. */
const WORKSPACE_PAGE_LIMIT = 200;

/** How long workspace updates settle before the header buttons are refreshed. */
const REFRESH_DELAY_MS = 1000;

/**
 * A header button's ID for a workspace, such as "features-..." or "qa-...". The app
 * accepts only lowercase letters, digits and hyphens, while workspace IDs hold underscores.
 */
function buttonIdOf(prefix: string, workspaceId: string): string {
  return `${prefix}-${workspaceId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/**
 * Adds the Features panel, which can sit in a workspace tab or in the Explorer, a
 * Command Center item that opens it, and a header button on each workspace with an
 * .ai-work folder. The button opens the panel in the Explorer on a phone and in a
 * workspace tab elsewhere; a panel already open stays where it is. Also adds the Q&A
 * panel to the Explorer, beside Files and Folders, for every workspace, with a
 * Command Center item and a header button on each workspace with a Q&A log: the
 * log is kept whether or not the workspace has an .ai-work folder. The phone app's
 * new-tab menu offers only agents and terminals, and it has no Command Center, so
 * the header buttons (listed under Workspace actions on a phone) are how a phone
 * opens the panels. Paseo 0.18.1's phone app can run another workspace's button
 * when several workspaces have one (seen with test workspaces sharing a folder);
 * the desktop app runs the right one. Paseo removes every registration when the
 * plugin stops. In a workspace that workspace-bootstrap created for a newly added
 * project, the Q&A panel opens by itself in the Explorer, before Folders. A
 * document chosen in either panel opens in a document tab among the Features tab's
 * tabs, or in the focused pane when no Features tab is open.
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
  const stopOpenOnCreate = watchOpenOnCreate(client, 'qa-history', (workspaceId) => {
    client.openPanel(QA_PANEL_ID, { workspaceId, location: 'explorer' });
  });

  // The Features button of each workspace with an .ai-work folder, by workspace ID.
  const featuresButtons = new Map<string, PluginButtonRegistration<PluginText>>();

  // The Q&A button of each workspace with a Q&A log, by workspace ID.
  const qaButtons = new Map<string, PluginButtonRegistration<PluginText>>();

  // The pending refresh, so a burst of workspace updates refreshes once.
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  // Set once the plugin stops, so a refresh in flight adds nothing afterwards.
  let isStopped = false;

  // Adds the buttons `wanted` lists and removes the rest.
  const syncButtons = (
    buttons: Map<string, PluginButtonRegistration<PluginText>>,
    wanted: ReadonlySet<string>,
    addButton: (workspaceId: string) => PluginButtonRegistration<PluginText>,
  ): void => {
    for (const workspaceId of wanted) {
      if (!buttons.has(workspaceId)) {
        buttons.set(workspaceId, addButton(workspaceId));
      }
    }

    for (const [workspaceId, registration] of buttons) {
      if (!wanted.has(workspaceId)) {
        registration.remove();
        buttons.delete(workspaceId);
      }
    }
  };

  const refresh = async (): Promise<void> => {
    const directories = new Map<string, string>();
    let cursor: string | undefined;
    do {
      const listing = await client.paseo.workspaces.list({ page: { limit: WORKSPACE_PAGE_LIMIT, cursor } });
      for (const workspace of listing.entries) {
        const directory = workspace.workspaceDirectory ?? workspace.projectRootPath;
        if (!workspace.archivingAt && directory) {
          directories.set(workspace.id, directory);
        }
      }
      cursor = (listing.pageInfo.hasMore ? (listing.pageInfo.nextCursor ?? undefined) : undefined);
    } while (cursor !== undefined);

    const uniqueDirectories = [...new Set(directories.values())];
    const { withAiWork, withQaLog } = await client.rpc(aiWorkPresence, { directories: uniqueDirectories });
    if (isStopped) {
      return;
    }

    const featuresWanted = new Set<string>();
    const qaWanted = new Set<string>();
    for (const [workspaceId, directory] of directories) {
      if (withAiWork.includes(directory)) {
        featuresWanted.add(workspaceId);
      }

      if (withQaLog.includes(directory)) {
        qaWanted.add(workspaceId);
      }
    }

    syncButtons(featuresButtons, featuresWanted, (workspaceId) => client.addHeaderButton({
      id: buttonIdOf('features', workspaceId),
      workspaceId,
      button: {
        title: messages.message('panel.featuresTitle'),
        icon: PANEL_ICON,
        behavior: {
          kind: 'action',
          onPress: () => {
            // Read at each press, because the window can be resized or the device turned.
            const location = featuresLocationFor(Dimensions.get('window').width);
            client.openPanel(PANEL_ID, { workspaceId, location });
          },
        },
      },
    }));
    // Opens the panel as it was left, so a feature filter chosen earlier stays.
    syncButtons(qaButtons, qaWanted, (workspaceId) => client.addHeaderButton({
      id: buttonIdOf('qa', workspaceId),
      workspaceId,
      button: {
        title: messages.message('panel.qaTitle'),
        icon: QA_PANEL_ICON,
        behavior: {
          kind: 'action',
          onPress: () => {
            client.openPanel(QA_PANEL_ID, { workspaceId, location: 'explorer' });
          },
        },
      },
    }));
  };

  const scheduleRefresh = (): void => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refresh().catch((error: unknown) => console.error('Features: could not list workspaces', error));
    }, REFRESH_DELAY_MS);
  };

  const unsubscribe = client.paseo.workspaces.subscribe(scheduleRefresh);
  scheduleRefresh();

  return () => {
    isStopped = true;
    clearTimeout(refreshTimer);
    unsubscribe();
    stopOpenOnCreate();
    for (const buttons of [featuresButtons, qaButtons]) {
      for (const registration of buttons.values()) {
        registration.remove();
      }
      buttons.clear();
    }
  };
}
