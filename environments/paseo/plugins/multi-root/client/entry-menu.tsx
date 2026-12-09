// The context menu of a tree entry: a right click on a file, folder or root opens it at the pointer
// (a long press on a phone), with the actions of Paseo's own Files panel, in its groups and words.
// The plugin UI kit has no menu, so this draws one over the window in the app's colours, and closes
// it on a click outside, a right click outside, Escape, or a chosen action. Delete asks first, as
// the Files panel does; New file, New folder and Rename hand over to the tree's name input.

import {
  type PluginWorkspaceLayout,
  type PluginWorkspacePanelProps,
  useComposers,
  useRpc,
  useTranslation,
} from '@getpaseo/plugin/client';
import { copyText, Icon, Modal, useToast } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Modal as NativeModal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { entryDelete, entryDuplicate, type EntryKind, fileDownload, type RootView } from '../shared/contracts';
import { FILE_ATTACHMENT_SOURCE_ID, fileAttachmentItemOf, relativePathIn } from '../shared/file-attachment';
import {
  canOpenInDefaultApp,
  canSaveDownload,
  type DesktopTarget,
  findEditor,
  findFileManager,
  openFolderInEditor,
  openInDefaultApp,
  revealInFileManager,
  saveDownload,
} from './desktop-files';
import { type EntryMenuAction, type EntryMenuItem, entryMenuItemsOf } from './entry-menu-actions';
import { messages, type Translate } from './translations';
import { openFileTab } from './vendored-modules/file-tab/open-file-tab';

/** The app's theme, as the host hands it to a panel. */
type PanelTheme = PluginWorkspacePanelProps['theme'];

/** The menu's width, and the gap it keeps from the window's edges. */
const MENU_WIDTH = 240;
const EDGE_MARGIN = 4;

/** The height of one item and of a group separator, and the space above the first and below the last. */
const ITEM_HEIGHT = 28;
const SEPARATOR_HEIGHT = 9;
const MENU_PADDING = 4;

/** The size of the item text and icons. */
const ITEM_FONT_SIZE = 13;
const ITEM_ICON_SIZE = 14;

/** How long the apps the desktop app lists are kept before it is asked again. */
const DESKTOP_TARGETS_STALE_MS = 60 * 1000;

/** The Lucide icon of each action, as Paseo's own menu draws them. */
const ACTION_ICONS: Readonly<Record<EntryMenuAction, string>> = {
  'new-file': 'FilePlus',
  'new-folder': 'FolderPlus',
  'collapse-folder': 'FoldVertical',
  'open-in-editor': 'SquareArrowOutUpRight',
  'open-to-side': 'Columns2',
  'copy-path': 'Copy',
  'copy-relative-path': 'Copy',
  'reveal-in-file-manager': 'FolderOpen',
  'open-in-default-app': 'AppWindow',
  'download': 'Download',
  'add-to-chat': 'MessageSquarePlus',
  'rename': 'Pencil',
  'duplicate': 'CopyPlus',
  'delete': 'Trash2',
};

/** The message that reports a failed action when the failure brings no text of its own. */
type FailureMessageKey =
  | 'menu.copyFailed'
  | 'menu.revealFailed'
  | 'menu.openInDefaultAppFailed'
  | 'menu.openFolderFailed'
  | 'menu.downloadFailed'
  | 'menu.duplicateFailed'
  | 'menu.deleteFailed';

/** Where the menu opens: the pointer's position in the window. */
export interface MenuAnchor {
  /** Pixels from the window's left edge. */
  x: number;

  /** Pixels from the window's top edge. */
  y: number;
}

/** The entry a menu acts on. */
export interface MenuTarget {
  /** The entry's absolute path on the daemon's machine. */
  path: string;

  /** The entry's name. */
  name: string;

  /** Whether the entry is a folder. */
  isDirectory: boolean;

  /** Whether the entry is one of the tree's roots. */
  isRoot: boolean;

