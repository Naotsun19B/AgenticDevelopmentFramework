// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  pill: {
    title: 'MCP servers',
    label: 'MCP',
  },
  popover: {
    on: 'Enabled',
    tools: 'Tools',
    live: 'Session · ',
    refresh: 'Refresh list',
    probe: 'Probe',
    enable: 'Enable',
    disable: 'Disable',
    cancel: 'Cancel',
    restart: 'Restart process',
    reconnect: 'Reconnect',
    global: 'Changes config.toml for all Codex chats. Reload the session to apply.',
    project: 'Changes settings for this project. Reload if needed.',
    explanation: 'Tap a server for actions. Probes start separate connections. Tool names may be partial.',
    heading: 'MCP servers',
    headingWithProvider: 'MCP servers · {{provider}}',
    loading: 'Loading...',
    reloading: 'Reloading the session...',
    checking: 'Updating…',
    notCheckedYet: 'Not checked yet',
    summary: '{{connected}} reachable · {{loaded}} enabled · {{time}}',
    checkAgain: 'Probe all',
    reconnectAll: 'Reconnect all',
    reconnectWaitsForTurn: 'Reconnect all is available once the agent finishes its turn.',
    reconnectExplained: 'Reconnect all reloads this chat\'s session, as Reload agent does, so every MCP server reconnects.',
  },
  state: {
    unchecked: 'Not checked',
    checking: 'Checking...',
    connected: 'Reachable',
    needsAuth: 'Needs sign-in',
    failed: 'Failed',
    disabled: 'Off',
  },
} as const;
