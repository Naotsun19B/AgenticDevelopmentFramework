// Decision provider backed by a small model on this PC, served by Ollama on
// localhost. The turn-ending question uses the Haiku provider's prompt, sent
// over the 'http' transport so the closing sentence never leaves the machine.
//
// The turn-ending classifier does not trust the model's self-reported
// confidence: small models put it near 0.9 whether or not they are sure. It
// reads the probability the model gave the chosen label at the token where the
// label starts (Ollama's logprobs), the same kind of number a decision API
// such as Jev returns, and asks the guard to fall back to the regexes below
// LOCAL_LABEL_PROBABILITY_MIN. Measured on a labeled sample of 200 stops,
// qwen3.5:2b gated at 0.8 made fewer errors
// than Haiku in all four of the guard's error shapes, at about 0.3 s a call
// and about 3 GB of VRAM.
//
// The routing question stays with Haiku under this id. Sent to qwen3.5:2b with
// the Haiku prompt, it wrote JSON until the token cap (so every reply failed to
// parse), invented signal names, and held the GPU for about 1.5 s per prompt,
// delaying a turn-ending check that arrived meanwhile. Routing on a local model
// needs its own schema-constrained request and an evaluation first.

import type { ClosingClassifier, DecisionProvider, TransportReply, TransportRequest } from './decision-provider';
import { HAIKU_CLOSING_SYSTEM_PROMPT, haikuProvider, renderClosingPrompt } from './haiku-provider';
import { CLOSING_KINDS, type ClosingKind, parseClosingText } from './turn-ending';

/** Ollama's chat endpoint on this PC. */
export const LOCAL_CHAT_URL = 'http://127.0.0.1:11434/api/chat';

/** The model the local provider asks; chosen by the offline evaluation. */
export const LOCAL_MODEL = 'qwen3.5:2b';

/**
 * How long Ollama keeps the model loaded after a request. Long enough to stay
 * warm through a working session; after a longer break the first request pays
 * the load (about 3 s from disk, under the guard's 4 s limit) and the VRAM is
 * free in between.
 */
export const LOCAL_KEEP_ALIVE = '30m';

/** Below this label probability the guard ignores the local label and the regexes decide. */
export const LOCAL_LABEL_PROBABILITY_MIN = 0.8;

// Alternatives requested per generated token; the label token needs only the four labels' openings.
const TOP_LOGPROBS = 10;

const CLOSING_MAX_TOKENS = 60;

// Constrains the closing reply to the JSON shape parseClosingText accepts.
const CLOSING_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    schema_version: { type: 'integer' },
    kind: { type: 'string', enum: [...CLOSING_KINDS] },
    confidence: { type: 'number' },
  },
  required: ['schema_version', 'kind', 'confidence'],
} as const;

/** One generated token with its log probability, as Ollama reports it. */
export type TokenLogprob = {
  /** The token's text. */
  token: string;

  /** Natural log of the token's probability. */
  logprob: number;

  /** The most likely alternatives at this position, the chosen token among them. */
  top_logprobs?: readonly { token: string; logprob: number }[];
};

// The parts of Ollama's /api/chat reply the provider reads.
type OllamaChatReply = {
  // The assistant message; its content is the JSON the prompt asked for.
  message?: { content?: unknown };

  // Per-token log probabilities, present when the request asked for them.
  logprobs?: unknown;

  // Tokens read from the prompt.
  prompt_eval_count?: unknown;

  // Tokens generated.
  eval_count?: unknown;
};

/**
 * The probability the model gave `kind` where the label starts, renormalized
 * over the four labels; undefined when the reply carries no usable logprobs.
 *
 * Walks the generated tokens until the text ends with the opening of the kind
 * value, then sums that position's alternatives per label (a token counts
 * toward a label when the label starts with it).
 */
