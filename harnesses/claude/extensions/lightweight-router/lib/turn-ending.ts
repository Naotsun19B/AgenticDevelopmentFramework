// Turn-ending guard: the closing sentence decides whether the turn may end.
// Replaces the semantic part of an earlier, regex-only stop hook script with a
// classifier (Haiku by default), keeping that script's regexes as the
// fallback so a failed or unsure classifier is never worse than before.
//
// CLAUDE.md rules enforced here:
//   - ends in a question ("...ますか")  -> it belongs in AskUserQuestion, not prose
//   - ends in a declaration ("...します") with nothing that will wake the
//     session -> do it first, then report it in the past tense
// The deterministic parts (stop_hook_active, an AskUserQuestion after the
// text, pending background work) stay rules; only the meaning of the sentence
// goes to the classifier.

export const CLOSING_SCHEMA_VERSION = 1

export const CLOSING_KINDS = [
  'asks_user_decision',
  'declares_next_action',
  'conditional_or_wait',
  'report_or_other',
] as const

export type ClosingKind = (typeof CLOSING_KINDS)[number]

export type ClosingDecision = {
  schema_version: typeof CLOSING_SCHEMA_VERSION
  kind: ClosingKind
  confidence: number
}

export type ClosingInput = {
  // The last sentence of the final text, at most SENTENCE_LIMIT characters.
  closing_sentence: string
  // The sentence before it, for context only.
  previous_sentence: string
}

export type ClosingParse = { ok: true; decision: ClosingDecision } | { ok: false; error: 'invalid-json' | 'schema-mismatch' }

// Below this the classifier's label is not trusted and the regexes decide.
export const CLOSING_CONFIDENCE_MIN = 0.6
export const SENTENCE_LIMIT = 160

// ---- the original script's regexes (fallback and comparison baseline) ----
// Kept verbatim from that script, except SENTENCE_END below.

const ASKING =
  /(ますか|ましょうか|でしょうか|ませんか|よろしいですか)(?!ら)|[？?]\s*$|ですか\s*[。．.]?\s*$|(?:教えて|お聞かせ|ご判断|ご指示|お選び|選んで|お決め|決めて)(?:ください|下さい)\s*[。．.]?\s*$/

const DECLARING = /(します|いたします|していきます|進みます|移ります|始めます|続けます|戻ります|入ります|向かいます)\s*[。．.!！]?\s*$/

const CONDITIONAL = /待って|待ち|待機|次第|完了後|見てから|ご指示|承認|たら|だら|れば|なら/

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

export type RegexVerdict = 'ask' | 'declare' | 'conditional' | 'none'

export const regexVerdict = (sentence: string): RegexVerdict => {
  if (ASKING.test(sentence)) {
    return 'ask'
  }
  if (CONDITIONAL.test(sentence)) {
    return 'conditional'
  }

  return DECLARING.test(sentence) ? 'declare' : 'none'
}

const sentences = (text: string): string[] =>
  text
    .replace(CODE_FENCE, '\n')
    .trimEnd()
    .split(SENTENCE_END)
    .map(part => part.trim())
    .filter(part => HAS_WORD.test(part))

export const closingInput = (text: string): ClosingInput => {
  const parts = sentences(text)
  const clip = (s: string | undefined): string => (s ?? '').slice(-SENTENCE_LIMIT)

  return { closing_sentence: clip(parts.at(-1)), previous_sentence: clip(parts.at(-2)) }
}

// ---- classifier output ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const validateClosing = (value: unknown): ClosingParse => {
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
    return { ok: false, error: 'schema-mismatch' }
  }

  return {
    ok: true,
    decision: { schema_version: CLOSING_SCHEMA_VERSION, kind: value.kind as ClosingKind, confidence: value.confidence },
  }
}

export const parseClosingText = (text: string): ClosingParse => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) {
    return { ok: false, error: 'invalid-json' }
  }
  try {
    return validateClosing(JSON.parse(text.slice(start, end + 1)))
  } catch {
    return { ok: false, error: 'invalid-json' }
  }
}

// ---- the verdict ----

export type GuardBlock = 'ask' | 'declare'

export type GuardVerdict = {
  block: GuardBlock | null
  // Who decided: the classifier, or the regexes because it could not.
  source: 'model' | 'regex'
  regex: RegexVerdict
}

export const decideTurnEnding = (
  sentence: string,
  classified: ClosingDecision | null,
  hasWakeSource: boolean,
  confidenceMin: number = CLOSING_CONFIDENCE_MIN,
): GuardVerdict => {
  const regex = regexVerdict(sentence)

  if (classified !== null && classified.confidence >= confidenceMin) {
    const block =
      classified.kind === 'asks_user_decision'
        ? 'ask'
        : classified.kind === 'declares_next_action' && !hasWakeSource
          ? 'declare'
          : null

    return { block, source: 'model', regex }
  }

  const block = regex === 'ask' ? 'ask' : regex === 'declare' && !hasWakeSource ? 'declare' : null

  return { block, source: 'regex', regex }
}

// What the regexes alone would have blocked, for the comparison record.
export const regexBlock = (regex: RegexVerdict, hasWakeSource: boolean): GuardBlock | null =>
  regex === 'ask' ? 'ask' : regex === 'declare' && !hasWakeSource ? 'declare' : null

const ASK_MESSAGE =
  'Your closing sentence asks the user to decide something, in prose:\n' +
  '  "{sentence}"\n' +
  'CLAUDE.md requires AskUserQuestion for this. Re-ask with the tool: put the ' +
  'recommended option first and mark it "(推奨)", and fold any other pending ' +
  'decisions into the same call (up to 4). If it was not really a question, ' +
  'rewrite the ending as a statement.'

const DECLARE_MESSAGE =
  'Your closing sentence declares what you will do next, and nothing is ' +
  'running that would wake the session to do it:\n' +
  '  "{sentence}"\n' +
  'No background task is in flight and no Monitor or scheduled wake-up is ' +
  'outstanding, so ending here stops the round silently. CLAUDE.md requires the ' +
  'work to happen before the sentence: run it now, then report it in the past ' +
  'tense. If the sentence was describing something rather than announcing your ' +
  'own next action, rewrite the ending so it does not read as a declaration.'

export const blockMessage = (block: GuardBlock, sentence: string): string =>
  (block === 'ask' ? ASK_MESSAGE : DECLARE_MESSAGE).replace('{sentence}', sentence)

// Background work that will wake the session, from the Stop input. The engine
// lists only in-flight tasks in background_tasks (empty when nothing runs), and
// session_crons holds every scheduled wake-up, so any entry counts.
export const hasWakeSource = (
  backgroundTasks: readonly unknown[] | undefined,
  crons: readonly unknown[] | undefined,
): boolean => (backgroundTasks ?? []).length > 0 || (crons ?? []).length > 0
