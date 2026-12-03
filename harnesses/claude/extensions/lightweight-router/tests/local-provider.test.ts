// The local (Ollama) provider's codec: the request it builds, the label
// probability it reads from logprobs, and the floor the guard applies to it.

import { describe, expect, test } from 'claude-code/testing';

import { haikuProvider } from '../lib/haiku-provider';
import {
  labelProbability,
  LOCAL_CHAT_URL,
  LOCAL_LABEL_PROBABILITY_MIN,
  LOCAL_MODEL,
  localClosing,
  localProvider,
  type TokenLogprob,
} from '../lib/local-provider';
import { resolveClosing, resolveProvider } from '../lib/providers';
import { decideTurnEnding } from '../lib/turn-ending';

const CLOSING_INPUT = { closing_sentence: '進めますか', previous_sentence: '作業しました' };

// Tokens for `{"kind":"<label>` with the given alternatives at the label position; the first one is generated.
function labelTokens(alternatives: readonly { token: string; probability: number }[]): TokenLogprob[] {
  const chosen = alternatives[0] ?? { token: '', probability: 1 };

  return [
    { token: '{"', logprob: 0 },
    { token: 'kind', logprob: 0 },
    { token: '":"', logprob: 0 },
    {
      token: chosen.token,
      logprob: Math.log(chosen.probability),
      top_logprobs: alternatives.map(alternative => ({
        token: alternative.token,
        logprob: Math.log(alternative.probability),
      })),
    },
  ];
}

// An Ollama /api/chat reply carrying the given content and logprobs.
function chatReply(content: string, logprobs?: readonly TokenLogprob[]) {
  return {
    kind: 'http' as const,
    status: 200,
    ok: true,
    text: JSON.stringify({ message: { content }, logprobs, prompt_eval_count: 420, eval_count: 20 }),
  };
}

describe('local provider registration', () => {
  test('is selectable for both questions under one id', () => {
    expect(resolveProvider('local')).toBe(localProvider);
    expect(resolveClosing('local')).toBe(localClosing);
    expect(localClosing.confidenceMin).toBe(LOCAL_LABEL_PROBABILITY_MIN);
  });
});

describe('local closing request', () => {
  test('posts the two sentences to Ollama on localhost with logprobs', () => {
    const request = localClosing.request(CLOSING_INPUT, {});
    expect(request.kind).toBe('http');
    if (request.kind === 'http') {
      expect(request.url).toBe(LOCAL_CHAT_URL);
      expect(request.method).toBe('POST');
      const body = JSON.parse(request.body ?? '{}');
      expect(body.model).toBe(LOCAL_MODEL);
      expect(body.stream).toBe(false);
      expect(body.think).toBe(false);
      expect(body.logprobs).toBe(true);
      expect(body.messages[1].content).toContain('<closing>進めますか</closing>');
      expect(body.format.properties.kind.enum).toContain('asks_user_decision');
    }
  });

  test('routing stays with Haiku and never reaches the local model', () => {
    const request = localProvider.request({} as never, {});
    expect(request).toEqual(haikuProvider.request({} as never, {}));
    expect(request.kind).toBe('model');
    expect(localProvider.label).toBe('local(haiku)');
  });
});

describe('label probability', () => {
  test('renormalizes the label alternatives over the four labels', () => {
    const tokens = labelTokens([
      { token: 'asks', probability: 0.6 },
      { token: 'conditional', probability: 0.2 },
      // Not a label opening: left out of the mass.
      { token: '```', probability: 0.2 },
    ]);
    expect(Math.abs((labelProbability(tokens, 'asks_user_decision') ?? Number.NaN) - 0.75) < 1e-9).toBe(true);
    expect(Math.abs((labelProbability(tokens, 'conditional_or_wait') ?? Number.NaN) - 0.25) < 1e-9).toBe(true);
  });

  test('is undefined without a label position', () => {
    expect(labelProbability([], 'asks_user_decision')).toBe(undefined);
    expect(labelProbability([{ token: '{"schema', logprob: 0 }], 'asks_user_decision')).toBe(undefined);
  });
});

describe('local closing interpretation', () => {
  test('replaces the self-reported confidence with the label probability', () => {
    const outcome = localClosing.interpret(
      chatReply(
        '{"schema_version":1,"kind":"asks_user_decision","confidence":0.95}',
        labelTokens([
          { token: 'asks', probability: 0.5 },
          { token: 'report', probability: 0.5 },
        ]),
      ),
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.decision.kind).toBe('asks_user_decision');
      expect(Math.abs(outcome.decision.confidence - 0.5) < 1e-9).toBe(true);
      expect(outcome.usage).toEqual({ input_tokens: 420, output_tokens: 20 });
    }
  });

  test('reports zero confidence when the reply has no logprobs', () => {
    const outcome = localClosing.interpret(
      chatReply('{"schema_version":1,"kind":"declares_next_action","confidence":0.9}'),
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.decision.confidence).toBe(0);
    }
  });

  test('rejects a reply that is not Ollama JSON or not a label', () => {
    expect(localClosing.interpret({ kind: 'http', status: 200, ok: true, text: 'oops' })).toEqual({
      ok: false,
      failure: 'invalid-json',
    });
    expect(localClosing.interpret(chatReply('{"schema_version":1,"kind":"maybe","confidence":0.9}')).ok).toBe(false);
  });
});

describe('the guard applies the local floor', () => {
  test('a label below the floor falls back to the regexes', () => {
    const unsure = { schema_version: 1 as const, kind: 'report_or_other' as const, confidence: 0.7 };
    // 0.7 passes the default floor (0.6) but not the local one (0.8).
    expect(decideTurnEnding('進めますか', unsure, false).source).toBe('model');
    expect(decideTurnEnding('進めますか', unsure, false, localClosing.confidenceMin)).toEqual({
      block: 'ask',
      source: 'regex',
      regex: 'ask',
    });
  });
});
