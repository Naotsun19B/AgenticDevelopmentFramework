// The plugin's UI text in English, the language every other one falls back to.

/** Every UI message of the plugin, in English. */
export const EN_MESSAGES = {
  pill: {
    title: 'Lightweight Router',
  },
  status: {
    intro: 'lightweight-router (LR) is a Mod that judges each Claude turn with a cheap model (Haiku). This shows what Claude Desktop shows in its status line.',
    nativeIntro: 'Shows the verdict of the Lightweight Router (LR) stop hook at the end of a turn.',
    awaitingVerdict: 'The verdict will appear here when the stop hook reports it.',
    settingsHeading: 'Settings',
    settingsMeaning: 'The mode, whether the turn-end guard is on, and the model that judges',
    routingHeading: 'Routing',
    turnEndGuardHeading: 'Turn-end guard',
  },
  route: {
    primary: 'The main model handles it as is',
    readOnly: 'A read-only investigation is enough',
    sourceExplorer: 'UE source research can go to a subagent',
    implWorker: 'The implementation can go to a worker',
    verify: 'The build and test checks can be delegated',
    askUser: 'A decision for the user',
    noAction: 'Nothing needs doing',
    confidence: 'confidence {{confidence}}',
    classifierFailed: 'the classifier failed, so the default',
    meaning: '{{route}} ({{confidence}}). Recorded only; the main model is not steered (shadow)',
  },
  guard: {
    blockedAsk: 'Blocked: the turn was about to end on a question in prose (asked again with the question tool)',
    blockedDeclare: 'Blocked: the turn was about to end on an announcement (made to act before ending)',
    blockedNextCommand: 'Blocked: the recommended commands broke the agreed form (asked to rewrite them)',
    blockedOther: 'Blocked ({{block}})',
    allowed: 'The last sentence is fine; the turn was allowed to end',
    decidedByModel: 'Decided by Haiku',
    decidedByRegex: 'Low confidence, so decided by regex',
    decidedByNative: 'Checked by the stop hook',
    decidedByLocalModel: 'Checked by the stop hook with the local model',
    meaning: '{{verdict}}. {{decidedBy}}',
  },
} as const;
