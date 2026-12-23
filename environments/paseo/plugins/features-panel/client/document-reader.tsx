import {
  type PluginTabPlacement,
  type PluginWorkspaceLayout,
  type PluginWorkspacePanelProps,
  useRpc,
  useSubscription,
  useTabState,
  useTranslation,
  useWorkspace,
  useWorkspaceLayout,
} from '@getpaseo/plugin/client';
import { Loading, Markdown, ScrollView, useToast } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';

import { documentRead, featuresPanelSettingsWatch, itemRange } from '../shared/contracts';
import {
  DEFAULT_FEATURES_PANEL_SETTINGS,
  type DocumentOpening,
  type FeaturesPanelSettings,
} from '../shared/vendored-modules/features-panel-settings/settings';
import {
  DOCUMENT_PANEL_ID,
  type DocumentTarget,
  FEATURES_PANEL_ID,
  requestDocument,
  takeDocumentRequest,
  usePendingDocumentRequest,
} from './document-request';
import { mainPaneIdOf } from './panel-placement';
import { createPanelStyles } from './panel-styles';
import { messages } from './translations';
import { openFileTab } from './vendored-modules/file-tab/open-file-tab';

/** What the document tab keeps across reloads: the document it shows. */
const TAB_STATE_SCHEMA = z.object({
  file: z.string().nullable(),
  line: z.number().int().nullable(),
});

/** The document tab's stored state. */
type TabState = z.infer<typeof TAB_STATE_SCHEMA>;

/** A fresh document tab, before a document is handed to it. */
const DEFAULT_TAB_STATE: TabState = { file: null, line: null };

/**
 * The main pane of the workspace's Features tab, found through the tab that asks, or
 * null when no Features tab is in a main pane (none is open, or it is in the Explorer).
 * The layout names a panel `<pluginId>/<panelId>`, and the plugin does not know the ID
 * it was installed under, so the asking tab's own name gives it.
 */
function featuresPaneId(layout: PluginWorkspaceLayout, sourceTabId: string): string | null {
  const layoutState = layout.get();
  const sourcePanelId = layoutState.tabs.find((layoutTab) => layoutTab.id === sourceTabId)?.panelId;
  if (sourcePanelId === undefined) {
    return null;
  }

  const pluginPrefix = sourcePanelId.slice(0, sourcePanelId.lastIndexOf('/') + 1);
  return mainPaneIdOf(layoutState, `${pluginPrefix}${FEATURES_PANEL_ID}`);
}

/**
 * Shows a document in the workspace's document tab, which joins the tabs of the
 * Features tab's pane, so documents never open in a split of their own. Without a
 * Features tab in a main pane, the document tab opens in the focused pane. The document used to
 * open in a modal over the panel, but a diagram's fullscreen view inside a modal
 * froze the app: the modal and the fullscreen view each trap focus and pull it back
 * from the other forever. A tab traps nothing. `sourceTabId` is the tab of the panel
 * the document was chosen in. Throws when the workspace's layout cannot open the tab.
 */
export function openDocumentTab(layout: PluginWorkspaceLayout, sourceTabId: string, target: DocumentTarget): void {
  const paneId = featuresPaneId(layout, sourceTabId);
  const placement: PluginTabPlacement = (paneId !== null ? { type: 'pane', paneId } : { type: 'focused' });
  requestDocument(layout.workspaceId, target);
  try {
    // An open document tab is reused where it is, so one left in another pane is brought to the Features tab's.
    const location = layout.open({ panelId: DOCUMENT_PANEL_ID }, { placement });
    if (paneId !== null && location.paneId !== paneId) {
      layout.move(location.tabId, placement);
      layout.focus(location.tabId);
    }
  } catch (error: unknown) {
    takeDocumentRequest(layout.workspaceId);
    throw error;
  }
}

/** Asks the daemon for the one-based lines of the item at a zero-based line, as `useRpc(itemRange)` returns it. */
type ItemRangeReader = (input: { directory: string; file: string; line: number }) => Promise<{
  lineStart: number;
  lineEnd: number;
}>;

/** Opens a document chosen in a panel, as {@link useDocumentOpener} returns it; rejects when the tab cannot open. */
export type DocumentOpener = (layout: PluginWorkspaceLayout, sourceTabId: string, target: DocumentTarget) => Promise<void>;

/**
 * Opens a .ai-work document in Paseo's file tab. With an item's zero-based line, the source view
 * opens there with the item's lines selected; when the daemon cannot tell them, at the line
 * without a selection. Without a line, the file tab opens in its preview. Rejects when the
 * workspace's layout cannot open the tab.
 */
async function openFileAtItem(
  readRange: ItemRangeReader,
  layout: PluginWorkspaceLayout,
  directory: string,
  file: string,
  line: number | null | undefined,
): Promise<void> {
  if (line === null || line === undefined || line < 0) {
    openFileTab(layout, directory, file);
    return;
  }

  let range = { lineStart: line + 1, lineEnd: line + 1 };
  try {
    range = await readRange({ directory, file, line });
  } catch (error: unknown) {
    console.error('Features: could not read the item\'s lines', error);
  }

  openFileTab(layout, directory, file, range.lineStart, range.lineEnd);
}

