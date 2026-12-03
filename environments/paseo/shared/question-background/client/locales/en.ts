// The question background view's UI text in English, the language every other one falls back to.

/** Every UI message of the question background view, in English. */
export const EN_MESSAGES = {
  status: {
    open: 'Awaiting answer',
    answered: 'Answered',
    cancelled: 'Cancelled',
    stale: 'Ended unanswered',
  },
  kind: {
    approval: 'Approval',
    decision: 'Decision',
  },
  summary: {
    line: '{{status}} · {{kind}} · {{askedAt}}',
    lineWithFeature: '{{status}} · {{kind}} · {{askedAt}} · {{feature}}',
  },
  load: {
    failed: 'Could not load: {{error}}',
    missing: 'This question is not in the Q&A log yet. It shows here once the question-assist Mod records it.',
  },
  question: {
    heading: 'Question',
    multipleChoice: '{{question}} (multiple choice)',
  },
  lead: {
    heading: 'Explanation before the question',
    notRecorded: 'Not recorded (a question from before question-assist Mod 0.10.0, or one asked without an explanation).',
  },
  lastPrompt: {
    heading: 'Latest instructions',
  },
  references: {
    heading: 'Related documents',
    truncated: 'Truncated because it is long.',
  },
  explanation: {
    heading: 'AI explanation',
    askButton: 'Ask {{model}} to explain',
  },
  followUp: {
    heading: 'Ask {{model}}',
    question: 'Q. {{question}}',
    answeredBy: 'Answered by {{model}}',
    placeholder: 'Ask {{model}} about this question or the explanation',
    send: 'Send',
    keptNote: 'Answers are kept in the Q&A log and can also be read from the Features panel.',
  },
} as const;
