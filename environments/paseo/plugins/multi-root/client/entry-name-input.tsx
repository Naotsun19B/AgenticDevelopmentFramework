// The tree's name input for New file, New folder and Rename, which takes a row's place as the Files
// panel's does: Enter or leaving the input commits a name that is not blank, a blank one cancels,
// and Escape cancels. A rename starts with the current name selected. A new file opens in its tab
// once it is made, as the Files panel opens it.

import { type PluginWorkspacePanelProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Icon, TextInput, useToast } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useRef, useState } from 'react';
import { View } from 'react-native';

import { entryCreate, type EntryKind, entryRename } from '../shared/contracts';
import { messages } from './translations';

/** The app's theme, as the host hands it to a panel. */
type PanelTheme = PluginWorkspacePanelProps['theme'];

/** The row's text size and height. */
const ROW_FONT_SIZE = 13;
const ROW_MIN_HEIGHT = 24;

/** The size of the row's icon. */
const ICON_SIZE = 14;

/** What the name input is for: a new entry in a folder, or the rename of an entry. */
export type EntryEditing =
  | {
    // A new entry.
    type: 'create';

    // The folder the entry is made in.
    parentPath: string;

    // Whether a file or a folder is made.
    kind: EntryKind;
  }
  | {
    // The rename of an entry.
    type: 'rename';

    // The entry's path.
    path: string;

    // The entry's current name.
    name: string;

    // Whether the entry is a folder.
    isDirectory: boolean;
  };

/** The row that takes a name, in place of the entry it makes or renames. */
export function NameInputRow({ theme, isDirectory, initialName, paddingLeft, onCommit, onCancel }: {
  // The colours to draw with.
  theme: PanelTheme;

  // Whether the entry is a folder, which picks the icon and the placeholder.
  isDirectory: boolean;

  // The name the input starts with: the current one for a rename, empty for a new entry.
  initialName: string;

  // How far the row is indented, as the row it stands for.
  paddingLeft: number;

  // Takes the name typed.
  onCommit: (name: string) => void;

  // Closes the input without a change.
  onCancel: () => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const [name, setName] = useState(initialName);

  // Whether the input already committed or cancelled, so leaving it after Enter does nothing more.
  const isDone = useRef(false);

  const finish = (): void => {
    if (isDone.current) {
      return;
    }

    isDone.current = true;
    const trimmedName = name.trim();
    if (trimmedName === '') {
      onCancel();
      return;
    }

    onCommit(trimmedName);
  };

  const rowStyle = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: ROW_MIN_HEIGHT,
    paddingLeft,
    paddingRight: 8,
  } as const;
  return (
    <View style={rowStyle}>
      <Icon name={(isDirectory ? 'Folder' : 'File')} size={ICON_SIZE} color={theme.colors.foregroundMuted} />
      <TextInput
        value={name}
        onChangeText={setName}
        onSubmitEditing={finish}
        onBlur={finish}
        onKeyPress={(event) => {
          if (event.nativeEvent.key === 'Escape') {
            isDone.current = true;
            onCancel();
          }
        }}
        placeholder={(isDirectory ? t('menu.folderPlaceholder') : t('menu.filePlaceholder'))}
        placeholderTextColor={theme.colors.foregroundMuted}
        autoFocus
        selectTextOnFocus={initialName !== ''}
        autoCapitalize='none'
        autoCorrect={false}
        style={{
          flex: 1,
          color: theme.colors.foreground,
          fontSize: ROW_FONT_SIZE,
          paddingHorizontal: 4,
          paddingVertical: 2,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: theme.colors.accent,
          backgroundColor: theme.colors.surface1,
        }}
      />
    </View>
  );
}

/** What {@link useEntryEditing} gives a panel. */
export interface EntryEditingHandle {
  /** What the name input is for now; null while it is closed. */
  editing: EntryEditing | null;

  /** Opens the input for a new entry in `parentPath`. */
  startCreate: (parentPath: string, kind: EntryKind) => void;

  /** Opens the input for the rename of an entry. */
  startRename: (entryPath: string, name: string, isDirectory: boolean) => void;

  /** Makes or renames the entry with `name`, and closes the input. */
  commit: (name: string) => void;

  /** Closes the input without a change. */
  cancel: () => void;
}

/**
 * The name input's state in one workspace's tree, and the changes it commits. A failure shows in a
 * toast: the daemon's own text, such as `"name" already exists`, or else the Files panel's message.
 */
export function useEntryEditing({ workspaceId, openFile, refresh }: {
  // The workspace whose tree is edited.
  workspaceId: string;

  // Opens a file in its tab.
  openFile: (filePath: string) => void;

  // Reads the tree's folders again after a change.
  refresh: () => void;
}): EntryEditingHandle {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const create = useRpc(entryCreate);
  const rename = useRpc(entryRename);
  const [editing, setEditing] = useState<EntryEditing | null>(null);

  const report = (messageKey: 'menu.createFailed' | 'menu.renameFailed') => (error: unknown): void => {
    const ownText = (error instanceof Error ? error.message.trim() : '');
    toast.error((ownText === '' ? t(messageKey) : ownText));
  };

  const commit = (name: string): void => {
    const current = editing;
    setEditing(null);
    if (current === null) {
      return;
    }

    if (current.type === 'create') {
      void create({ workspaceId, parentPath: current.parentPath, name, kind: current.kind })
        .then((result) => {
          refresh();
          if (current.kind === 'file') {
            openFile(result.path);
          }
        })
        .catch(report('menu.createFailed'));
      return;
    }

    if (name === current.name) {
      return;
    }

    void rename({ workspaceId, path: current.path, name })
      .then(() => refresh())
      .catch(report('menu.renameFailed'));
  };

  return {
    editing,
    startCreate: (parentPath, kind) => setEditing({ type: 'create', parentPath, kind }),
    startRename: (entryPath, name, isDirectory) => setEditing({ type: 'rename', path: entryPath, name, isDirectory }),
    commit,
    cancel: () => setEditing(null),
  };
}
