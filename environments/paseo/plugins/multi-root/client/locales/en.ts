// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  panel: {
    title: 'Folders',
  },
  command: {
    openFolders: 'Folders: Add folder to workspace',
  },
  common: {
    loading: 'Loading...',
  },
  toolbar: {
    rootCount_one: '{{count}} root',
    rootCount_other: '{{count}} roots',
    addFolder: 'Add folder to workspace',
    refresh: 'Refresh',
    collapseAll: 'Collapse all',
    editRoots: 'Reorder or remove folders',
    doneEditing: 'Done',
  },
  tree: {
    readFolderFailed: 'Could not read this folder: {{message}}',
    emptyFolder: '(empty)',
    rootNotFound: '{{name}} (not found)',
    moveUp: 'Move up',
    moveDown: 'Move down',
    removeRoot: 'Remove folder from workspace',
  },
  browser: {
    drives: 'Drives',
    up: 'Up',
    readFailed: 'Could not read: {{message}}',
    noSubfolders: '(no subfolders)',
  },
  addForm: {
    pathPlaceholder: 'Absolute path of the folder to add (e.g. F:\\Projects\\Shared)',
    browse: 'Browse...',
    hideBrowser: 'Hide browser',
    systemDialog: 'System dialog...',
    cancel: 'Cancel',
    add: 'Add',
    adding: 'Adding...',
    dialogUnavailable: 'The system folder dialog is only available in the desktop app',
    dialogNotAPath: 'The folder dialog answered something other than a path',
  },
} as const;
