// The state contract of question-assist: the values the pane draws from.

/** Whether a question only asks to go ahead or asks for a real choice. */
export type QaKind = 'approval' | 'decision';

/** Where one question stands. */
export type QaStatus = 'open' | 'answered' | 'cancelled';

/** Where the on-demand AI explanation of one question stands. */
export type QaExplainState = 'none' | 'pending' | 'done' | 'error';

/** Where one follow-up question to the small model stands. */
export type QaFollowUpState = 'pending' | 'done' | 'error';

/** One question the person typed in the pane about a question, and the small model's reply. */
export interface QaFollowUp {
  /** What the person asked. */
  question: string;

  /** The reply, the reason it failed, or '' while pending. */
  reply: string;

  /** Pending, done or failed. */
  state: QaFollowUpState;

  /** When it was asked, ms since the epoch. */
  askedAtMs: number;

  /** Tokens the reply spent (input + output + cache), when it ran. */
  tokens?: number;
}

/** What kind of `.ai-work` document a reference points into. */
export type QaReferenceKind = 'tbd' | 'backlog' | 'task' | 'check' | 'decision' | 'feature';

/** One option of a question, as the dialog showed it. */
export interface QaOption {
  /** The option's label. */
  label: string;

  /** What choosing it means, as the agent wrote it. */
  description: string;

  /** The preview shown while the option is focused, when there was one. */
  preview?: string;
}

/** One question of a call that asks the person. */
export interface QaQuestion {
  /** The question text. */
  question: string;

  /** The short chip shown above the question. */
  header: string;

  /** Whether several options may be chosen. */
  multiSelect: boolean;

  /** The options in dialog order. */
  options: QaOption[];
}

/** One `.ai-work` entry a question names or touches. */
export interface QaReference {
  /** The id as written (`D-140`, `T-101`) or, for a feature, its folder name. */
  id: string;

  /** Which ledger or document it lives in. */
  kind: QaReferenceKind;

  /** The entry's title line, markdown stripped. */
  title: string;

  /** A few lines under the title (status, priority, first sentences). */
  detail: string[];

  /** The file it lives in, relative to the project root, forward slashes; '' when not found. */
  file: string;

  /** 1-based line of the entry's heading; 0 when not found. */
  line: number;

  /** The feature folder the entry belongs to, when it belongs to one. */
  feature?: string;
}

/** One call that asks the person, and what became of it. */
export interface QaEntry {
  /** The tool_use id of the call. */
  id: string;

  /** When the question was asked, ms since the epoch. */
  askedAtMs: number;

  /** When it was answered or cancelled, ms since the epoch. */
  closedAtMs?: number;

  /** Approval-only or a real decision. */
  kind: QaKind;

  /** Open, answered or cancelled. */
  status: QaStatus;

  /** The questions in dialog order. */
  questions: QaQuestion[];

  /** The answers keyed by question text; free text under the dialog's "Other" included. */
  answers: Record<string, string>;

  /** The `.ai-work` entries the question names, resolved. */
  references: QaReference[];

  /** The feature the question belongs to, when one could be told. */
  feature?: string;

  /** The person's latest prompt before the question. */
  lastPrompt: string;

  /** The tail of the agent's text since that prompt. */
  lead: string;

  /** Where the on-demand AI explanation stands. */
  explainState: QaExplainState;

  /** The explanation, or the reason it failed. */
  explanation: string;

  /** Tokens the explanation spent (input + output + cache), when it ran. */
  explainTokens?: number;

  /** The person's follow-up questions to the small model, oldest first. */
  followUps: QaFollowUp[];
}
