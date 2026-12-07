// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  pill: {
    listLabel: 'Next commands ({{offerCount}})',
  },
  offerList: {
    heading: 'Next commands',
    recommended: 'Recommended',
  },
  clearPill: {
    title: 'Clear the conversation, keeping this chat (press twice)',
    newChatTitle: 'Start a fresh chat and keep this one in history (press twice)',
    label: 'Clear',
    confirmLabel: 'Press again to clear',
  },
  settings: {
    title: 'Command buttons',
    clearSectionTitle: 'Clear pill',
    confirmSecondsLabel: 'Time to press again',
    confirmSecondsHint: 'After the first press, a second press within this time clears the conversation.',
    seconds: '{{seconds}} s',
    readFailed: 'Could not read the settings: {{error}}',
    saveFailed: 'Could not save the settings.',
  },
} as const;