export function labelProbability(tokens: readonly TokenLogprob[], kind: ClosingKind): number | undefined {
  let generatedText = '';
  for (const tokenEntry of tokens) {
    if (generatedText.endsWith('"kind":"') || generatedText.endsWith('"kind": "')) {
      const alternatives = tokenEntry.top_logprobs ?? [tokenEntry];
      const labelMass = new Map<ClosingKind, number>(CLOSING_KINDS.map(candidate => [candidate, 0]));
      for (const alternative of alternatives) {
        if (alternative.token === '') {
          continue;
        }
        const matchedKind = CLOSING_KINDS.find(candidate => candidate.startsWith(alternative.token));
        if (matchedKind !== undefined) {
          labelMass.set(matchedKind, (labelMass.get(matchedKind) ?? 0) + Math.exp(alternative.logprob));
        }
      }
      const totalMass = [...labelMass.values()].reduce((sum, mass) => sum + mass, 0);

      return (totalMass > 0 ? (labelMass.get(kind) ?? 0) / totalMass : undefined);
    }
    generatedText += tokenEntry.token;
  }

  return undefined;
}

// Ollama's reply text as an object, or undefined when it is not a JSON object.
function parseChatReply(reply: Exclude<TransportReply, { kind: 'failed' }>): OllamaChatReply | undefined {
  if (reply.kind !== 'http') {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(reply.text);

    return (typeof parsed === 'object' && parsed !== null ? (parsed as OllamaChatReply) : undefined);
  } catch {
    return undefined;
  }
}

// Keeps only well-formed token entries; anything else in the field is ignored.
function readTokenLogprobs(value: unknown): TokenLogprob[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(
    (entry): entry is TokenLogprob =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as TokenLogprob).token === 'string' &&
      typeof (entry as TokenLogprob).logprob === 'number',
  );
}

function readUsage(chatReply: OllamaChatReply): { input_tokens: number; output_tokens: number } {
  return {
    input_tokens: (typeof chatReply.prompt_eval_count === 'number' ? chatReply.prompt_eval_count : 0),
    output_tokens: (typeof chatReply.eval_count === 'number' ? chatReply.eval_count : 0),
  };
}

/** The turn-ending classifier on the local model, gated by the label's token probability. */
export const localClosing: ClosingClassifier = {
  id: 'local',
  confidenceMin: LOCAL_LABEL_PROBABILITY_MIN,

  request(input): TransportRequest {
    // One history-less, deterministic request with the Haiku prompt.
    return {
      kind: 'http',
      url: LOCAL_CHAT_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LOCAL_MODEL,
        messages: [
          { role: 'system', content: HAIKU_CLOSING_SYSTEM_PROMPT },
          { role: 'user', content: renderClosingPrompt(input) },
        ],
        format: CLOSING_RESPONSE_SCHEMA,
        stream: false,
        // A reasoning model would spend the whole time budget thinking otherwise.
        think: false,
        keep_alive: LOCAL_KEEP_ALIVE,
        logprobs: true,
        top_logprobs: TOP_LOGPROBS,
        options: { temperature: 0, num_predict: CLOSING_MAX_TOKENS },
      }),
    };
  },

  interpret(reply) {
    const chatReply = parseChatReply(reply);
    if (chatReply === undefined || typeof chatReply.message?.content !== 'string') {
      return { ok: false, failure: 'invalid-json' };
    }
    const usage = readUsage(chatReply);
    const parsed = parseClosingText(chatReply.message.content);
    if (!parsed.ok) {
      return { ok: false, failure: parsed.error, usage };
    }

    // No logprobs means no trustworthy confidence: report 0 so the regexes decide.
    const probability = labelProbability(readTokenLogprobs(chatReply.logprobs), parsed.decision.kind) ?? 0;

    return { ok: true, decision: { ...parsed.decision, confidence: probability }, usage };
  },
};

/** The routing question under the local id: answered by Haiku until a local routing request is evaluated. */
export const localProvider: DecisionProvider = {
  id: 'local',
  // Shown on the routing status line and in records, so they do not claim the local model answered.
  label: 'local(haiku)',

  request(input, context) {
    return haikuProvider.request(input, context);
  },

  interpret(reply) {
    return haikuProvider.interpret(reply);
  },
};
