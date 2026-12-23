import {
  type PluginComposer,
  type PluginComposerSelector,
  type PluginWorkspacePanelProps,
  usePaseo,
  useRpc,
  useSubscription,
  useTabState,
  useTranslation,
  useWorkspace,
  useWorkspaceLayout,
} from '@getpaseo/plugin/client';
import { Loading, ScrollView, copyText, useToast } from '@getpaseo/plugin/client/ui';
import { useCallback, useMemo, useRef, useState, type ComponentType, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';

import { featuresWatch, newChatDefaultRead } from '../shared/contracts';
import type { FeaturesSnapshot } from '../shared/feature-model';
import { AttentionView } from './attention-view';
import { startChatWithCommand } from './vendored-modules/chat-starter/chat-starter';
import { useLatestChatTemplate } from './vendored-modules/chat-starter/latest-template';
import { Notice } from './common-parts';
import { useDocumentOpener } from './document-reader';
import { FeatureListView } from './feature-list-view';
import { attentionRows, unplacedCount } from './feature-queries';
import { PanelServicesContext, type PanelServices } from './panel-context';
import { isInExplorer } from './panel-placement';
import { createPanelStyles } from './panel-styles';
import { messages } from './translations';
import { WorkOrderView } from './work-order-view';

/**
 * The panel's views, in tab order. The Q&A log has its own panel in the Explorer
 * sidebar, because it is kept in workspaces without an .ai-work folder too.
 */
const VIEW_KEYS = ['features', 'attention', 'order'] as const;

/** One of the panel's views. */
type ViewKey = typeof VIEW_KEYS[number];

/** The most folding keys the tab remembers; the oldest are dropped first. */
const MAX_EXPANDED_KEYS = 300;

/** What the tab keeps across reloads: the view and what is unfolded. */
const TAB_STATE_SCHEMA = z.object({
  view: z.enum(VIEW_KEYS),
  expanded: z.array(z.string()),
});

/** The tab's stored state. */
type TabState = z.infer<typeof TAB_STATE_SCHEMA>;

/** A fresh tab: the feature list, everything folded. */
const DEFAULT_TAB_STATE: TabState = { view: 'features', expanded: [] };

/** Opens the Q&A panel of a workspace, narrowed to one feature or to every feature when null. */
export type OpenQaPanel = (workspaceId: string, feature: string | null) => void;

/** Resolves the composer of a running agent: the plugin client context's `composers`. */
export type ResolveComposers = (selector: PluginComposerSelector) => readonly PluginComposer[];

/** Props of {@link FeaturesPanelBody}. */
interface FeaturesPanelBodyProps extends PluginWorkspacePanelProps {
  // The workspace directory, known by now.
  directory: string;

  // Opens the Q&A panel, which the feature cards' Q&A links lead to.
  openQa: OpenQaPanel;

  // Reaches the composer of the agent a next-step button creates.
  composers: ResolveComposers;
}

/** The panel once the workspace directory is known: subscribes and draws the chosen view. */
function FeaturesPanelBody({
  host,
  theme,
  layout,
  tab,
  workspaceId,
  directory,
  openQa,
  composers,
}: FeaturesPanelBodyProps): ReactElement {
  const toast = useToast();
  const paseo = usePaseo();
  const readNewChatDefault = useRpc(newChatDefaultRead);
  const { t } = useTranslation(messages);
  const [snapshot, setSnapshot] = useState<FeaturesSnapshot | null>(null);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const openDocumentAt = useDocumentOpener(directory);
  const [tabState, setTabState] = useTabState(tab, TAB_STATE_SCHEMA, DEFAULT_TAB_STATE);
  const subscription = useSubscription(featuresWatch, { directory }, setSnapshot);

  // The Explorer is narrow even on a wide window, so the panel takes the compact layout there.
  const isDocked = useWorkspaceLayout(workspaceId, (state) => isInExplorer(state, tab.id));
  const isCompact = (layout.compact || isDocked);
  const styles = useMemo(() => createPanelStyles(theme.colors, isCompact), [theme, isCompact]);
  const chatTemplate = useLatestChatTemplate(workspaceId, host.id);

  // Set while a next-step button is creating its chat, so a second press does not create another.
  const isStartingChatRef = useRef(false);

  const updateTabState = useCallback(
    (change: Partial<TabState>) => setTabState({ ...tabState, ...change }),
    [tabState, setTabState],
  );

  const copyCommand = useCallback(
    (command: string) => {
      copyText(command).then(
        () => toast.show(t('common.copied', { command }), { variant: 'success' }),
        (error: unknown) => toast.error(t('common.copyFailed', { error: String(error) })),
      );
    },
    [toast, t],
  );

  // A chat that cannot be started still leaves the command on the clipboard, to paste by hand.
  const startChat = useCallback(
    (command: string) => {
      if (isStartingChatRef.current) {
        return;
      }

      isStartingChatRef.current = true;
      const host = { paseo, composers, workspaceLayout, readNewChatDefault };
      startChatWithCommand(host, workspaceId, directory, chatTemplate, command)
        .catch((error: unknown) => {
          console.error('Features: could not start a chat', error);
          toast.error(t('common.startChatFailed', { error: String(error) }));
          copyCommand(command);
        })
        .finally(() => {
          isStartingChatRef.current = false;
        });
    },
    [
      paseo,
      composers,
      workspaceLayout,
      readNewChatDefault,
      workspaceId,
      directory,
      chatTemplate,
      toast,
      t,
      copyCommand,
    ],
  );

  const services = useMemo<PanelServices>(() => {
    const expanded = new Set(tabState.expanded);
    return {
      directory,
      styles,
      colors: theme.colors,
      isCompact,
      isExpanded: (key) => expanded.has(key),
      toggleExpanded: (key) => {
        const next = tabState.expanded.filter((storedKey) => storedKey !== key);
        if (!expanded.has(key)) {
          next.push(key);
        }
        updateTabState({ expanded: next.slice(-MAX_EXPANDED_KEYS) });
      },
      openDocument: (file, line) => {
        openDocumentAt(workspaceLayout, tab.id, { file, line }).catch((error: unknown) => {
          toast.error(t('reader.openFailed', { error: String(error) }));
        });
      },
      copyCommand,
      startChat,
      showQa: (feature) => openQa(workspaceId, feature),
    };
  }, [
    directory,
    styles,
    theme.colors,
    isCompact,
    tabState,
    updateTabState,
    workspaceLayout,
    openDocumentAt,
    tab.id,
    toast,
    t,
    copyCommand,
    startChat,
    openQa,
    workspaceId,
  ]);

  if (snapshot === null) {
    return (
      <View style={styles.root}>
        {(subscription.status === 'error' ?
          <Text style={styles.notice}>{t('common.loadFailed', { error: subscription.error.message })}</Text> :
          <Loading />
        )}
      </View>
    );
  }

  const attention = attentionRows(snapshot.features);
  const unplaced = unplacedCount(snapshot);
  const tabs: readonly { key: ViewKey; label: string }[] = [
    { key: 'features', label: t('tabs.features') },
    {
      key: 'attention',
      label: (
        attention.length > 0 ?
        t('tabs.attentionWithCount', { count: attention.length }) :
        t('tabs.attention')
      ),
    },
    {
      key: 'order',
      label: (unplaced > 0 ? t('tabs.workOrderWithUnplaced', { count: unplaced }) : t('tabs.workOrder')),
    },
  ];
  return (
    <PanelServicesContext.Provider value={services}>
      <View style={styles.root}>
        <View style={styles.tabBar}>
          {tabs.map((viewTab) => {
            const isActive = viewTab.key === tabState.view;
            return (
              <Pressable
                key={viewTab.key}
                accessibilityRole='tab'
                accessibilityState={{ selected: isActive }}
                onPress={() => updateTabState({ view: viewTab.key })}
                style={[styles.tab, (isActive ? styles.tabActive : null)]}
              >
                <Text style={[styles.tabLabel, (isActive ? styles.tabLabelActive : null)]}>{viewTab.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps='handled'>
          {(subscription.status === 'error' ?
            <Notice text={t('common.updatesStopped', { error: subscription.error.message })} /> :
            null
          )}
          {snapshot.errors.map((message) => <Notice key={message} text={message} />)}
          {(!snapshot.hasAiWork ?
            <Notice text={t('featuresPanel.noAiWork')} /> :
            null
          )}
          {(tabState.view === 'features' ? <FeatureListView snapshot={snapshot} /> : null)}
          {(tabState.view === 'attention' ? <AttentionView rows={attention} /> : null)}
          {(tabState.view === 'order' ? <WorkOrderView order={snapshot.workOrder} features={snapshot.features} /> : null)}
        </ScrollView>
      </View>
    </PanelServicesContext.Provider>
  );
}

/**
 * Builds the Features panel: the .ai-work documents of the workspace in three views
 * (features / attention / work order), kept current as the agent writes them.
 * `openQa` comes from the plugin's registration, which alone can open another panel,
 * and `composers` from its client context, which alone resolves a composer on demand.
 */
export function createFeaturesPanel(
  openQa: OpenQaPanel,
  composers: ResolveComposers,
): ComponentType<PluginWorkspacePanelProps> {
  return function FeaturesPanel(props: PluginWorkspacePanelProps): ReactElement {
    const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
    if (directory === null) {
      return (
        <View style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }}>
          <Loading />
        </View>
      );
    }
    // Keyed by directory so a workspace moved to another folder starts a fresh subscription and state.
    return (
      <FeaturesPanelBody key={directory} {...props} directory={directory} openQa={openQa} composers={composers} />
    );
  };
}
