// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  run: 'Run',
  copy: 'Copy',
  copied: 'Command copied.',
  copyFailed: 'Could not copy the command.',
  failed: 'Could not run the command.',
  clearPill: {
    title: 'Clear the conversation, keeping this chat (press twice)',
    newChatTitle: 'Start a fresh chat and keep this one in history (press twice)',
    label: 'Clear',
    confirmLabel: 'Press again to clear',
  },
} as const;
