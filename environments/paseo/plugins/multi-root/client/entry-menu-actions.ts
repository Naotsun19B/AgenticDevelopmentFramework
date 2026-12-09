// Which actions a tree entry's context menu offers, in the order, groups and split between files
// and folders of Paseo's own Files panel, with the tab menu's "Open in default app" beside Reveal.
// A file: Open to the side | Copy path, Copy relative path, Reveal, Open in default app, Download,
// Add to chat | Rename, Duplicate | Delete. A folder: New file, New folder | Collapse folder, Open
// in the editor | Copy path, Copy relative path, Reveal | Rename, Duplicate | Delete. A root is a
// folder the tree never renames, duplicates or deletes. An action the app cannot run here, such as
// Reveal outside the desktop app, is left out instead of shown off.

/** One action of the entry menu, in the order the menu lists them. */
export const ENTRY_MENU_ACTIONS = [
  'new-file',
  'new-folder',
  'collapse-folder',
  'open-in-editor',
  'open-to-side',
  'copy-path',
  'copy-relative-path',
  'reveal-in-file-manager',
  'open-in-default-app',
  'download',
  'add-to-chat',
  'rename',
  'duplicate',
  'delete',
] as const;

/** One of {@link ENTRY_MENU_ACTIONS}. */
export type EntryMenuAction = typeof ENTRY_MENU_ACTIONS[number];

/** The groups the menu draws a line between, as Paseo's menu groups its items. */
export type EntryMenuGroup = 'create' | 'open' | 'reference' | 'manage' | 'destructive';

/** The group of each action. */
const ACTION_GROUPS: Readonly<Record<EntryMenuAction, EntryMenuGroup>> = {
  'new-file': 'create',
  'new-folder': 'create',
  'collapse-folder': 'open',
  'open-in-editor': 'open',
  'open-to-side': 'open',
  'copy-path': 'reference',
  'copy-relative-path': 'reference',
  'reveal-in-file-manager': 'reference',
  'open-in-default-app': 'reference',
  'download': 'reference',
  'add-to-chat': 'reference',
  'rename': 'manage',
  'duplicate': 'manage',
  'delete': 'destructive',
};

/** The entry a menu is opened on, as far as the choice of actions needs it. */
export interface EntryMenuEntry {
  /** Whether the entry is a folder. */
  isDirectory: boolean;

  /** Whether the entry is one of the tree's roots. */
  isRoot: boolean;

  /** Whether the folder is open in the tree; false for a file. */
  isExpanded: boolean;
}

/** What the app this panel runs in can do with an entry. */
export interface EntryMenuCapabilities {
  /** Whether the desktop app has a file manager to reveal an entry in. */
  canReveal: boolean;

  /** Whether the desktop app can open a file in its default app. */
  canOpenInDefaultApp: boolean;

  /** Whether the desktop app has an editor to open a folder in. */
  canOpenInEditor: boolean;

  /** Whether the app can save a downloaded file, as a web page or the desktop app can. */
  canDownload: boolean;

  /** Whether an agent's composer is focused to attach the file to. */
  canAddToChat: boolean;
}

/** One item the menu lists. */
export interface EntryMenuItem {
  /** The action the item runs. */
  action: EntryMenuAction;

  /** Whether a line separates the item from the one above, which is in another group. */
  hasSeparatorBefore: boolean;

  /** Whether the item destroys something, which the menu draws in the danger colour. */
  isDestructive: boolean;
}

/** The items the menu of `entry` lists, in order. */
export function entryMenuItemsOf(
  entry: Readonly<EntryMenuEntry>,
  capabilities: Readonly<EntryMenuCapabilities>,
): EntryMenuItem[] {
  const isFile = !entry.isDirectory;
  const canManage = !entry.isRoot;
  const isOffered: Readonly<Record<EntryMenuAction, boolean>> = {
    'new-file': entry.isDirectory,
    'new-folder': entry.isDirectory,
    'collapse-folder': entry.isDirectory && entry.isExpanded,
    'open-in-editor': entry.isDirectory && capabilities.canOpenInEditor,
    'open-to-side': isFile,
    'copy-path': true,
    'copy-relative-path': !entry.isRoot,
    'reveal-in-file-manager': capabilities.canReveal,
    'open-in-default-app': isFile && capabilities.canOpenInDefaultApp,
    'download': isFile && capabilities.canDownload,
    'add-to-chat': isFile && capabilities.canAddToChat,
    'rename': canManage,
    'duplicate': canManage,
    'delete': canManage,
  };
  const actions = ENTRY_MENU_ACTIONS.filter((action) => isOffered[action]);
  return actions.map((action, index) => ({
    action,
    hasSeparatorBefore: (index > 0 && ACTION_GROUPS[actions[index - 1]] !== ACTION_GROUPS[action]),
    isDestructive: (ACTION_GROUPS[action] === 'destructive'),
  }));
}
