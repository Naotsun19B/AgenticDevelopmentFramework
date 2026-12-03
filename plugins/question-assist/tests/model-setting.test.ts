// The model setting of the explanation and follow-up questions: where its file
// is, how its text is read (a missing or broken file, an alias, a full ID) and
// how a new choice is written over the file's other keys.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/question-assist/tests/model-setting.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  DEFAULT_MODEL,
  MAX_MODEL_NAME_LENGTH,
  MODEL_ALIASES,
  modelLabel,
  modelOf,
  modelSettingPath,
  normalizeModelName,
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
    assert.deepEqual(readModelSetting(undefined), { model: DEFAULT_MODEL, isDefault: true });
    assert.equal(DEFAULT_MODEL, 'haiku');
  });

  test('a file without the key gives the default without a problem', () => {
    assert.deepEqual(readModelSetting('{ "other": 1 }'), { model: 'haiku', isDefault: true });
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
      const setting = readModelSetting(JSON.stringify({ model: value }));
      assert.equal(setting.model, 'haiku', String(value));
      assert.equal(setting.isDefault, true, String(value));
      assert.match(setting.problem ?? '', /not a usable model name/, String(value));
    }
  });

  test('an alias is used as it is', () => {
    for (const alias of MODEL_ALIASES) {
      assert.deepEqual(readModelSetting(JSON.stringify({ model: alias })), { model: alias, isDefault: false });
    }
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

describe('modelLabel', () => {
  test('an alias is capitalized and a full ID is shown as it is', () => {
    assert.equal(modelLabel('haiku'), 'Haiku');
    assert.equal(modelLabel('opus'), 'Opus');
    assert.equal(modelLabel('claude-sonnet-4-5'), 'claude-sonnet-4-5');
  });
});

describe('withModelSetting', () => {
  test('a missing or empty file becomes one holding only the model', () => {
    assert.deepEqual(JSON.parse(withModelSetting(undefined, 'sonnet')), { model: 'sonnet' });
    assert.deepEqual(JSON.parse(withModelSetting('  \n', 'opus')), { model: 'opus' });
  });

  test('the other keys are kept and the model is replaced', () => {
    const written = withModelSetting('{ "model": "haiku", "note": { "kept": true } }', ' claude-opus-4-1 ');
    assert.deepEqual(JSON.parse(written), { model: 'claude-opus-4-1', note: { kept: true } });
    assert.ok(written.endsWith('\n'));
  });

  test('a name that is not usable is refused and the file is left to the caller as it was', () => {
    assert.throws(() => withModelSetting('{}', '-x'), /not a usable model name/);
    assert.throws(() => withModelSetting('{}', ''), /not a usable model name/);
  });

  test('a file that is not a JSON object is refused rather than overwritten', () => {
    assert.throws(() => withModelSetting('{ broken', 'sonnet'), /not valid JSON/);
    assert.throws(() => withModelSetting('[1, 2]', 'sonnet'), /does not hold a JSON object/);
  });
});