  /** Whether the folder is open in the tree; false for a file. */
  isExpanded: boolean;
}

/** An open menu: what it acts on and where it shows. */
interface OpenMenu {
  // The entry the menu acts on.
  target: MenuTarget;

  // Where the menu opens.
  anchor: MenuAnchor;
}

/** What the menu needs from the panel it opens in. */
export interface EntryMenuContext {
  /** The colours to draw with. */
  theme: PanelTheme;

  /** The workspace whose tree the menu acts in. */
  workspaceId: string;

  /** The workspace's own folder, which a tab's relative path is read from. */
  workspaceDirectory: string | null;

  /** The workspace's host and project, which Paseo remembers the picked editor under. */
  hostId: string | null;

  /** The project the workspace belongs to. */
  projectId: string | null;

  /** The tree's roots, which relative paths and attachments are taken from. */
  roots: readonly RootView[];

  /** The workspace's layout, which opens file tabs. */
  layout: PluginWorkspaceLayout;

  /** Starts the name input of a new entry in a folder. */
  startCreate: (parentPath: string, kind: EntryKind) => void;

  /** Starts the name input of an entry's rename. */
  startRename: (target: MenuTarget) => void;

  /** Closes an open folder in the tree. */
  collapseFolder: (folderPath: string) => void;

  /** Reads the tree's folders again after a change. */
  refresh: () => void;
}

/** The pointer position a mouse or touch event carries, in window coordinates; null when it has none. */
function anchorOf(event: unknown): MenuAnchor | null {
  if (typeof event !== 'object' || event === null) {
    return null;
  }

  const nativeEvent: unknown = Reflect.get(event, 'nativeEvent');
  const source = (typeof nativeEvent === 'object' && nativeEvent !== null ? nativeEvent : event);
  for (const [xKey, yKey] of [['clientX', 'clientY'], ['pageX', 'pageY']] as const) {
    const x: unknown = Reflect.get(source, xKey);
    const y: unknown = Reflect.get(source, yKey);
    if (typeof x === 'number' && typeof y === 'number') {
      return { x, y };
    }
  }

  return null;
}

/**
 * The props that open a menu from a row: a right click in the desktop app and a browser, where the
 * browser's own menu is kept from showing, and a long press on a phone. React Native's types have
 * no right-click handler, but React Native Web passes `onContextMenu` on to the element, as Paseo's
 * own rows use it.
 */
export function menuTriggerProps(open: (anchor: MenuAnchor) => void): Record<string, unknown> {
  const handle = (event: unknown): void => {
    const preventDefault: unknown = (
      typeof event === 'object' && event !== null ?
      Reflect.get(event, 'preventDefault') :
      null
    );
    if (typeof preventDefault === 'function') {
      preventDefault.call(event);
    }

    const anchor = anchorOf(event);
    if (anchor !== null) {
      open(anchor);
    }
  };
  return (Platform.OS === 'web' ? { onContextMenu: handle } : { onLongPress: handle });
}

/** The root `entryPath` lies in, the innermost when roots nest; null when it lies in none. */
function rootOf(roots: readonly RootView[], entryPath: string): RootView | null {
  let found: RootView | null = null;
  for (const root of roots) {
    const isInRoot = (relativePathIn(root.path, entryPath) !== null);
    if (isInRoot && (found === null || root.path.length > found.path.length)) {
      found = root;
    }
  }

  return found;
}

