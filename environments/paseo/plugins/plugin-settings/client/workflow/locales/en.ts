// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  title: 'Workflow',
  steps: {
    sectionTitle: 'Model of each step',
    intro: 'When a chat runs one of these workflow skills, Paseo first moves it to the model set here. A model of the same provider is switched in the chat; a model of another provider gets a new chat in the same workspace, which takes the skill.',
    keepCurrent: "Keep the chat's model",
    unavailable: '{{provider}} / {{model}} (not offered now)',
    optionLabel: '{{provider}} · {{model}}',
    phaseSpec: 'Specification',
    phasePlan: 'Planning',
    phaseBuild: 'Building and testing',
    phaseWrapUp: 'Wrapping up',
    providersFailed: 'Could not list the providers and models: {{reason}}',
    readFailed: 'Could not read the routing: {{reason}}',
    saveFailed: 'Could not save: {{reason}}',
    savedTo: 'Saved to {{file}}. The workflow-routing and command-buttons plugins read it again on each use.',
  },
  delegation: {
    sectionTitle: 'Delegation within steps',
    intro: 'Which peer takes the builds, test runs and small fixes the workflow skills hand over. Set with /workflow:set-delegation too.',
  },
} as const;
