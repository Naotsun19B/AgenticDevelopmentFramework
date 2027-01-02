// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    title: 'Provider Status',
    sidebarRowSection: 'Sidebar row',
    providersFailed: 'Could not list providers ({{reason}})',
    notify: 'Notify me of updates',
    notifyHint: 'Check hourly and show a card with an Update button in the sidebar when the provider reports an update.',
    autoUpdate: 'Update automatically',
    autoUpdateHint: 'Check hourly and install available updates through Paseo where supported.',
    showCopilotInline: 'Show the GitHub Copilot Inline gauge',
    showCopilotInlineHint: 'Show the monthly inline suggestions quota below Credits.',
    showFableWeekly: 'Show the Fable weekly gauge',
    showFableWeeklyHint: 'Adds Claude\'s weekly window for the Fable model to the row, next to the session and weekly windows.',
    saveFailed: 'Could not save: {{reason}}',
    savedTo: 'Saved to {{file}}. The row follows the file, so a change shows at once.',
  },
} as const;
