// English, the fallback for every language and every key a translation leaves out.
// `{{- name}}` inserts a value as it is; commands and errors contain < > & that must show.

export const EN_MESSAGES = {
  action: {
    run: 'Run',
    runAgain: 'Run again',
    interrupt: 'Interrupt',
    openTerminal: 'Open terminal',
    kill: 'Kill terminal',
  },
  status: {
    hiddenCharacters: 'Contains hidden characters',
    tabCharacters: 'Contains tab characters',
    exited: '{{- shell}} · exited',
  },
  terminal: {
    name: 'Run: {{- command}}',
    output: 'Terminal',
    input: 'Terminal input',
  },
  settings: {
    section: 'Command buttons',
    showTerminalButtons: 'Terminal commands',
    showRecommendations: 'Recommended commands',
    visibleLines: 'Visible lines',
    lines_one: '{{count}} line',
    lines_other: '{{count}} lines',
    readFailed: 'Could not load settings: {{- error}}',
    saveFailed: 'Could not save settings: {{- error}}',
  },
} as const;
