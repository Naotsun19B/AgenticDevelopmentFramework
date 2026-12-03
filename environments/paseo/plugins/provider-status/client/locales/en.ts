// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  sidebar: {
    itemTitle: '{{source}} status',
  },
  settings: {
    title: 'Provider status',
    sidebarRowSection: 'Sidebar row',
    showFableWeekly: 'Show the Fable weekly gauge',
    showFableWeeklyHint: 'Adds Claude\'s weekly window for the Fable model to the row, next to the session and weekly windows.',
    saveFailed: 'Could not save: {{reason}}',
  },
  details: {
    providerFallback: 'Provider',
    refresh: 'Refresh',
    refreshing: 'Refreshing...',
    loadFailed: 'Unable to load usage: {{error}}',
    refreshFailed: 'Refresh failed',
    loading: 'Loading usage...',
    noData: 'No usage data',
    accountName: '{{source}} ({{account}})',
    updated: 'Updated {{ago}}',
    noSuccessfulUpdate: 'No successful update',
    statusPage: 'Status page',
    openStatusPage: 'Open the status page',
  },
  window: {
    used: '{{percent}} used',
    usedAndReset: '{{percent}} used · {{reset}}',
    resetsIn: 'resets in {{span}}',
    resettingNow: 'resetting now',
    resetTimePassed: 'Reset time passed',
  },
  balance: {
    left: '{{remaining}} left',
    leftOf: '{{remaining}} left of {{limit}}',
    used: '{{used}} used',
    usedOf: '{{used}} used of {{limit}}',
  },
  span: {
    days: '{{days}}d',
    daysHours: '{{days}}d {{hours}}h',
    hours: '{{hours}}h',
    hoursMinutes: '{{hours}}h {{minutes}}m',
    minutes: '{{minutes}}m',
  },
  ago: {
    justNow: 'just now',
    days: '{{days}}d ago',
    hours: '{{hours}}h ago',
    minutes: '{{minutes}}m ago',
  },
  serviceState: {
    checking: 'Checking',
    operational: 'Operational',
    suspectedIssue: 'Suspected Issue',
    degradedPerformance: 'Degraded Performance',
    partialOutage: 'Partial Outage',
    majorOutage: 'Major Outage',
    monitoring: 'Monitoring',
    maintenance: 'Maintenance',
    unknown: 'Status Unknown',
    withElapsed: '{{state}} · {{elapsed}}',
  },
} as const;
