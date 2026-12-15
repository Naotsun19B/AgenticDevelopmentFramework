// The new-chat choices shared by the plugins that start chats and Plugin Settings: the mode and
// effort of each provider, and the file in the user data area. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/new-chat-defaults.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { newChatDefaultOf } from '../shared/new-chat-defaults/settings';
import { baseProviderId, newChatProviderId, newChatProviders } from '../shared/provider-aliases/providers';
import {
  newChatDefaultForStart,
  newChatDefaultsPath,
  readNewChatDefaults,
  writeNewChatDefault,
} from '../shared/new-chat-defaults/store';

describe('the choice a document holds', () => {
  test('one settings row uses the active custom capabilities and the native settings key', () => {
    const native = { provider: 'codex', label: 'Codex', enabled: false };
    const legacy = { provider: 'codex-custom-keep-history' };
    const current = { provider: 'codex-custom', modes: ['auto-review'] };
    const entries = [native, legacy, current];
    assert.equal(baseProviderId(current.provider), native.provider);
    assert.deepEqual(newChatProviders(entries), [{ provider: 'codex', label: 'Codex', entry: current }]);
    assert.equal(newChatProviderId('codex', entries), current.provider);
    assert.equal(newChatProviderId(legacy.provider, entries), current.provider);
    assert.equal(newChatProviderId('codex', [native, legacy]), legacy.provider);
    assert.equal(newChatProviderId('codex', [{ ...native, enabled: true }, current]), current.provider);
    assert.equal(newChatProviderId(current.provider, [{ ...native, enabled: true }]), native.provider);
    assert.equal(newChatProviderId('claude', entries), 'claude');
  });

  test('the native choice wins over a stale alias and the old choice is a fallback', () => {
    const legacy = 'codex-custom-keep-history';
    const nativeChoice = { modeId: 'auto-review', thinkingOptionId: 'medium' };
    const oldChoice = { modeId: null, thinkingOptionId: null };
    const document = { providers: { codex: nativeChoice, [legacy]: oldChoice } };
    assert.deepEqual(newChatDefaultOf(document, legacy), nativeChoice);
    assert.deepEqual(newChatDefaultOf(document, 'codex-custom'), nativeChoice);
    assert.deepEqual(newChatDefaultOf({ providers: { [legacy]: oldChoice } }, 'codex'), oldChoice);
  });

  test('without one, the known providers have their own mode with High effort and the rest are left to Paseo', () => {
    for (const document of [{}, null, [], 'text', { providers: [] }, { providers: { claude: 'auto' } }]) {
      assert.deepEqual(newChatDefaultOf(document, 'claude'), { modeId: 'auto', thinkingOptionId: 'high' });
    }

    assert.deepEqual(newChatDefaultOf({}, 'codex'), { modeId: 'auto-review', thinkingOptionId: 'high' });
    assert.deepEqual(newChatDefaultOf({}, 'antigravity'), { modeId: 'auto', thinkingOptionId: 'high' });
    assert.deepEqual(newChatDefaultOf({}, 'copilot'), { modeId: null, thinkingOptionId: null });
  });

  test('null leaves the setting to Paseo, and a missing or invalid value takes the built-in one', () => {
    const document = { providers: { claude: { modeId: null }, codex: { modeId: 3, thinkingOptionId: 'low' } } };
    assert.deepEqual(newChatDefaultOf(document, 'claude'), { modeId: null, thinkingOptionId: 'high' });
    assert.deepEqual(newChatDefaultOf(document, 'codex'), { modeId: 'auto-review', thinkingOptionId: 'low' });
  });
});

describe('the settings file', () => {
  // ADF_HOME as it was before the tests, restored after them.
  const originalAdfHome = process.env.ADF_HOME;

  // The scratch user data area, set as ADF_HOME for the tests.
  let scratchRoot = '';

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'new-chat-defaults-'));
    process.env.ADF_HOME = scratchRoot;
  });

  beforeEach(() => {
    rmSync(path.join(scratchRoot, 'config'), { recursive: true, force: true });
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
    if (originalAdfHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = originalAdfHome;
    }
  });

  /** Puts `text` in the settings file. */
  function writeSettingsFile(text: string): void {
    mkdirSync(path.dirname(newChatDefaultsPath()), { recursive: true });
    writeFileSync(newChatDefaultsPath(), text);
  }

  test('a save creates the file and the next start takes the choice', () => {
    writeNewChatDefault('claude', { modeId: 'plan', thinkingOptionId: null });

    assert.deepEqual(newChatDefaultForStart('claude'), { modeId: 'plan', thinkingOptionId: null });
    assert.deepEqual(readNewChatDefaults(['claude', 'codex']), {
      claude: { modeId: 'plan', thinkingOptionId: null },
      codex: { modeId: 'auto-review', thinkingOptionId: 'high' },
    });
  });

  test('saving from a custom provider updates the shared choice', () => {
    const choice = { modeId: 'auto-review', thinkingOptionId: 'low' };
    writeNewChatDefault('codex-custom', choice);
    assert.deepEqual(newChatDefaultForStart('codex'), choice);
    assert.deepEqual(newChatDefaultForStart('codex-custom-keep-history'), choice);
    assert.deepEqual(JSON.parse(readFileSync(newChatDefaultsPath(), 'utf8')), { providers: { codex: choice } });
  });

  test('a save keeps the other providers and the file\'s other keys', () => {
    writeSettingsFile(JSON.stringify({ note: 'mine', providers: { codex: { modeId: 'x' }, claude: { note: 'kept' } } }));

    writeNewChatDefault('claude', { modeId: 'plan', thinkingOptionId: 'low' });

    assert.deepEqual(JSON.parse(readFileSync(newChatDefaultsPath(), 'utf8')), {
      note: 'mine',
      providers: { codex: { modeId: 'x' }, claude: { note: 'kept', modeId: 'plan', thinkingOptionId: 'low' } },
    });
  });

  test('an unreadable file is not overwritten, and a start takes the built-in choice', () => {
    writeSettingsFile('{ broken');

    assert.throws(() => readNewChatDefaults(['claude']));
    assert.throws(() => writeNewChatDefault('claude', { modeId: 'plan', thinkingOptionId: null }));
    assert.equal(readFileSync(newChatDefaultsPath(), 'utf8'), '{ broken');
    assert.deepEqual(newChatDefaultForStart('claude'), { modeId: 'auto', thinkingOptionId: 'high' });
  });
});
