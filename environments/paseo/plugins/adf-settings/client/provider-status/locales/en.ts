// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    title: 'Provider Status',
    sidebarRowSection: 'Sidebar row',
    showFableWeekly: 'Show the Fable weekly gauge',
    showFableWeeklyHint: 'Adds Claude\'s weekly window for the Fable model to the row, next to the session and weekly windows.',
    saveFailed: 'Could not save: {{reason}}',
    savedTo: 'Saved to {{file}}. The row follows the file, so a change shows at once.',
  },
} as const;