/** The text of each item, in the app's language. */
function labelOf(
  action: EntryMenuAction,
  t: Translate,
  fileManager: DesktopTarget | null,
  editor: DesktopTarget | null,
): string {
  switch (action) {
    case 'new-file':
      return t('menu.newFile');
    case 'new-folder':
      return t('menu.newFolder');
    case 'collapse-folder':
      return t('menu.collapseFolder');
    case 'open-in-editor':
      return t('menu.openIn', { target: editor?.label ?? '' });
    case 'open-to-side':
      return t('menu.openToSide');
    case 'copy-path':
      return t('menu.copyPath');
    case 'copy-relative-path':
      return t('menu.copyRelativePath');
    case 'reveal-in-file-manager':
      return t('menu.revealIn', { target: fileManager?.label ?? '' });
    case 'open-in-default-app':
      return t('menu.openInDefaultApp');
    case 'download':
      return t('menu.download');
    case 'add-to-chat':
      return t('menu.addToChat');
    case 'rename':
      return t('menu.rename');
    case 'duplicate':
      return t('menu.duplicate');
    case 'delete':
      return t('menu.delete');
  }
}

/** One item of the menu, highlighted while the pointer is over it. */
function MenuItemRow({ theme, item, label, onSelect }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The item.
  item: EntryMenuItem;

  // The item's text.
  label: string;

  // Runs the item's action.
  onSelect: () => void;
}): ReactElement {
  const [isHovered, setIsHovered] = useState(false);
  const color = (item.isDestructive ? theme.colors.statusDanger : theme.colors.foreground);
  const separatorStyle = { height: 1, marginVertical: (SEPARATOR_HEIGHT - 1) / 2, backgroundColor: theme.colors.border };
  return (
    <>
      {(item.hasSeparatorBefore ? <View style={separatorStyle} /> : null)}
      <Pressable
        accessibilityRole='menuitem'
        accessibilityLabel={label}
        onPress={onSelect}
        onHoverIn={() => setIsHovered(true)}
        onHoverOut={() => setIsHovered(false)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          height: ITEM_HEIGHT,
          paddingHorizontal: 10,
          marginHorizontal: MENU_PADDING,
          borderRadius: 4,
          backgroundColor: (isHovered ? theme.colors.surface2 : 'transparent'),
        }}
      >
        <Icon
          name={ACTION_ICONS[item.action]}
          size={ITEM_ICON_SIZE}
          color={(item.isDestructive ? theme.colors.statusDanger : theme.colors.foregroundMuted)}
        />
        <Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize: ITEM_FONT_SIZE }}>{label}</Text>
      </Pressable>
    </>
  );
}

/** The menu over the window, kept inside it, and a backdrop that closes it. */
function EntryMenuView({ theme, anchor, items, labels, backdropLabel, onSelect, onClose }: {
  // The colours to draw with.
  theme: PanelTheme;

  // Where the menu opens.
  anchor: MenuAnchor;

  // The items to list.
  items: readonly EntryMenuItem[];

  // The text of each item.
  labels: Readonly<Partial<Record<EntryMenuAction, string>>>;

  // What the backdrop is, for screen readers.
  backdropLabel: string;

  // Runs one item's action.
  onSelect: (action: EntryMenuAction) => void;

  // Closes the menu without running an action.
  onClose: () => void;
}): ReactElement {
  const windowSize = useWindowDimensions();
  const separatorCount = items.filter((item) => item.hasSeparatorBefore).length;
  const menuHeight = items.length * ITEM_HEIGHT + separatorCount * SEPARATOR_HEIGHT + MENU_PADDING * 2;
  const left = Math.max(EDGE_MARGIN, Math.min(anchor.x, windowSize.width - MENU_WIDTH - EDGE_MARGIN));
  const hasRoomBelow = (anchor.y + menuHeight + EDGE_MARGIN <= windowSize.height);
  const top = (hasRoomBelow ? anchor.y : Math.max(EDGE_MARGIN, anchor.y - menuHeight));
  return (
    <NativeModal transparent visible animationType='none' onRequestClose={onClose}>
      <Pressable
        accessibilityLabel={backdropLabel}
        onPress={onClose}
        {...menuTriggerProps(onClose)}
        style={StyleSheet.absoluteFill}
      />
      <View
        accessibilityRole='menu'
        style={{
          position: 'absolute',
          left,
          top,
          width: MENU_WIDTH,
          paddingVertical: MENU_PADDING,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          shadowColor: '#000000',
          shadowOpacity: 0.3,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
        }}
      >
        {items.map((item) => (
          <MenuItemRow
            key={item.action}
            theme={theme}
            item={item}
            label={labels[item.action] ?? item.action}
            onSelect={() => onSelect(item.action)}
          />
        ))}
      </View>
    </NativeModal>
  );
}

