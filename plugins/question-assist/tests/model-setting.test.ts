// The model setting of the explanation and follow-up questions: where its file
// is, how its text is read (a missing or broken file, an alias, a full ID, the
// provider) and how a new choice is written over the file's other keys.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/question-assist/tests/model-setting.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  claudeModelOf,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  MAX_MODEL_NAME_LENGTH,
  MAX_PROVIDER_ID_LENGTH,
  MODEL_ALIASES,
  modelLabel,
  modelOf,
  modelSettingPath,
  normalizeModelName,
  normalizeProviderId,
  readModelSetting,
  withModelSetting,
} from '../core/model-setting.ts';

describe('modelSettingPath', () => {
  test('ADF_HOME is used as the user data area when it is set', () => {
    assert.equal(
      modelSettingPath('D:\\Profiles\\Someone\\adf-data\\', 'D:/Profiles/Someone'),
      'D:/Profiles/Someone/adf-data/config/question-assist.json',
    );
  });

  test('the user data area is the .adf folder in the home folder otherwise', () => {
    assert.equal(
      modelSettingPath(undefined, 'D:\\Profiles\\Someone'),
      'D:/Profiles/Someone/.adf/config/question-assist.json',
    );
    assert.equal(modelSettingPath('', 'D:/Profiles/Someone/'), 'D:/Profiles/Someone/.adf/config/question-assist.json');
  });

  test('no path is known without either folder', () => {
    assert.equal(modelSettingPath(undefined, undefined), undefined);
    assert.equal(modelSettingPath('', ''), undefined);
  });
});

describe('readModelSetting', () => {
  test('a missing file gives the default without a problem', () => {
    assert.deepEqual(
      readModelSetting(undefined),
      { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL, isDefault: true },
    );
    assert.equal(DEFAULT_PROVIDER, 'claude');
    assert.equal(DEFAULT_MODEL, 'haiku');
  });

  test('a file without the key gives the default without a problem', () => {
    assert.deepEqual(readModelSetting('{ "other": 1 }'), { provider: 'claude', model: 'haiku', isDefault: true });
  });

  test('a file that is not JSON gives the default and says why', () => {
    const setting = readModelSetting('{ model: sonnet');
    assert.equal(setting.model, 'haiku');
    assert.equal(setting.isDefault, true);
    assert.match(setting.problem ?? '', /not valid JSON/);
  });

  test('a JSON value that is not an object gives the default and says why', () => {
    for (const text of ['"sonnet"', '["sonnet"]', 'null', '']) {
      const setting = readModelSetting(text);
      assert.equal(setting.model, 'haiku', text);
      assert.notEqual(setting.problem, undefined, text);
    }
  });

  test('a model that is not a usable name gives the default and says why', () => {
    for (const value of ['', '   ', 42, null, '--dangerously-skip-permissions', 'sonnet; rm -rf', 'opus "x"']) {
      const setting = readModelSetting(JSON.stringify({ provider: 'codex', model: value }));
      assert.equal(setting.provider, 'claude', String(value));
      assert.equal(setting.model, 'haiku', String(value));
      assert.equal(setting.isDefault, true, String(value));
      assert.match(setting.problem ?? '', /not a usable model name/, String(value));
    }
  });

  test('an alias is used as it is, on Claude when the file names no provider', () => {
    for (const alias of MODEL_ALIASES) {
      assert.deepEqual(
        readModelSetting(JSON.stringify({ model: alias })),
        { provider: 'claude', model: alias, isDefault: false },
      );
    }
  });

  test('a provider and its model are used as they are, surrounding spaces trimmed', () => {
    assert.deepEqual(
      readModelSetting(JSON.stringify({ provider: ' codex ', model: 'gpt-6.2-sol' })),
      { provider: 'codex', model: 'gpt-6.2-sol', isDefault: false },
    );
    assert.deepEqual(
      readModelSetting(JSON.stringify({ provider: 'claude', model: 'claude-opus-5-5' })),
      { provider: 'claude', model: 'claude-opus-5-5', isDefault: false },
    );
  });

  test('a provider that is not a usable ID gives the default provider and model and says why', () => {
    const tooLong = 'a'.repeat(MAX_PROVIDER_ID_LENGTH + 1);
    for (const value of ['', 'Codex', '-codex', 'codex/gpt', 'co dex', 42, null, tooLong]) {
      const setting = readModelSetting(JSON.stringify({ provider: value, model: 'gpt-6.2-sol' }));
      assert.equal(setting.provider, 'claude', String(value));
      assert.equal(setting.model, 'haiku', String(value));
      assert.equal(setting.isDefault, true, String(value));
      assert.match(setting.problem ?? '', /not a usable provider ID/, String(value));
    }
  });

  test('another provider without a model gives the default and says why', () => {
    const setting = readModelSetting('{ "provider": "codex" }');
    assert.equal(setting.provider, 'claude');
    assert.equal(setting.model, 'haiku');
    assert.match(setting.problem ?? '', /"model" is missing/);
    assert.deepEqual(
      readModelSetting('{ "provider": "claude" }'),
      { provider: 'claude', model: 'haiku', isDefault: true },
    );
  });

  test('a full model ID is used as it is, surrounding spaces trimmed', () => {
    const ids = [
      'claude-sonnet-4-5-20250929',
      'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      'claude-opus-4-1@20250805',
      'sonnet[1m]',
    ];
    for (const id of ids) {
      assert.equal(modelOf(JSON.stringify({ model: ` ${id} ` })), id);
    }
  });
});

