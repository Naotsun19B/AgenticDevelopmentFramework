// Turn-ending guard: the closing sentence of a reply decides whether the turn may end.
//
// Two endings stop a session silently and are therefore refused:
//   - the reply ends in a question put to the person in prose, where the agent
//     should have asked with its question tool
//   - the reply ends in a declaration of what the agent will do next, with
//     nothing in flight that would wake the session to do it
//
// The meaning of the sentence goes to a classifier (see closing-classifier.ts).
// The regexes of the stop hook script this guard grew out of stay as the
// fallback, so a failed or unsure classifier is never worse than that script.
// What is deterministic (a stop that was already sent back, a question tool
// called after the text, pending background work) is decided by whoever hosts
// the guard, before and around these functions.
//
// Pure functions only, importing nothing, so that the file can be copied as it
// is into any host and tested without one.

/** Version of the shape a classifier answers in. */
export const CLOSING_SCHEMA_VERSION = 1;

/** What a closing sentence can be. */
export const CLOSING_KINDS = [
  'asks_user_decision',
  'declares_next_action',
  'conditional_or_wait',
  'report_or_other',
] as const;

/** One of the kinds of closing sentence. */
export type ClosingKind = (typeof CLOSING_KINDS)[number];

/** A classifier's answer about one closing sentence. */
export interface ClosingDecision {
  /** Version of this shape. */
  schema_version: typeof CLOSING_SCHEMA_VERSION;

  /** What the sentence is. */
  kind: ClosingKind;

  /** How sure the classifier is, from 0 to 1. */
  confidence: number;
}

/** What a classifier is asked about. */
export interface ClosingInput {
  /** The last sentence of the final text, at most SENTENCE_LIMIT characters. */
  closing_sentence: string;

  /** The sentence before it, for context only. */
  previous_sentence: string;
}

/** Why a classifier's text could not be read as a decision. */
export type ClosingParseError = 'invalid-json' | 'schema-mismatch';

/** A classifier's text read as a decision, or why it could not be. */
export type ClosingParse = { ok: true; decision: ClosingDecision } | { ok: false; error: ClosingParseError };

/** Below this confidence a classifier's label is not trusted and the regexes decide. */
export const CLOSING_CONFIDENCE_MIN = 0.6;

/** Longest sentence handed to a classifier, in characters, counted from its end. */
export const SENTENCE_LIMIT = 160;

// ---- the original script's regexes (fallback and comparison baseline) ----
// Kept verbatim from that script, except SENTENCE_END below.

const ASKING =
  /(ますか|ましょうか|でしょうか|ませんか|よろしいですか)(?!ら)|[？?]\s*$|ですか\s*[。．.]?\s*$|(?:教えて|お聞かせ|ご判断|ご指示|お選び|選んで|お決め|決めて)(?:ください|下さい)\s*[。．.]?\s*$/;

const DECLARING = /(します|いたします|していきます|進みます|移ります|始めます|続けます|戻ります|入ります|向かいます)\s*[。．.!！]?\s*$/;

const CONDITIONAL = /待って|待ち|待機|次第|完了後|見てから|ご指示|承認|たら|だら|れば|なら/;

