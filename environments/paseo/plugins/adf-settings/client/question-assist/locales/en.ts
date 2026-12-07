// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    title: 'Question Assist',
    sectionTitle: 'Model',
    modelLabel: 'Model for explanations and follow-up questions',
    modelHint: 'Used by the AI explanation and the questions you type about an AskUserQuestion, here and in the question-assist pane of Claude Code. An alias uses the newest model of that family.',
    anotherModel: 'Another model ID',
    modelIdLabel: 'Model ID',
    modelIdHint: 'A full model ID, such as claude-sonnet-4-5-20250929. A model the CLI does not know fails when it is called, with the reason shown there.',
    modelIdRule: 'Enter a model ID of letters, digits and . _ : @ / [ ] -, starting with a letter or digit, within {{maxLength}} characters.',
    inUse: 'In use: {{model}}',
    save: 'Save',
    readFailed: 'Could not read the setting: {{error}}',
    saveFailed: 'Could not save: {{error}}',
    fileProblem: 'The setting file could not be used: {{problem}} {{model}} is used until it is fixed.',
    savedTo: 'Saved to {{file}}. Each call reads it again, so a change applies at once.',
  },
} as const;