describe('normalizeModelName', () => {
  test('a name longer than the limit is refused', () => {
    assert.equal(normalizeModelName('a'.repeat(MAX_MODEL_NAME_LENGTH)), 'a'.repeat(MAX_MODEL_NAME_LENGTH));
    assert.equal(normalizeModelName('a'.repeat(MAX_MODEL_NAME_LENGTH + 1)), undefined);
  });
});

describe('normalizeProviderId', () => {
  test('lower case letters, digits and - are accepted up to the limit', () => {
    assert.equal(normalizeProviderId('antigravity'), 'antigravity');
    assert.equal(normalizeProviderId('my-provider-2'), 'my-provider-2');
    assert.equal(normalizeProviderId('a'.repeat(MAX_PROVIDER_ID_LENGTH)), 'a'.repeat(MAX_PROVIDER_ID_LENGTH));
  });

  test('anything else is refused', () => {
    for (const value of ['', 'Claude', '-x', 'a_b', 'a.b', 'a/b', undefined, 1]) {
      assert.equal(normalizeProviderId(value), undefined, String(value));
    }
  });
});

describe('claudeModelOf', () => {
  test('a Claude model is used as it is', () => {
    assert.equal(claudeModelOf('{ "model": "sonnet" }'), 'sonnet');
    assert.equal(claudeModelOf('{ "provider": "claude", "model": "claude-opus-5-5" }'), 'claude-opus-5-5');
  });

  test('another provider\'s model gives the default, which Claude can call', () => {
    assert.equal(claudeModelOf('{ "provider": "codex", "model": "gpt-6.2-sol" }'), 'haiku');
    assert.equal(claudeModelOf(undefined), 'haiku');
  });
});

describe('modelLabel', () => {
  test('an alias is capitalized and a full ID is shown as it is', () => {
    assert.equal(modelLabel('haiku'), 'Haiku');
    assert.equal(modelLabel('opus'), 'Opus');
    assert.equal(modelLabel('claude-sonnet-4-5'), 'claude-sonnet-4-5');
  });
});

describe('withModelSetting', () => {
  test('a missing or empty file becomes one holding only the provider and the model', () => {
    assert.deepEqual(
      JSON.parse(withModelSetting(undefined, 'claude', 'sonnet')),
      { provider: 'claude', model: 'sonnet' },
    );
    assert.deepEqual(
      JSON.parse(withModelSetting('  \n', 'codex', 'gpt-6.2-sol')),
      { provider: 'codex', model: 'gpt-6.2-sol' },
    );
  });

  test('the other keys are kept and the provider and the model are replaced', () => {
    const written = withModelSetting(
      '{ "model": "haiku", "note": { "kept": true } }',
      ' antigravity ',
      ' gemini-4-neon ',
    );
    assert.deepEqual(JSON.parse(written), { model: 'gemini-4-neon', note: { kept: true }, provider: 'antigravity' });
    assert.ok(written.endsWith('\n'));
    assert.deepEqual(readModelSetting(written), { provider: 'antigravity', model: 'gemini-4-neon', isDefault: false });
  });

  test('a name that is not usable is refused and the file is left to the caller as it was', () => {
    assert.throws(() => withModelSetting('{}', 'claude', '-x'), /not a usable model name/);
    assert.throws(() => withModelSetting('{}', 'claude', ''), /not a usable model name/);
  });

  test('a provider that is not usable is refused', () => {
    assert.throws(() => withModelSetting('{}', 'Codex', 'gpt-6.2-sol'), /not a usable provider ID/);
    assert.throws(() => withModelSetting('{}', 'codex/x', 'gpt-6.2-sol'), /not a usable provider ID/);
  });

  test('a file that is not a JSON object is refused rather than overwritten', () => {
    assert.throws(() => withModelSetting('{ broken', 'claude', 'sonnet'), /not valid JSON/);
    assert.throws(() => withModelSetting('[1, 2]', 'claude', 'sonnet'), /does not hold a JSON object/);
  });
});
