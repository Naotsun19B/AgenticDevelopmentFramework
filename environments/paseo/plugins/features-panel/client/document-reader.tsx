import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, Markdown, Modal } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';

import { documentRead } from '../shared/contracts';
import { usePanelServices } from './panel-context';
import { type Translate, messages } from './translations';
import { clickProps } from './web';

/** Props of {@link DocumentReader}. */
export interface DocumentReaderProps {
  /** The document to show, or null when the reader is closed. */
  file: string | null;

  /** The zero-based line of the item the reader was opened from, if any. */
  line?: number;

  /** Closes the reader. */
  onClose(): void;
}

/** Last path segment, for the reader's title before the document arrives. */
function fileName(file: string): string {
  const segments = file.split(/[\\/]/);
  return segments[segments.length - 1] ?? file;
}

/**
 * A Markdown link that opens the file in Paseo's own file tab, at the item's line
 * when there is one. Plugins have no call that opens a file tab, but the host's
 * Markdown renders links to local files the way it does in agent replies: pressing
 * `file:///F:/dir/Tasks.md#L42` opens that file's tab at line 42. Spaces and
 * brackets in the path are escaped so the link survives Markdown.
 */
function fileTabLink(path: string, line: number | undefined, t: Translate): string {
  const url = `file:///${encodeURI(path.replace(/\\/g, '/')).replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
  const hasLine = (line !== undefined && line >= 0);
  const label = (hasLine ? t('reader.openFileAtLine', { line: line + 1 }) : t('reader.openFile'));
  return `[${label}](${url}${(hasLine ? `#L${line + 1}` : '')})`;
}

/**
 * Shows one .ai-work document over the panel, with a link at the top that opens
 * the file itself in Paseo's file tab for editing. A modal reads the same on
 * desktop and on a phone.
 */
export function DocumentReader({ file, line, onClose }: DocumentReaderProps): ReactElement {
  const { styles, directory } = usePanelServices();
  const { t } = useTranslation(messages);
  const read = useRpc(documentRead);
  const result = useQuery({
    queryKey: ['features.document', directory, file],
    queryFn: () => read({ directory, file: file ?? '' }),
    enabled: file !== null,
  });
  const title = result.data?.title ?? (file !== null ? fileName(file) : '');
  return (
    <Modal
      title={title}
      open={file !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
    >
      <Modal.Content>
        {(result.isPending ? <Loading /> : null)}
        {(result.isError ? <Text style={styles.notice}>{t('reader.openFailed', { error: String(result.error) })}</Text> : null)}
        {(result.data !== undefined ?
          (
            // The file tab opens behind the modal, so the modal closes once the link
            // is pressed. The View hugs the link so a press beside it does not count.
            <View style={{ alignSelf: 'flex-start' }} {...clickProps(onClose)}>
              <Markdown>{fileTabLink(result.data.path, line, t)}</Markdown>
            </View>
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
      </Modal.Content>
    </Modal>
  );
}
