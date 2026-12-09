// The context menu of a tree entry: a right click on a file, folder or root opens it at the pointer
// (a long press on a phone), with the actions Paseo's own file tab offers in its menu. The plugin
// UI kit has no menu, so this draws one over the window in the app's colours, and closes it on a
// click outside, a right click outside, Escape, or a chosen action.

import { type PluginWorkspacePanelProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { copyText, Icon, useToast } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { fileDownload } from '../shared/contracts';
import {
  canOpenInDefaultApp,
  canSaveDownload,
  findFileManager,
  type FileManager,
  openInDefaultApp,
  revealInFileManager,
  saveDownload,
} from './desktop-files';
import { type EntryMenuAction, entryMenuActionsOf } from './entry-menu-actions';
import { messages, type Translate } from './translations';

/** The app's theme, as the host hands it to a panel. */
type PanelTheme = PluginWorkspacePanelProps['theme'];

/** The menu's width, and the gap it keeps from the window's edges. */
const MENU_WIDTH = 220;
const EDGE_MARGIN = 4;

/** The height of one item, and the space above the first and below the last. */
const ITEM_HEIGHT = 30;
const MENU_PADDING = 4;

/** The size of the item text and icons. */
const ITEM_FONT_SIZE = 13;
const ITEM_ICON_SIZE = 14;

/** How long the file manager the desktop app lists is kept before it is asked again. */
const FILE_MANAGER_STALE_MS = 60 * 1000;

/** The Lucide icon of each action, as Paseo's own menu draws them. */
const ACTION_ICONS: Readonly<Record<EntryMenuAction, string>> = {
  'reveal-in-file-manager': 'FolderOpen',
  'open-in-default-app': 'AppWindow',
  'download': 'Download',
  'copy-path': 'Copy',
};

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

  /** Whether the entry is a folder. */
  isDirectory: boolean;
}

/** An open menu: what it acts on and where it shows. */
interface OpenMenu {
  // The entry the menu acts on.
  target: MenuTarget;

  // Where the menu opens.
  anchor: MenuAnchor;
}

/** One item the menu lists. */
interface MenuItem {
  // The action the item runs.
  action: EntryMenuAction;

  // The item's text.
  label: string;
}

/** The message that reports an action's failure, each taking the failure's text as `message`. */
type FailureMessageKey = 'menu.revealFailed' | 'menu.openInDefaultAppFailed' | 'menu.downloadFailed' | 'menu.copyFailed';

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
    const preventDefault: unknown = (typeof event === 'object' && event !== null ? Reflect.get(event, 'preventDefault') : null);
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

/** The text of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The items the menu of `target` lists, with their text in the app's language. */
function menuItemsOf(target: MenuTarget, fileManager: FileManager | null, t: Translate): MenuItem[] {
  const actions = entryMenuActionsOf(target.isDirectory, {
    canReveal: fileManager !== null,
    canOpenInDefaultApp: canOpenInDefaultApp(),
    canDownload: canSaveDownload(),
  });
  const labels: Readonly<Record<EntryMenuAction, string>> = {
    'reveal-in-file-manager': t('menu.revealIn', { target: fileManager?.label ?? '' }),
    'open-in-default-app': t('menu.openInDefaultApp'),
    'download': t('menu.download'),
    'copy-path': t('menu.copyPath'),
  };
  return actions.map((action) => ({ action, label: labels[action] }));
}

/** One item of the menu, highlighted while the pointer is over it. */
function MenuItemRow({ theme, item, onSelect }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The item.
  item: MenuItem;

  // Runs the item's action.
  onSelect: () => void;
}): ReactElement {
  const [isHovered, setIsHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole='menuitem'
      accessibilityLabel={item.label}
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
      <Icon name={ACTION_ICONS[item.action]} size={ITEM_ICON_SIZE} color={theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: ITEM_FONT_SIZE }}>
        {item.label}
      </Text>
    </Pressable>
  );
}

/** The menu over the window, kept inside it, and a backdrop that closes it. */
function EntryMenuView({ theme, anchor, items, closeLabel, onSelect, onClose }: {
  // The colours to draw with.
  theme: PanelTheme;

  // What the backdrop does, for screen readers.
  closeLabel: string;

  // Where the menu opens.
  anchor: MenuAnchor;

  // The items to list.
  items: readonly MenuItem[];

  // Runs one item's action.
  onSelect: (action: EntryMenuAction) => void;

  // Closes the menu without running an action.
  onClose: () => void;
}): ReactElement {
  const windowSize = useWindowDimensions();
  const menuHeight = items.length * ITEM_HEIGHT + MENU_PADDING * 2;
  const left = Math.max(EDGE_MARGIN, Math.min(anchor.x, windowSize.width - MENU_WIDTH - EDGE_MARGIN));
  const hasRoomBelow = (anchor.y + menuHeight + EDGE_MARGIN <= windowSize.height);
  const top = (hasRoomBelow ? anchor.y : Math.max(EDGE_MARGIN, anchor.y - menuHeight));
  return (
    <Modal transparent visible animationType='none' onRequestClose={onClose}>
      <Pressable
        accessibilityLabel={closeLabel}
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
          <MenuItemRow key={item.action} theme={theme} item={item} onSelect={() => onSelect(item.action)} />
        ))}
      </View>
    </Modal>
  );
}

/** What {@link useEntryMenu} gives a panel: a way to open the menu, and the menu to draw while open. */
export interface EntryMenuHandle {
  /** Opens the menu of `target` at `anchor`. */
  openMenu: (target: MenuTarget, anchor: MenuAnchor) => void;

  /** The open menu, to draw anywhere in the panel; null while closed. */
  menuElement: ReactElement | null;
}

/**
 * The context menu of the tree's entries in one workspace. Runs the chosen action and reports a
 * copy, or a failure, in a toast.
 */
export function useEntryMenu(theme: PanelTheme, workspaceId: string, workspaceDirectory: string | null): EntryMenuHandle {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const download = useRpc(fileDownload);
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null);
  const fileManagerQuery = useQuery({
    queryKey: ['multi-root-file-manager', workspaceDirectory],
    queryFn: () => findFileManager(workspaceDirectory),
    staleTime: FILE_MANAGER_STALE_MS,
    retry: false,
  });
  const fileManager = fileManagerQuery.data ?? null;

  const run = (action: EntryMenuAction, target: MenuTarget): void => {
    const report = (messageKey: FailureMessageKey) => (error: unknown): void => {
      toast.error(t(messageKey, { message: messageOf(error) }));
    };

    switch (action) {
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
      case 'copy-path':
        void copyText(target.path)
          .then(() => toast.show(t('menu.pathCopied'), { variant: 'success' }))
          .catch(report('menu.copyFailed'));
        return;
    }
  };

  const menuElement = (
    openMenu === null ?
    null :
    (
      <EntryMenuView
        theme={theme}
        anchor={openMenu.anchor}
        items={menuItemsOf(openMenu.target, fileManager, t)}
        closeLabel={t('menu.close')}
        onSelect={(action) => {
          setOpenMenu(null);
          run(action, openMenu.target);
        }}
        onClose={() => setOpenMenu(null)}
      />
    )
  );
  return { openMenu: (target, anchor) => setOpenMenu({ target, anchor }), menuElement };
}
