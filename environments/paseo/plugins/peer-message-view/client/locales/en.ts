// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  call: {
    labelWithIdleNotice: '{{label}} · notify when idle',
  },
  delivery: {
    delivered: 'Delivered',
    notDelivered: 'Not delivered',
    notDeliveredBecause: 'Not delivered: {{reason}}',
    noReadableResult: 'No readable result',
    withDetail: '{{headline}} · {{detail}}',
  },
  message: {
    subscriptionOnly: '(no message: waits for the recipient to go idle)',
    fold: 'Fold message',
    expand_one: 'Full message ({{count}} more line)',
    expand_other: 'Full message ({{count}} more lines)',
  },
} as const;
