// Which actions a tree entry's context menu offers, in the order and with the same split between
// files and folders as Paseo's own file tab and Files panel: Reveal in the file manager, Open in
// default app, Download and Copy path for a file; Reveal and Copy path for a folder. An action the
// app cannot run here, such as Reveal outside the desktop app, is left out instead of shown off.

/** One action of the entry menu. */
export const ENTRY_MENU_ACTIONS = ['reveal-in-file-manager', 'open-in-default-app', 'download', 'copy-path'] as const;

/** One of {@link ENTRY_MENU_ACTIONS}. */
export type EntryMenuAction = typeof ENTRY_MENU_ACTIONS[number];

/** What the app this panel runs in can do with a file. */
export interface EntryMenuCapabilities {
  /** Whether the desktop app has a file manager to reveal an entry in. */
  canReveal: boolean;

  /** Whether the desktop app can open a file in its default app. */
  canOpenInDefaultApp: boolean;

  /** Whether the app can save a downloaded file, as a web page or the desktop app can. */
  canDownload: boolean;
}

/** The actions the menu of an entry offers, in the order the menu lists them. */
export function entryMenuActionsOf(isDirectory: boolean, capabilities: Readonly<EntryMenuCapabilities>): EntryMenuAction[] {
  const isOffered: Readonly<Record<EntryMenuAction, boolean>> = {
    'reveal-in-file-manager': capabilities.canReveal,
    'open-in-default-app': !isDirectory && capabilities.canOpenInDefaultApp,
    'download': !isDirectory && capabilities.canDownload,
    'copy-path': true,
  };
  return ENTRY_MENU_ACTIONS.filter((action) => isOffered[action]);
}
