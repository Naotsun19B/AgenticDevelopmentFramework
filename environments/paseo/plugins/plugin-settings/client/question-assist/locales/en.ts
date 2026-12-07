// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    title: 'Question Assist',
    sectionTitle: 'Model',
    modelLabel: 'Model for explanations and follow-up questions',
    modelChoiceHint: 'Used by the AI explanation and the questions you type about an AskUserQuestion, here and in the question-assist pane of Claude Code. Any model Paseo offers can be chosen: a Claude model runs through the Claude CLI, and a model of another provider runs as a hidden background agent of that provider. The Claude Code pane can only call Claude, so it uses Haiku while a model of another provider is chosen.',
    optionLabel: '{{provider}} · {{model}}',
    unlistedOption: '{{provider}} · {{model}} (not offered by Paseo now)',
    providersFailed: 'Could not read the models Paseo offers, so only the saved one is listed: {{error}}',
    readFailed: 'Could not read the setting: {{error}}',
    saveFailed: 'Could not save: {{error}}',
    fileProblem: 'The setting file could not be used: {{problem}} {{model}} is used until it is fixed.',
    savedTo: 'Saved to {{file}}. Each call reads it again, so a change applies at once.',
  },
} as const;