/**
 * Opens documents chosen in the Features or Q&A panel where the person chose in Plugin Settings >
 * Features, the default until the daemon sends the choice. In Paseo's file tab, an item opens in
 * the source view with its lines selected, and a document without an item in the file tab's
 * preview; in the document tab, the document shows rendered from its top. The opener takes the
 * tab of the panel the document was chosen in.
 */
export function useDocumentOpener(directory: string): DocumentOpener {
  const [settings, setSettings] = useState<FeaturesPanelSettings>(DEFAULT_FEATURES_PANEL_SETTINGS);
  useSubscription(featuresPanelSettingsWatch, {}, setSettings);
  const readRange = useRpc(itemRange);
  const opening: DocumentOpening = settings.documentOpening;
  return useCallback(
    async (layout: PluginWorkspaceLayout, sourceTabId: string, target: DocumentTarget): Promise<void> => {
      if (opening === 'document-tab') {
        openDocumentTab(layout, sourceTabId, target);
        return;
      }

      await openFileAtItem(readRange, layout, directory, target.file, target.line);
    },
    [opening, readRange, directory],
  );
}

/** Last path segment, for the heading before the document arrives. */
function fileName(file: string): string {
  const segments = file.split(/[\\/]/);
  return segments[segments.length - 1] ?? file;
}

/** Props of {@link DocumentReaderBody}. */
interface DocumentReaderBodyProps extends PluginWorkspacePanelProps {
  // The workspace directory, known by now.
  directory: string;
}

/** The document tab once the workspace directory is known: takes handed documents and draws one. */
function DocumentReaderBody({ theme, layout, tab, workspaceId, directory }: DocumentReaderBodyProps): ReactElement {
  const { t } = useTranslation(messages);
  const read = useRpc(documentRead);
  const [tabState, setTabState] = useTabState(tab, TAB_STATE_SCHEMA, DEFAULT_TAB_STATE);
  const request = usePendingDocumentRequest(workspaceId);
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const readRange = useRpc(itemRange);
  const toast = useToast();
  const styles = useMemo(() => createPanelStyles(theme.colors, layout.compact), [theme, layout.compact]);
  const file = tabState.file;

  // A document chosen in the Features or Q&A panel replaces the one shown, once.
  useEffect(() => {
    if (request === null) {
      return;
    }
    takeDocumentRequest(workspaceId);
    setTabState({ file: request.file, line: request.line ?? null });
  }, [request, workspaceId, setTabState]);

  const result = useQuery({
    queryKey: ['features.document', directory, file],
    queryFn: () => read({ directory, file: file ?? '' }),
    enabled: file !== null,
  });

  if (file === null) {
    return (
      <View style={styles.root}>
        <View style={styles.content}>
          <Text style={styles.notice}>{t('reader.noDocument')}</Text>
        </View>
      </View>
    );
  }

  const title = result.data?.title ?? fileName(file);
  // The item's zero-based line, which the file tab takes one-based; null when the item has none.
  const fileLine = (tabState.line !== null && tabState.line >= 0 ? tabState.line + 1 : null);
  const openFileLabel = (
    fileLine !== null ?
    t('reader.openFileAtLine', { line: fileLine }) :
    t('reader.openFile')
  );

  // The file shown, which can be the .md beside a requested .html; null until it is read.
  const shownPath = result.data?.path ?? null;

  // Opens the file shown in Paseo's file tab for editing, with the item's lines selected.
  const openShownFile = (filePath: string): void => {
    openFileAtItem(readRange, workspaceLayout, directory, filePath, tabState.line).catch((error: unknown) => {
      toast.error(t('reader.openFailed', { error: String(error) }));
    });
  };

  return (
    <View style={styles.root}>
      {/* Keyed by the file so another document starts at the top. */}
      <ScrollView key={file} contentContainerStyle={styles.content}>
        <Text style={styles.cardTitle}>{title}</Text>
        {(result.isPending ? <Loading /> : null)}
        {(result.isError ? <Text style={styles.notice}>{t('reader.openFailed', { error: String(result.error) })}</Text> : null)}
        {(shownPath !== null ?
          (
            <Pressable
              accessibilityRole='link'
              accessibilityLabel={openFileLabel}
              onPress={() => openShownFile(shownPath)}
              style={{ alignSelf: 'flex-start' }}
            >
              <Text style={styles.link}>{openFileLabel}</Text>
            </Pressable>
          ) :
          null
        )}
        {(result.data !== undefined ?
          (
            result.data.format === 'markdown' ?
            <Markdown>{result.data.text}</Markdown> :
            <Text selectable style={styles.text}>{result.data.text}</Text>
          ) :
          null
        )}
        {(result.data?.isTruncated ? <Text style={styles.muted}>{t('reader.truncated')}</Text> : null)}
      </ScrollView>
    </View>
  );
}

/**
 * The document tab: one .ai-work document that the Features or Q&A panel handed to
 * it, with a link at the top that opens the file itself in Paseo's file tab for
 * editing. A workspace has one document tab; choosing another document replaces it.
 */
export function DocumentReaderPanel(props: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
  if (directory === null) {
    return (
      <View style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }}>
        <Loading />
      </View>
    );
  }
  // Keyed by directory so a workspace moved to another folder starts a fresh query.
  return <DocumentReaderBody key={directory} {...props} directory={directory} />;
}
