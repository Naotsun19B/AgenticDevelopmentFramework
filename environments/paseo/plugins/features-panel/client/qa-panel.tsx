import {
  type PluginWorkspacePanelProps,
  useSubscription,
  useTabState,
  useTranslation,
  useWorkspace,
} from '@getpaseo/plugin/client';
import { Loading, ScrollView, copyText, useToast } from '@getpaseo/plugin/client/ui';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { z } from 'zod';

import { qaWatch } from '../shared/contracts';
import type { QaSummary } from '../shared/feature-model';
import { Notice } from './common-parts';
import { DocumentReader } from './document-reader';
import { PanelServicesContext, type PanelServices } from './panel-context';
import { createPanelStyles } from './panel-styles';
import { takeQaRequest, usePendingQaRequest } from './qa-request';
import { QaView } from './qa-view';
import { type Translate, messages } from './translations';

/** The most folding keys the tab remembers; the oldest are dropped first. */
const MAX_EXPANDED_KEYS = 300;

/** What the tab keeps across reloads: what is unfolded, and the filter. */
const TAB_STATE_SCHEMA = z.object({
  expanded: z.array(z.string()),
  feature: z.string().nullable(),
  query: z.string(),
});

/** The tab's stored state. */
type TabState = z.infer<typeof TAB_STATE_SCHEMA>;

/** A fresh tab: everything folded, no filter. */
const DEFAULT_TAB_STATE: TabState = { expanded: [], feature: null, query: '' };

/** What the reader shows: a document, and the item's line in it when opened from one. */
interface ReaderTarget {
  // The document's path.
  file: string;

  // The zero-based line of the item it was opened from, if any.
  line?: number;
}

/** Props of {@link QaPanelBody}. */
interface QaPanelBodyProps extends PluginWorkspacePanelProps {
  // The workspace directory, known by now.
  directory: string;
}

/** "12 questions · 2 open" for the panel's header line. */
function summaryLine(summary: QaSummary, t: Translate): string {
  return (
    summary.open > 0 ?
    t('qa.questionCountWithOpen', { count: summary.total, open: summary.open }) :
    t('qa.questionCount', { count: summary.total })
  );
}

/** The panel once the workspace directory is known: subscribes to the log and draws the Q&A view. */
function QaPanelBody({ theme, tab, workspaceId, directory }: QaPanelBodyProps): ReactElement {
  const toast = useToast();
  const { t } = useTranslation(messages);
  const [summary, setSummary] = useState<QaSummary | null>(null);
  const [readerTarget, setReaderTarget] = useState<ReaderTarget | null>(null);
  const [tabState, setTabState] = useTabState(tab, TAB_STATE_SCHEMA, DEFAULT_TAB_STATE);
  const subscription = useSubscription(qaWatch, { directory }, setSummary);
  const request = usePendingQaRequest(workspaceId);

  // The sidebar is narrow even on a wide window, so it always takes the compact layout.
  const styles = useMemo(() => createPanelStyles(theme.colors, true), [theme]);

  const updateTabState = useCallback(
    (change: Partial<TabState>) => setTabState({ ...tabState, ...change }),
    [tabState, setTabState],
  );

  // Going to a feature starts from all of its questions, so an earlier search is dropped.
  const showFeature = useCallback(
    (feature: string | null) => updateTabState({
      feature,
      query: (feature !== null ? '' : tabState.query),
    }),
    [tabState.query, updateTabState],
  );

  // A feature chosen in the Features panel replaces the filter, once.
  useEffect(() => {
    if (request === null) {
      return;
    }
    takeQaRequest(workspaceId);
    showFeature(request.feature);
  }, [request, workspaceId, showFeature]);

  const services = useMemo<PanelServices>(() => {
    const expanded = new Set(tabState.expanded);
    return {
      directory,
      styles,
      colors: theme.colors,
      isCompact: true,
      isExpanded: (key) => expanded.has(key),
      toggleExpanded: (key) => {
        const next = tabState.expanded.filter((storedKey) => storedKey !== key);
        if (!expanded.has(key)) {
          next.push(key);
        }
        updateTabState({ expanded: next.slice(-MAX_EXPANDED_KEYS) });
      },
      openDocument: (file, line) => setReaderTarget({ file, line }),
      copyCommand: (command) => {
        copyText(command).then(
          () => toast.show(t('common.copied', { command }), { variant: 'success' }),
          (error: unknown) => toast.error(t('common.copyFailed', { error: String(error) })),
        );
      },
      showQa: showFeature,
    };
  }, [directory, styles, theme.colors, tabState.expanded, updateTabState, toast, t, showFeature]);

  const onQueryChange = useCallback((query: string) => updateTabState({ query }), [updateTabState]);

  if (summary === null) {
    return (
      <View style={styles.root}>
        {(subscription.status === 'error' ?
          <Text style={styles.notice}>{t('common.loadFailed', { error: subscription.error.message })}</Text> :
          <Loading />
        )}
      </View>
    );
  }

  return (
    <PanelServicesContext.Provider value={services}>
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps='handled'>
          {(subscription.status === 'error' ?
            <Notice text={t('common.updatesStopped', { error: subscription.error.message })} /> :
            null
          )}
          {(summary.error !== undefined ? <Notice text={summary.error} /> : null)}
          {(summary.present ? <Text style={styles.muted}>{summaryLine(summary, t)}</Text> : null)}
          <QaView
            key={tabState.feature ?? '*'}
            summary={summary}
            feature={tabState.feature}
            query={tabState.query}
            onQueryChange={onQueryChange}
          />
        </ScrollView>
        <DocumentReader
          file={readerTarget?.file ?? null}
          line={readerTarget?.line}
          onClose={() => setReaderTarget(null)}
        />
      </View>
    </PanelServicesContext.Provider>
  );
}

/**
 * The Q&A panel in the Explorer sidebar: every question the agents of this
 * workspace asked, from the question-assist Mod's log. It reads only the log, so it
 * works in a workspace without an .ai-work folder.
 */
export function QaPanel(props: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
  if (directory === null) {
    return (
      <View style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }}>
        <Loading />
      </View>
    );
  }
  // Keyed by directory so a workspace moved to another folder starts a fresh subscription and state.
  return <QaPanelBody key={directory} {...props} directory={directory} />;
}
