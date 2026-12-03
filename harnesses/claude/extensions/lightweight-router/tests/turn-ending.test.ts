// What this harness adds to the pack's turn-ending judgement: the Haiku
// classifier and the wording that sends the agent back. The judgement itself is
// tested in the pack (plugins/lightweight-router/tests), without a harness.

import { describe, expect, test } from 'claude-code/testing';

import { blockMessage, combinedBlock } from '../lib/block-messages';
import { haikuClosing } from '../lib/haiku-provider';
import { CLOSING_SYSTEM_PROMPT } from '../lib/vendored-modules/lightweight-router/closing-prompt';
import {
  closingInput,
  decideTurnEnding,
  regexBlock,
  regexVerdict,
} from '../lib/vendored-modules/lightweight-router/turn-ending';

describe('the judgement taken in from the pack', () => {
  test('reads a reply the way the pack\'s tests pin it', () => {
    const input = closingInput('作業しました。\n\n進めますか。');
    expect(input).toEqual({ closing_sentence: '進めますか', previous_sentence: '作業しました' });
    expect(regexBlock(regexVerdict(input.closing_sentence), false)).toBe('ask');
    expect(decideTurnEnding(input.closing_sentence, null, false)).toEqual({ block: 'ask', source: 'regex', regex: 'ask' });
  });
});

describe('the Haiku classifier', () => {
  test('sends only the two sentences, with the pack\'s prompt', () => {
    const request = haikuClosing.request({ closing_sentence: '進めますか', previous_sentence: '作業しました' }, {});
    expect(request.kind).toBe('model');
    if (request.kind === 'model') {
      expect(request.system).toBe(CLOSING_SYSTEM_PROMPT);
      expect(request.prompt).toContain('<closing>進めますか</closing>');
      expect(request.prompt).toContain('<previous>作業しました</previous>');
      expect(request.maxTokens).toBe(60);
    }
  });

  test('reads the label out of the model\'s text and names no floor of its own', () => {
    const usage = { input_tokens: 300, output_tokens: 20 };
    const answered = haikuClosing.interpret({
      kind: 'model',
      text: '{"schema_version":1,"kind":"declares_next_action","confidence":0.8}',
      usage,
    });
    expect(answered).toEqual({
      ok: true,
      decision: { schema_version: 1, kind: 'declares_next_action', confidence: 0.8 },
      usage,
    });
    expect(haikuClosing.interpret({ kind: 'model', text: 'declares_next_action', usage })).toEqual({
      ok: false,
      failure: 'invalid-json',
      usage,
    });
    expect(haikuClosing.confidenceMin).toBe(undefined);
  });
});

describe('the wording that sends the agent back', () => {
  test('a question names the question tool and quotes the sentence', () => {
    const message = blockMessage('ask', 'このまま進めますか');
    expect(message).toContain('"このまま進めますか"');
    expect(message).toContain('AskUserQuestion');
  });

  test('a declaration says that nothing will wake the session', () => {
    const message = blockMessage('declare', '続けてビルドを実行します');
    expect(message).toContain('"続けてビルドを実行します"');
    expect(message).toContain('nothing is running that would wake the session');
  });
});

describe('one answer for a stop that two guards refuse', () => {
  test('both reasons are kept, the one from beneath first', () => {
    expect(combinedBlock('reason beneath', 'own reason')).toBe('reason beneath\n\nown reason');
  });

  test('a single reason is passed on unchanged, and none stays none', () => {
    expect(combinedBlock('reason beneath', undefined)).toBe('reason beneath');
    expect(combinedBlock(undefined, 'own reason')).toBe('own reason');
    expect(combinedBlock(undefined, undefined)).toBe(undefined);
  });
});
