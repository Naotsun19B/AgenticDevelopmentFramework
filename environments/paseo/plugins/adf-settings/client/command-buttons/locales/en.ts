// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    clearSectionTitle: 'Clear pill',
    confirmSecondsLabel: 'Time to press again',
    confirmSecondsHint: 'After the first press, a second press within this time clears the conversation.',
    seconds: '{{seconds}} s',
    readFailed: 'Could not read the settings: {{error}}',
    saveFailed: 'Could not save the settings: {{error}}',
    savedTo: 'Saved to {{file}}. The command-buttons plugin follows the file, so a change applies at once.',
  },
} as const;