// Where one sentence ends. This is the one regex that differs from the original
// script, which split on every half-width '.', '!' and '?'. That cut file names,
// version numbers and URLs in half ("Notes.md に記録します" became "md に記録します"),
// and the classifier misread the fragment. A half-width mark now ends a sentence
// only at the end of the text or before whitespace or a closing bracket, quote or
// emphasis mark. Full-width marks and line breaks always end one.
const SENTENCE_END = /[。．！？\n]|[.!?](?=[\s)）」』*"']|$)/;

// A fenced code block is not prose, so a reply that ends with one is judged by
// the sentence before the block.
const CODE_FENCE = /```[\s\S]*?```/g;

// A part needs a letter or a digit to count as a sentence. Leftovers such as a
// closing "**" or "」" after the final mark must not become the closing sentence.
const HAS_WORD = /[\p{L}\p{N}]/u;

/** What the regexes read a sentence as. */
export type RegexVerdict = 'ask' | 'declare' | 'conditional' | 'none';

/** Reads a sentence with the regexes alone. */
export function regexVerdict(sentence: string): RegexVerdict {
  if (ASKING.test(sentence)) {
    return 'ask';
  }

  if (CONDITIONAL.test(sentence)) {
    return 'conditional';
  }

  return (DECLARING.test(sentence) ? 'declare' : 'none');
}

// The sentences of a text, in order, without its code blocks.
function sentencesOf(text: string): string[] {
  return text
    .replace(CODE_FENCE, '\n')
    .trimEnd()
    .split(SENTENCE_END)
    .map((part) => part.trim())
    .filter((part) => HAS_WORD.test(part));
}

/** Cuts the closing sentence and the one before it out of a reply. */
export function closingInput(text: string): ClosingInput {
  const sentences = sentencesOf(text);
  const clip = (sentence: string | undefined): string => (sentence ?? '').slice(-SENTENCE_LIMIT);

  return { closing_sentence: clip(sentences.at(-1)), previous_sentence: clip(sentences.at(-2)) };
}

/** Whether the final prose ends in a question mark after Markdown formatting. */
export function endsWithQuestionMark(text: string): boolean {
  const prose = text.replace(CODE_FENCE, '\n').trimEnd();
  return /[?？][\s*_'"」』）)]*$/.test(prose);
}

// ---- classifier output ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks a value against the shape a classifier must answer in. */
export function validateClosing(value: unknown): ClosingParse {
  if (
    !isRecord(value) ||
    value.schema_version !== CLOSING_SCHEMA_VERSION ||
    typeof value.kind !== 'string' ||
    !(CLOSING_KINDS as readonly string[]).includes(value.kind) ||
    typeof value.confidence !== 'number' ||
    Number.isNaN(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1
  ) {
    return { ok: false, error: 'schema-mismatch' };
  }

  return {
    ok: true,
    decision: { schema_version: CLOSING_SCHEMA_VERSION, kind: value.kind as ClosingKind, confidence: value.confidence },
  };
}

/** Reads the one JSON object in a classifier's text as a decision. */
export function parseClosingText(text: string): ClosingParse {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { ok: false, error: 'invalid-json' };
  }

  try {
    return validateClosing(JSON.parse(text.slice(start, end + 1)));
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
}

// ---- the verdict ----

/** Why a stop is refused: a question in prose, or a declaration with nothing to wake the session. */
export type GuardBlock = 'ask' | 'declare';

/** What the guard decided about one stop. */
export interface GuardVerdict {
  /** Why the stop is refused, or null when the turn may end. */
  block: GuardBlock | null;

  /** Who decided: the classifier, or the regexes because it could not. */
  source: 'model' | 'regex';

  /** What the regexes read the sentence as, whoever decided. */
  regex: RegexVerdict;
}

/** What the regexes alone would refuse a stop for. */
export function regexBlock(regex: RegexVerdict, hasWakeSource: boolean): GuardBlock | null {
  if (regex === 'ask') {
    return 'ask';
  }

  return (regex === 'declare' && !hasWakeSource ? 'declare' : null);
}

// What a classifier's label refuses a stop for.
function labelBlock(kind: ClosingKind, hasWakeSource: boolean): GuardBlock | null {
  if (kind === 'asks_user_decision') {
    return 'ask';
  }

  return (kind === 'declares_next_action' && !hasWakeSource ? 'declare' : null);
}

/**
 * Decides whether a turn may end on a sentence.
 *
 * The classifier's label decides when there is one and its confidence reaches
 * the floor; otherwise the regexes decide.
 */
export function decideTurnEnding(
  sentence: string,
  classified: ClosingDecision | null,
  hasWakeSource: boolean,
  confidenceMin: number = CLOSING_CONFIDENCE_MIN,
): GuardVerdict {
  const regex = regexVerdict(sentence);
  if (classified !== null && classified.confidence >= confidenceMin) {
    return { block: labelBlock(classified.kind, hasWakeSource), source: 'model', regex };
  }

  return { block: regexBlock(regex, hasWakeSource), source: 'regex', regex };
}

/**
 * Returns whether something will wake the session after this stop: background
 * work in flight, or a scheduled wake-up. Any entry in either list counts.
 */
export function hasWakeSource(
  backgroundTasks: readonly unknown[] | undefined,
  scheduledWakeups: readonly unknown[] | undefined,
): boolean {
  return (backgroundTasks ?? []).length > 0 || (scheduledWakeups ?? []).length > 0;
}
