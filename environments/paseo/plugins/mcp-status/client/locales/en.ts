// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  pill: {
    title: 'MCP servers',
    label: 'MCP',
  },
  popover: {
    heading: 'MCP servers',
    headingWithProvider: 'MCP servers · {{provider}}',
    loading: 'Loading...',
    reloading: 'Reloading the session...',
    checking: 'Checking each server...',
    notCheckedYet: 'Not checked yet',
    summary: '{{connected}} of {{loaded}} connected · checked {{time}}',
    checkAgain: 'Check again',
    reconnectAll: 'Reconnect all',
    reconnectWaitsForTurn: 'Reconnect all is available once the agent finishes its turn.',
    reconnectExplained: 'Reconnect all reloads this chat\'s session, as Reload agent does, so every MCP server reconnects.',
  },
  state: {
    unchecked: 'Not checked',
    checking: 'Checking...',
    connected: 'Connected',
    needsAuth: 'Needs sign-in',
    failed: 'Failed',
    disabled: 'Off',
  },
} as const;
