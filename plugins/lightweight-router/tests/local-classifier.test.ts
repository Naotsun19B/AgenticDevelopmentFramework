// Tests of the local classifier's codec: the request it builds from the guard's
// settings, the label probability it reads from logprobs, and the floor it asks
// the guard to apply. They need no model server.
//
// Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/local-classifier.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { AnsweredReply } from '../core/closing-classifier.ts';
import { DEFAULT_GUARD_SETTINGS } from '../core/guard-settings.ts';
import { createLocalClassifier, labelProbability, LOCAL_CLASSIFIER_ID, type TokenLogprob } from '../core/local-classifier.ts';
import { decideTurnEnding } from '../core/turn-ending.ts';

const CLOSING_INPUT = { closing_sentence: '進めますか', previous_sentence: '作業しました' };

/** The classifier with the settings nobody changed. */
const defaultClassifier = createLocalClassifier(DEFAULT_GUARD_SETTINGS.local);

/** One alternative at the label position. */
interface LabelAlternative {
  /** The token's text. */
  token: string;

  /** The probability the model gave it. */
  probability: number;
}

/** Tokens for `{"kind":"<label>` with the given alternatives at the label position; the first one is generated. */
function labelTokens(alternatives: readonly LabelAlternative[]): TokenLogprob[] {
  const chosen = alternatives[0] ?? { token: '', probability: 1 };

  return [
    { token: '{"', logprob: 0 },
    { token: 'kind', logprob: 0 },
    { token: '":"', logprob: 0 },
    {
      token: chosen.token,
      logprob: Math.log(chosen.probability),
      top_logprobs: alternatives.map((alternative) => ({
        token: alternative.token,
        logprob: Math.log(alternative.probability),
      })),
    },
  ];
}

/** A chat reply of the server carrying the given content and logprobs. */
function chatReply(content: string, logprobs?: readonly TokenLogprob[]): AnsweredReply {
  return {
    kind: 'http',
    status: 200,
    ok: true,
    text: JSON.stringify({ message: { content }, logprobs, prompt_eval_count: 420, eval_count: 20 }),
  };
}

/** Whether two numbers are the same up to rounding. */
function isClose(actual: number | undefined, expected: number): boolean {
  return Math.abs((actual ?? Number.NaN) - expected) < 1e-9;
}

describe('the request', () => {
  test('posts the two sentences to the local server with logprobs', () => {
    const request = defaultClassifier.request(CLOSING_INPUT, {});
    assert.equal(request.kind, 'http');
    if (request.kind === 'http') {
      assert.equal(request.url, 'http://127.0.0.1:11434/api/chat');
      assert.equal(request.method, 'POST');
      const body = JSON.parse(request.body ?? '{}');
      assert.equal(body.model, 'qwen3.5:2b');
      assert.equal(body.keep_alive, '30m');
      assert.equal(body.stream, false);
      assert.equal(body.think, false);
      assert.equal(body.logprobs, true);
      assert.equal(body.options.temperature, 0);
      assert.ok(body.messages[1].content.includes('<closing>進めますか</closing>'));
      assert.ok(body.messages[1].content.includes('<previous>作業しました</previous>'));
      assert.ok(body.format.properties.kind.enum.includes('asks_user_decision'));
    }
  });

  test('takes the address, the model and the floor from the settings', () => {
    const classifier = createLocalClassifier({
      url: 'http://127.0.0.1:9000/api/chat',
      model: 'another-model',
      keepAlive: '5m',
      labelProbabilityMin: 0.65,
    });
    const request = classifier.request(CLOSING_INPUT, {});
    assert.equal(classifier.id, LOCAL_CLASSIFIER_ID);
    assert.equal(classifier.confidenceMin, 0.65);
    assert.equal(request.kind, 'http');
    if (request.kind === 'http') {
      assert.equal(request.url, 'http://127.0.0.1:9000/api/chat');
      assert.equal(JSON.parse(request.body ?? '{}').model, 'another-model');
      assert.equal(JSON.parse(request.body ?? '{}').keep_alive, '5m');
    }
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
    assert.ok(isClose(labelProbability(tokens, 'asks_user_decision'), 0.75));
    assert.ok(isClose(labelProbability(tokens, 'conditional_or_wait'), 0.25));
  });

  test('a token that opens a label counts toward it', () => {
    const tokens = labelTokens([
      { token: 'decl', probability: 0.3 },
      { token: 'declares', probability: 0.3 },
      { token: 'report', probability: 0.4 },
    ]);
    assert.ok(isClose(labelProbability(tokens, 'declares_next_action'), 0.6));
  });

  test('is undefined without a label position', () => {
    assert.equal(labelProbability([], 'asks_user_decision'), undefined);
    assert.equal(labelProbability([{ token: '{"schema', logprob: 0 }], 'asks_user_decision'), undefined);
  });
});

describe('the interpretation', () => {
  test('replaces the self-reported confidence with the label probability', () => {
    const outcome = defaultClassifier.interpret(
      chatReply(
        '{"schema_version":1,"kind":"asks_user_decision","confidence":0.95}',
        labelTokens([
          { token: 'asks', probability: 0.5 },
          { token: 'report', probability: 0.5 },
        ]),
      ),
    );
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.decision.kind, 'asks_user_decision');
      assert.ok(isClose(outcome.decision.confidence, 0.5));
      assert.deepEqual(outcome.usage, { input_tokens: 420, output_tokens: 20 });
    }
  });

  test('reports zero confidence when the reply has no logprobs', () => {
    const outcome = defaultClassifier.interpret(
      chatReply('{"schema_version":1,"kind":"declares_next_action","confidence":0.9}'),
    );
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.decision.confidence, 0);
    }
  });

  test('rejects a reply that is not the server\'s JSON or not a label', () => {
    assert.deepEqual(defaultClassifier.interpret({ kind: 'http', status: 200, ok: true, text: 'oops' }), {
      ok: false,
      failure: 'invalid-json',
    });
    assert.equal(
      defaultClassifier.interpret(chatReply('{"schema_version":1,"kind":"maybe","confidence":0.9}')).ok,
      false,
    );
    const modelReply: AnsweredReply = { kind: 'model', text: '{}', usage: { input_tokens: 0, output_tokens: 0 } };
    assert.deepEqual(defaultClassifier.interpret(modelReply), { ok: false, failure: 'invalid-json' });
  });
});

describe('the guard applies the local floor', () => {
  test('a label below the floor falls back to the regexes', () => {
    const unsure = { schema_version: 1 as const, kind: 'report_or_other' as const, confidence: 0.7 };
    // 0.7 passes the general floor (0.6) but not the local one (0.8).
    assert.equal(decideTurnEnding('進めますか', unsure, false).source, 'model');
    assert.deepEqual(decideTurnEnding('進めますか', unsure, false, defaultClassifier.confidenceMin), {
      block: 'ask',
      source: 'regex',
      regex: 'ask',
    });
  });
});
