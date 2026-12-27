// The settings screen's own UI text in English, the language every other one falls back to.

/** Every UI message of the settings screen itself, in English. */
export const EN_MESSAGES = {
  title: 'Plugin Settings',
  backToCategories: 'All settings',
  groups: {
    agents: 'Agents',
    coordination: 'Coordination',
    paseo: 'Paseo',
  },
  downloads: {
    empty: 'Create and select a Paseo folder inside Downloads.',
    choose: 'Choose destination',
    list: 'Show or refresh cached files',
    busy: 'Working…',
    note: 'Other cached files can appear here. Select only completed downloads.',
    save: 'Save to device',
    saved: 'Saved',
  },
  categories: {
    androidDownloads: {
      title: 'Android Downloads',
      description: 'Choose a folder on this device to receive a save prompt for each new file.',
    },
    peerRouting: {
      title: 'Peer Routing',
      description: 'Where each harness asks for a second opinion, by field: code review, writing review, and general questions (/peer:ask). A field with no values of its own follows the general one.',
    },
    delegation: {
      title: 'Delegation',
      description: 'Which peer takes the work requests of /peer:delegate, which may write to the project.',
    },
    workflow: {
      title: 'Workflow',
      description: 'The model each workflow skill runs on, and the peers that take the work the skills hand over.',
    },
    sessionLeases: {
      title: 'Session Leases',
      description: 'The leases session-coordination holds for the agent sessions on this machine, and their release by hand.',
    },
    newChat: {
      title: 'New Chat',
      description: 'The mode and effort a new chat of each provider starts with.',
    },
    questionAssist: {
      title: 'Question Assist',
      description: 'The model of the AI explanation and the follow-up questions about an AskUserQuestion.',
    },
    commandButtons: {
      title: 'Command Buttons',
      description: 'The buttons above the composer that run the commands a reply recommends.',
    },
    todo: { title: 'TODO', description: 'Attachment folder and categories for all workspaces.' },
    features: {
      title: 'Features',
      description: 'The Features and Q&A panels of the .ai-work documents: where a chosen document opens.',
    },
    folders: {
      title: 'Folders',
      description: 'The Folders panel\'s tree of the workspace\'s folders: the mark of each entry\'s Git state.',
    },
    providerStatus: {
      title: 'Provider Status',
      description: 'The usage and service status row of each provider in the sidebar.',
    },
  },
} as const;
