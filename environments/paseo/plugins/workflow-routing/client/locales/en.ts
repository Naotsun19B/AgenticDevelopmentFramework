// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  item: {
    routed: 'Workflow: {{skill}} → {{model}}',
    switchFailed: 'Workflow: could not switch to {{model}}',
    runInNewChat: 'Run in new {{provider}} chat ({{model}})',
    unknownChat: 'Could not tell which chat this composer belongs to.',
  },
} as const;