/** The question before a delete, as the Files panel asks it. */
function ConfirmDeleteDialog({ theme, target, onConfirm, onCancel }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The entry to delete.
  target: MenuTarget;

  // Deletes the entry.
  onConfirm: () => void;

  // Keeps the entry.
  onCancel: () => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const title = (target.isDirectory ? t('menu.confirmDelete.folderTitle') : t('menu.confirmDelete.fileTitle'));
  const buttonStyle = { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 } as const;
  return (
    <Modal title={title} open onOpenChange={(isOpen) => (isOpen ? undefined : onCancel())}>
      <Modal.Content>
        <Text style={{ color: theme.colors.foreground, fontSize: ITEM_FONT_SIZE }}>
          {t('menu.confirmDelete.message', { name: target.name })}
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
          <Pressable
            accessibilityRole='button'
            onPress={onCancel}
            style={{ ...buttonStyle, borderWidth: 1, borderColor: theme.colors.border }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: ITEM_FONT_SIZE }}>
              {t('menu.confirmDelete.cancel')}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole='button'
            onPress={onConfirm}
            style={{ ...buttonStyle, backgroundColor: theme.colors.statusDanger }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: ITEM_FONT_SIZE, fontWeight: '600' }}>
              {t('menu.confirmDelete.confirm')}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** What {@link useEntryMenu} gives a panel: a way to open the menu, and what to draw while it is open. */
export interface EntryMenuHandle {
  /** Opens the menu of `target` at `anchor`. */
  openMenu: (target: MenuTarget, anchor: MenuAnchor) => void;

  /** The open menu or the delete question, to draw anywhere in the panel; null while neither shows. */
  menuElement: ReactElement | null;
}

/**
 * The context menu of the tree's entries in one workspace. Runs the chosen action and reports a
 * copy, or a failure, in a toast: the failure's own text where it brings one, as the Files panel
 * shows the daemon's, or else the Files panel's message.
 */
