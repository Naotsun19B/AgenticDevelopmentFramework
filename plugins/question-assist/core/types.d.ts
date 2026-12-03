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

  /** The model the question was sent to, as the setting named it; absent in entries older than the field. */
  model?: string;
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

/** How the host reports the end of a call that asks the person. */
export type QaCallEnd = 'completed' | 'failed' | 'canceled';

/**
 * What became of a finished call that asks the person: answered, replied to in the person's
 * own words instead, closed without an answer, refused, cancelled, or a result that could not be read.
 */
export type QaAnswerOutcome = 'answered' | 'responded' | 'unanswered' | 'refused' | 'cancelled' | 'unreadable';

/** One question of a finished call, with what the person picked. */
export interface QaAnsweredQuestion {
  /** The question as it was asked. */
  question: QaQuestion;

  /** Whether the result carries an answer or notes for this question. */
  isAnswered: boolean;

  /** The options picked, in the order the answer names them. */
  chosenOptions: QaOption[];

  /** The options not picked, in dialog order. */
  otherOptions: QaOption[];

  /** The part of the answer that names no option (text the person typed), '' when none. */
  freeText: string;

  /** The person's notes on the answer, '' when none. */
  notes: string;

  /** The preview the person had selected, '' when none. */
  preview: string;
}

/** A finished call that asks the person, read for drawing. */
export interface QaAnswerSummary {
  /** What became of the call. */
  outcome: QaAnswerOutcome;

  /** Every question asked, in dialog order; nothing is picked unless the outcome is 'answered'. */
  questions: QaAnsweredQuestion[];

  /** The person's own words instead of picking options when the outcome is 'responded', else ''. */
  response: string;

  /** The result text as the agent received it, kept so that a result that could not be read is not lost. */
  resultText: string;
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

  /** The model the explanation was asked of, as the setting named it; absent until one runs. */
  explainModel?: string;

  /** The person's follow-up questions to the small model, oldest first. */
  followUps: QaFollowUp[];
}
