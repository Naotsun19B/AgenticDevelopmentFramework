// The turn-ending classifier on a small model on this machine, served by a local
// model server that speaks Ollama's chat API. The question is the shared closing
// prompt, sent over the 'http' transport, so that with the default address the
// closing sentence never leaves the machine.
//
// The classifier does not trust the model's self-reported confidence: small
// models put it near 0.9 whether or not they are sure. It reads the probability
// the model gave the chosen label at the token where the label starts (the
// server's logprobs), the same kind of number a decision API returns, and asks
// the guard to fall back to the regexes below the configured floor.
//
// Where the server is, which model it asks and the floor come from the guard's
// settings (guard-settings.ts).

import type { AnsweredReply, ClosingClassifier, ProviderUsage, TransportRequest } from './closing-classifier';
import { CLOSING_SYSTEM_PROMPT, renderClosingPrompt } from './closing-prompt';
import type { LocalClassifierSettings } from './guard-settings';
import { CLOSING_KINDS, type ClosingKind, parseClosingText } from './turn-ending';

/** The id the local classifier is selected by. */
export const LOCAL_CLASSIFIER_ID = 'local';

// Alternatives requested per generated token; the label token needs only the four labels' openings.
const TOP_LOGPROBS = 10;

// Most tokens the reply may have; the JSON answer is far shorter.
const CLOSING_MAX_TOKENS = 60;

// Constrains the reply to the JSON shape parseClosingText accepts.
const CLOSING_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    schema_version: { type: 'integer' },
    kind: { type: 'string', enum: [...CLOSING_KINDS] },
    confidence: { type: 'number' },
  },
  required: ['schema_version', 'kind', 'confidence'],
} as const;

/** One generated token with its log probability, as the server reports it. */
export interface TokenLogprob {
  /** The token's text. */
  token: string;

  /** Natural log of the token's probability. */
  logprob: number;

  /** The most likely alternatives at this position, the chosen token among them. */
  top_logprobs?: readonly { token: string; logprob: number }[];
}

// The parts of the server's chat reply the classifier reads.
interface ChatReply {
  // The assistant message; its content is the JSON the prompt asked for.
  message?: { content?: unknown };

  // Per-token log probabilities, present when the request asked for them.
  logprobs?: unknown;

  // Tokens read from the prompt.
  prompt_eval_count?: unknown;

  // Tokens generated.
  eval_count?: unknown;
}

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
      const labelMass = new Map<ClosingKind, number>(CLOSING_KINDS.map((candidate) => [candidate, 0]));
      for (const alternative of alternatives) {
        if (alternative.token === '') {
          continue;
        }

        const matchedKind = CLOSING_KINDS.find((candidate) => candidate.startsWith(alternative.token));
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

// The server's reply text as an object, or undefined when it is not a JSON object.
function parseChatReply(reply: AnsweredReply): ChatReply | undefined {
  if (reply.kind !== 'http') {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(reply.text);

    return (typeof parsed === 'object' && parsed !== null ? (parsed as ChatReply) : undefined);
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

function readUsage(chatReply: Readonly<ChatReply>): ProviderUsage {
  return {
    input_tokens: (typeof chatReply.prompt_eval_count === 'number' ? chatReply.prompt_eval_count : 0),
    output_tokens: (typeof chatReply.eval_count === 'number' ? chatReply.eval_count : 0),
  };
}

/** Makes the turn-ending classifier on the local model, gated by the label's token probability. */
export function createLocalClassifier(settings: Readonly<LocalClassifierSettings>): ClosingClassifier {
  return {
    id: LOCAL_CLASSIFIER_ID,
    confidenceMin: settings.labelProbabilityMin,

    request(input): TransportRequest {
      // One history-less, deterministic request with the shared prompt.
      return {
        kind: 'http',
        url: settings.url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: settings.model,
          messages: [
            { role: 'system', content: CLOSING_SYSTEM_PROMPT },
            { role: 'user', content: renderClosingPrompt(input) },
          ],
          format: CLOSING_RESPONSE_SCHEMA,
          stream: false,
          // A reasoning model would spend the whole time budget thinking otherwise.
          think: false,
          keep_alive: settings.keepAlive,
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
}
