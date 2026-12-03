// The local id in this harness: which classifier and which routing provider it
// selects. The local classifier's codec is tested in the pack
// (plugins/lightweight-router/tests), without a harness.

import { describe, expect, test } from 'claude-code/testing';

import { haikuProvider } from '../lib/haiku-provider';
import { localProvider } from '../lib/local-provider';
import { providerIds, resolveClosing, resolveProvider } from '../lib/providers';
import { DEFAULT_GUARD_SETTINGS } from '../lib/vendored-modules/lightweight-router/guard-settings';

const CLOSING_INPUT = { closing_sentence: '進めますか', previous_sentence: '作業しました' };

describe('local provider registration', () => {
  test('is selectable for both questions under one id', () => {
    expect(providerIds()).toContain('local');
    expect(resolveProvider('local')).toBe(localProvider);
    expect(resolveClosing('local')?.id).toBe('local');
    expect(resolveClosing('local')?.confidenceMin).toBe(DEFAULT_GUARD_SETTINGS.local.labelProbabilityMin);
  });

  test('every routing provider has a turn-ending classifier, and an unknown id has neither', () => {
    for (const id of providerIds()) {
      expect(resolveClosing(id)?.id).toBe(id);
    }
    expect(resolveProvider('missing')).toBe(undefined);
    expect(resolveClosing('missing')).toBe(undefined);
  });
});

describe('the local classifier follows the guard\'s settings', () => {
  test('without settings it asks the default model on localhost', () => {
    const request = resolveClosing('local')?.request(CLOSING_INPUT, {});
    expect(request?.kind).toBe('http');
    if (request?.kind === 'http') {
      expect(request.url).toBe('http://127.0.0.1:11434/api/chat');
      expect(JSON.parse(request.body ?? '{}').model).toBe('qwen3.5:2b');
    }
  });

  test('the address, the model and the floor come from the settings', () => {
    const settings = {
      ...DEFAULT_GUARD_SETTINGS,
      local: { url: 'http://127.0.0.1:9000/api/chat', model: 'another-model', keepAlive: '5m', labelProbabilityMin: 0.65 },
    };
    const classifier = resolveClosing('local', settings);
    const request = classifier?.request(CLOSING_INPUT, {});
    expect(classifier?.confidenceMin).toBe(0.65);
    expect(request?.kind).toBe('http');
    if (request?.kind === 'http') {
      expect(request.url).toBe('http://127.0.0.1:9000/api/chat');
      expect(JSON.parse(request.body ?? '{}').model).toBe('another-model');
    }
  });
});

describe('local routing', () => {
  test('routing stays with Haiku and never reaches the local model', () => {
    const request = localProvider.request({} as never, {});
    expect(request).toEqual(haikuProvider.request({} as never, {}));
    expect(request.kind).toBe('model');
    expect(localProvider.label).toBe('local(haiku)');
  });
});
