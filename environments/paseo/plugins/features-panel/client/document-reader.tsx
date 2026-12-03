import {
  type PluginWorkspaceLayout,
  type PluginWorkspacePanelProps,
  useRpc,
  useTabState,
  useTranslation,
  useWorkspace,
} from '@getpaseo/plugin/client';
import { Loading, Markdown, ScrollView } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { z } from 'zod';

import { documentRead } from '../shared/contracts';
import {
  DOCUMENT_PANEL_ID,
  type DocumentTarget,
  requestDocument,
  takeDocumentRequest,
  usePendingDocumentRequest,
} from './document-request';
import { createPanelStyles } from './panel-styles';
import { type Translate, messages } from './translations';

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
 * Shows a document in the workspace's document tab, beside the panel it was chosen
 * in. The document used to open in a modal over the panel, but a diagram's
 * fullscreen view inside a modal froze the app: the modal and the fullscreen view
 * each trap focus and pull it back from the other forever. A tab traps nothing.
 * Throws when the workspace's layout cannot open the tab.
 */
export function openDocumentTab(layout: PluginWorkspaceLayout, target: DocumentTarget): void {
  requestDocument(layout.workspaceId, target);
  try {
    layout.open({ panelId: DOCUMENT_PANEL_ID }, { placement: { type: 'beside' } });
  } catch (error: unknown) {
    takeDocumentRequest(layout.workspaceId);
    throw error;
  }
}

/** Last path segment, for the heading before the document arrives. */
function fileName(file: string): string {
  const segments = file.split(/[\\/]/);
  return segments[segments.length - 1] ?? file;
}

/**
 * A Markdown link that opens the file in Paseo's own file tab, at the item's line
 * when there is one. The host's Markdown renders links to local files the way it
 * does in agent replies: pressing `file:///F:/dir/Tasks.md#L42` opens that file's
 * tab at line 42. Spaces and brackets in the path are escaped so the link survives
 * Markdown.
 */
function fileTabLink(path: string, line: number | null, t: Translate): string {
  const url = `file:///${encodeURI(path.replace(/\\/g, '/')).replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
  const hasLine = (line !== null && line >= 0);
  const label = (hasLine ? t('reader.openFileAtLine', { line: line + 1 }) : t('reader.openFile'));
  return `[${label}](${url}${(hasLine ? `#L${line + 1}` : '')})`;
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
  return (
    <View style={styles.root}>
      {/* Keyed by the file so another document starts at the top. */}
      <ScrollView key={file} contentContainerStyle={styles.content}>
        <Text style={styles.cardTitle}>{title}</Text>
        {(result.isPending ? <Loading /> : null)}
        {(result.isError ? <Text style={styles.notice}>{t('reader.openFailed', { error: String(result.error) })}</Text> : null)}
        {(result.data !== undefined ? <Markdown>{fileTabLink(result.data.path, tabState.line, t)}</Markdown> : null)}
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