export function useEntryMenu(context: EntryMenuContext): EntryMenuHandle {
  const { theme, workspaceId, workspaceDirectory, hostId, projectId, roots, layout } = context;
  const { t } = useTranslation(messages);
  const toast = useToast();
  const download = useRpc(fileDownload);
  const duplicate = useRpc(entryDuplicate);
  const remove = useRpc(entryDelete);
  const [focusedComposer] = useComposers({ focused: true });
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MenuTarget | null>(null);
  const fileManagerQuery = useQuery({
    queryKey: ['multi-root-file-manager', workspaceDirectory],
    queryFn: () => findFileManager(workspaceDirectory),
    staleTime: DESKTOP_TARGETS_STALE_MS,
    retry: false,
  });
  const editorQuery = useQuery({
    queryKey: ['multi-root-editor', workspaceDirectory, hostId, projectId],
    queryFn: () => findEditor(workspaceDirectory, hostId, projectId),
    staleTime: DESKTOP_TARGETS_STALE_MS,
    retry: false,
  });
  const fileManager = fileManagerQuery.data ?? null;
  const editor = editorQuery.data ?? null;

  const report = (messageKey: FailureMessageKey) => (error: unknown): void => {
    const ownText = (error instanceof Error ? error.message.trim() : '');
    toast.error((ownText === '' ? t(messageKey) : ownText));
  };

  const copy = (text: string, label: string): void => {
    void copyText(text)
      .then(() => toast.show(t('menu.copiedLabel', { label }), { variant: 'success' }))
      .catch(() => toast.error(t('menu.copyFailed')));
  };

  const run = (action: EntryMenuAction, target: MenuTarget): void => {
    const root = rootOf(roots, target.path);
    switch (action) {
      case 'new-file':
        context.startCreate(target.path, 'file');
        return;
      case 'new-folder':
        context.startCreate(target.path, 'directory');
        return;
      case 'collapse-folder':
        context.collapseFolder(target.path);
        return;
      case 'open-in-editor':
        if (editor !== null) {
          void openFolderInEditor(editor, target.path).catch(report('menu.openFolderFailed'));
        }
        return;
      case 'open-to-side':
        try {
          openFileTab(layout, workspaceDirectory, target.path, undefined, undefined, { placement: { type: 'beside' } });
        } catch (error: unknown) {
          console.error('[multi-root] opening the file tab to the side failed:', error);
        }
        return;
      case 'copy-path':
        copy(target.path, t('menu.pathCopiedLabel'));
        return;
      case 'copy-relative-path': {
        // Relative to the entry's own root, which for the workspace's folder is what Files copies.
        const relativePath = (root === null ? null : relativePathIn(root.path, target.path));
        copy(relativePath ?? target.path, t('menu.relativePathCopiedLabel'));
        return;
      }
      case 'reveal-in-file-manager':
        if (fileManager !== null) {
          void revealInFileManager(fileManager, workspaceDirectory ?? target.path, target.path)
            .catch(report('menu.revealFailed'));
        }
        return;
      case 'open-in-default-app':
        void openInDefaultApp(target.path).catch(report('menu.openInDefaultAppFailed'));
        return;
      case 'download':
        void download({ workspaceId, path: target.path })
          .then((result) => saveDownload(result.name, result.bytes))
          .catch(report('menu.downloadFailed'));
        return;
      case 'add-to-chat':
        if (focusedComposer !== undefined && root !== null) {
          focusedComposer.addAttachment({
            sourceId: FILE_ATTACHMENT_SOURCE_ID,
            item: fileAttachmentItemOf({ path: root.path, name: root.name }, target.path),
          });
          void focusedComposer.focus().catch(() => undefined);
        }
        return;
      case 'rename':
        context.startRename(target);
        return;
      case 'duplicate':
        void duplicate({ workspaceId, path: target.path })
          .then(() => context.refresh())
          .catch(report('menu.duplicateFailed'));
        return;
      case 'delete':
        setPendingDelete(target);
        return;
    }
  };

  const deleteConfirmed = (target: MenuTarget): void => {
    setPendingDelete(null);
    void remove({ workspaceId, path: target.path })
      .then(() => context.refresh())
      .catch(report('menu.deleteFailed'));
  };

  let menuElement: ReactElement | null = null;
  if (openMenu !== null) {
    const items = entryMenuItemsOf(openMenu.target, {
      canReveal: fileManager !== null,
      canOpenInDefaultApp: canOpenInDefaultApp(),
      canOpenInEditor: editor !== null,
      canDownload: canSaveDownload(),
      canAddToChat: focusedComposer !== undefined,
    });
    const labels = Object.fromEntries(items.map((item) => [item.action, labelOf(item.action, t, fileManager, editor)]));
    menuElement = (
      <EntryMenuView
        theme={theme}
        anchor={openMenu.anchor}
        items={items}
        labels={labels}
        backdropLabel={t('menu.backdrop')}
        onSelect={(action) => {
          setOpenMenu(null);
          run(action, openMenu.target);
        }}
        onClose={() => setOpenMenu(null)}
      />
    );
  } else if (pendingDelete !== null) {
    menuElement = (
      <ConfirmDeleteDialog
        theme={theme}
        target={pendingDelete}
        onConfirm={() => deleteConfirmed(pendingDelete)}
        onCancel={() => setPendingDelete(null)}
      />
    );
  }

  return { openMenu: (target, anchor) => setOpenMenu({ target, anchor }), menuElement };
}
