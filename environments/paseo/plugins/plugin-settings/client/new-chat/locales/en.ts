// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    intro: 'Applied once when the draft of a new chat opens; what you change in the draft afterwards is kept. A chat a workflow skill opens on another provider starts in the same mode.',
    modeLabel: 'Mode',
    effortLabel: 'Effort',
    effortHint: 'A model that does not offer the chosen effort keeps the one Paseo picks.',
    leaveToPaseo: 'Leave to Paseo',
    unlistedOption: '{{id}} (not offered now)',
    noProviders: 'Paseo has no enabled provider.',
    providersFailed: 'Could not read the providers: {{error}}',
    readFailed: 'Could not read the settings: {{error}}',
    saveFailed: 'Could not save the settings: {{error}}',
    savedTo: 'Saved to {{file}}. A change applies from the next new chat.',
  },
} as const;
