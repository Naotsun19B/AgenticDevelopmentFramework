// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  image: {
    saving: 'Attaching image…',
    remove: 'Remove image from answer',
    failed: 'Could not attach the image. Paste a PNG, JPEG or WebP up to 10 MiB and try again.',
  },
  pill: {
    title: 'Question context',
  },
  answerRow: {
    loading: 'Loading answer…',
    logUnavailable: 'Could not retrieve the answer from the log',
    answeredAll_one: 'Answered {{count}} question',
    answeredAll_other: 'Answered {{count}} questions',
    answeredSome_one: 'Answered {{answered}} of {{count}} question',
    answeredSome_other: 'Answered {{answered}} of {{count}} questions',
    responded: 'Replied instead of choosing',
    unanswered: 'Not answered · closed without an answer',
    refused: 'Not answered · refused',
    cancelled: 'Not answered · cancelled',
    unreadable: 'Not answered · the result could not be read',
    noOptionSelected: '(no option selected)',
    noAnswer: '(no answer)',
    notes: 'Notes: {{notes}}',
    preview: 'Preview: {{preview}}',
    showOtherOptions_one: '{{count}} other option',
    showOtherOptions_other: '{{count}} other options',
    showOptions_one: '{{count}} option',
    showOptions_other: '{{count}} options',
    hideOtherOptions: 'Hide other options',
    hideOptions: 'Hide options',
    showResult: 'Result as the agent received it',
    hideResult: 'Hide the result',
  },
} as const;
