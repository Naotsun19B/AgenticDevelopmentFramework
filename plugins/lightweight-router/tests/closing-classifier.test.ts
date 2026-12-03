// Tests of the one way a classifier is asked: the request goes to the host's
// transport, the reply comes back through the classifier, and every failure
// becomes an outcome, never an exception.
//
// Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/closing-classifier.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type AnsweredReply,
  classifyClosing,
  type ClosingClassifier,
  type ClosingOutcome,
  type TransportReply,
  type TransportRequest,
} from '../core/closing-classifier.ts';
import { renderClosingPrompt } from '../core/closing-prompt.ts';
import { DEFAULT_GUARD_SETTINGS } from '../core/guard-settings.ts';
import { createLocalClassifier } from '../core/local-classifier.ts';

const CLOSING_INPUT = { closing_sentence: '進めますか', previous_sentence: '作業しました' };

const USAGE = { input_tokens: 12, output_tokens: 3 };

/** What a transport was asked to run. */
interface Sent {
  /** The request. */
  request: TransportRequest;

  /** The time limit it was given. */
  timeoutMs: number;
}

/** A classifier that asks a model and answers whatever `interpret` says. */
function modelClassifier(interpret: (reply: AnsweredReply) => ClosingOutcome): ClosingClassifier {
  return {
    id: 'sample',
    request(input, context) {
      const prompt = `${renderClosingPrompt(input)} key=${context.credential ?? 'none'}`;

      return { kind: 'model', model: 'sample-model', system: 'system', prompt, maxTokens: 60 };
    },
    interpret,
  };
}

/** A transport that records what it was asked and answers with the given reply. */
function recordingTransport(
  reply: TransportReply,
  sent: Sent[],
): (request: TransportRequest, timeoutMs: number) => Promise<TransportReply> {
  return async (request, timeoutMs) => {
    sent.push({ request, timeoutMs });

    return reply;
  };
}

describe('asking a classifier', () => {
  test('the request carries the credential and the time limit, and the decision comes back', async () => {
    const sent: Sent[] = [];
    const classifier = modelClassifier((reply) => ({
      ok: true,
      decision: { schema_version: 1, kind: 'asks_user_decision', confidence: 0.9 },
      usage: (reply.kind === 'model' ? reply.usage : undefined),
    }));
    const send = recordingTransport({ kind: 'model', text: 'ignored', usage: USAGE }, sent);

    const outcome = await classifyClosing(classifier, CLOSING_INPUT, send, { credential: 'secret', timeoutMs: 1500 });

    assert.deepEqual(outcome, {
      ok: true,
      decision: { schema_version: 1, kind: 'asks_user_decision', confidence: 0.9 },
      usage: USAGE,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.timeoutMs, 1500);
    assert.equal(sent[0]?.request.kind, 'model');
    if (sent[0]?.request.kind === 'model') {
      assert.ok(sent[0].request.prompt.includes('<closing>進めますか</closing>'));
      assert.ok(sent[0].request.prompt.endsWith('key=secret'));
    }
  });

  test('a transport that failed is reported with its reason and never interpreted', async () => {
    const classifier = modelClassifier(() => {
      throw new Error('must not be called');
    });
    const send = recordingTransport({ kind: 'failed', failure: 'timeout', usage: USAGE }, []);

    assert.deepEqual(await classifyClosing(classifier, CLOSING_INPUT, send, { timeoutMs: 4000 }), {
      ok: false,
      failure: 'timeout',
      usage: USAGE,
    });
  });

  test('a classifier\'s own failure is passed on', async () => {
    const classifier = modelClassifier(() => ({ ok: false, failure: 'invalid-json', usage: USAGE }));
    const send = recordingTransport({ kind: 'model', text: 'oops', usage: USAGE }, []);

    assert.deepEqual(await classifyClosing(classifier, CLOSING_INPUT, send, { timeoutMs: 4000 }), {
      ok: false,
      failure: 'invalid-json',
      usage: USAGE,
    });
  });

  test('a decision outside the schema is refused even when the classifier accepted it', async () => {
    const classifier = modelClassifier(() => ({
      ok: true,
      decision: { schema_version: 1, kind: 'asks_user_decision', confidence: 7 },
      usage: USAGE,
    }));
    const send = recordingTransport({ kind: 'model', text: 'ignored', usage: USAGE }, []);

    assert.deepEqual(await classifyClosing(classifier, CLOSING_INPUT, send, { timeoutMs: 4000 }), {
      ok: false,
      failure: 'schema-mismatch',
      usage: USAGE,
    });
  });

  test('a classifier or a transport that throws becomes an outcome', async () => {
    const throwingClassifier = modelClassifier(() => {
      throw new Error('broken');
    });
    const send = recordingTransport({ kind: 'model', text: 'ignored', usage: USAGE }, []);
    const throwingSend = async (): Promise<TransportReply> => {
      throw new Error('socket closed');
    };
    const workingClassifier = modelClassifier(() => ({ ok: false, failure: 'empty-reply' }));

    assert.deepEqual(await classifyClosing(throwingClassifier, CLOSING_INPUT, send, { timeoutMs: 4000 }), {
      ok: false,
      failure: 'exception',
    });
    assert.deepEqual(await classifyClosing(workingClassifier, CLOSING_INPUT, throwingSend, { timeoutMs: 4000 }), {
      ok: false,
      failure: 'exception',
    });
  });

  test('the local classifier runs through the same path over HTTP', async () => {
    const sent: Sent[] = [];
    const content = '{"schema_version":1,"kind":"report_or_other","confidence":0.9}';
    const logprobs = [
      { token: '{"schema_version":1,"kind":"', logprob: 0 },
      { token: 'report', logprob: Math.log(0.9), top_logprobs: [{ token: 'report', logprob: Math.log(0.9) }] },
    ];
    const reply: TransportReply = {
      kind: 'http',
      status: 200,
      ok: true,
      text: JSON.stringify({ message: { content }, logprobs }),
    };
    const classifier = createLocalClassifier(DEFAULT_GUARD_SETTINGS.local);

    const outcome = await classifyClosing(classifier, CLOSING_INPUT, recordingTransport(reply, sent), {
      timeoutMs: DEFAULT_GUARD_SETTINGS.timeoutMs,
    });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.decision.kind, 'report_or_other');
      assert.equal(outcome.decision.confidence, 1);
    }
    assert.equal(sent[0]?.request.kind, 'http');
  });
});
