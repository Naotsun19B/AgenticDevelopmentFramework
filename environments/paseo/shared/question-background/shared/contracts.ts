// The "question background" view shared by the Features panel and the question
// plugin: everything needed to answer one AskUserQuestion call without scrolling
// back through the session. The deploy script copies this folder into each plugin
// that uses it (shared/vendored-modules/question-background/), so edit it here.

import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** The longest follow-up question accepted, in characters; the prompt builder clips to the same length. */
export const MAX_FOLLOW_UP_QUESTION_LENGTH = 1000;

/** One option of a question, as the dialog showed it. */
export interface BackgroundOption {
  /** The option's label. */
  label: string;

  /** What choosing it means, as Claude wrote it. */
  description: string;
}

/** One question of the call. */
export interface BackgroundQuestion {
  /** The short chip shown above the question. */
  header: string;

  /** The question text. */
  question: string;

  /** Whether several options may be chosen. */
  multiSelect: boolean;

  /** The options in dialog order. */
  options: readonly BackgroundOption[];

  /** The chosen label(s), once answered. */
  answer?: string;
}

/** One `.ai-work` entry the question named, with the text under it. */
export interface BackgroundReference {
  /** The ID as written (D-140, T-101), or a feature folder name. */
  id: string;

  /** 'tbd', 'backlog', 'task', 'check', 'decision' or 'feature'. */
  kind: string;

  /** The entry's title line. */
  title: string;

  /** Absolute path of the document that holds it; empty when unknown. */
  file: string;

  /** The entry's own section of that document as Markdown; empty when it could not be read. */
  excerpt: string;

  /** True when the section was longer than the excerpt. */
  isExcerptTruncated: boolean;
}

/** One question typed to the model about the call, with the reply. */
export interface BackgroundFollowUp {
  /** What the person asked. */
  question: string;

  /** What the model answered. */
  reply: string;

  /** When it was asked, ISO 8601; empty in logs older than the field. */
  askedAt: string;

  /** The model that answered, as the setting named it; absent in logs older than the field. */
  model?: string;
}

/** Everything the view shows about one AskUserQuestion call. */
export interface QuestionBackground {
  /** The tool call's ID. */
  id: string;

  /** Where the question stands. */
  status: 'open' | 'answered' | 'cancelled' | 'stale';

  /** Whether it asked for an approval or a decision. */
  kind: 'approval' | 'decision';

  /** The feature the question belongs to; empty when unknown. */
  feature: string;

  /** When it was asked, in epoch milliseconds. */
  askedMs: number;

  /** The person's latest prompt before the question, shortened. */
  lastPrompt: string;

  /** The tail of what Claude wrote just before asking; empty when none was logged. */
  lead: string;

  /** The questions of the call. */
  questions: readonly BackgroundQuestion[];

  /** The answer typed under "Other", when there is one. */
  freeform?: string;

  /** The AI explanation; empty until someone asks for one. */
  explanation: string;

  /** Questions typed to the model about the call, oldest first. */
  followUps: readonly BackgroundFollowUp[];

  /** What the question was about, with the text of each entry. */
  references: readonly BackgroundReference[];
}

/** Which call to show: by its tool call ID, or by its question texts when the ID is not logged. */
const RECORD_SELECTOR = {
  directory: z.string().min(1),
  recordId: z.string(),
  questionTexts: z.array(z.string()),
};

/**
 * Reads one call from the question-assist log of `directory` with its referenced
 * `.ai-work` sections. `background` is null when the log has no such call, for
 * example when the question-assist Mod is not installed in that session.
 * `model` is the model a new explanation or follow-up question goes to.
 */
export const backgroundRead = defineRpc({
  name: 'question-background.read',
  input: z.object(RECORD_SELECTOR),
  output: z.object({
    background: z.custom<QuestionBackground | null>((value) => typeof value === 'object'),
    model: z.string(),
  }),
});

/** Has the configured model write the explanation of one call and stores it on the log line. */
export const backgroundExplain = defineRpc({
  name: 'question-background.explain',
  input: z.object(RECORD_SELECTOR),
  output: z.object({ explanation: z.string() }),
});

/** Asks the configured model one question about a call and appends the exchange to the log line. */
export const backgroundAsk = defineRpc({
  name: 'question-background.ask',
  input: z.object({
    ...RECORD_SELECTOR,
    question: z.string().trim().min(1).max(MAX_FOLLOW_UP_QUESTION_LENGTH),
  }),
  output: z.object({
    followUp: z.custom<BackgroundFollowUp>((value) => typeof value === 'object' && value !== null),
  }),
});
