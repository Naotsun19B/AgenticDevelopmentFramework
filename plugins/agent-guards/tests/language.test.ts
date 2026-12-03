// Tests of the shared language decisions. They use only Node's built-in test
// runner, so they need no harness and no installed package.
//
// The cases of `language-vectors.json` are run by the tests of
// `scripts/response_language.py` as well, so that both implementations give the
// same answers.
//
// Run from the repository root:
//
//   node --test plugins/agent-guards/tests/language.test.ts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  detectPromptLanguage,
  hasLanguageRequest,
  isEnglishReport,
  LANGUAGE_REQUEST_LINE,
  withLanguageRequest,
} from '../core/language.ts';

/** One shared case: a message a person typed, and the language it must be judged as. */
interface PersonLanguageCase {
  /** What the case is about. */
  name: string;

  /** The message. */
  text: string;

  /** The language, or null when nothing is left to judge by. */
  language: 'ja' | 'en' | null;
}

/** The cases both implementations are held to. */
const PERSON_LANGUAGE_CASES: PersonLanguageCase[] = JSON.parse(
  readFileSync(new URL('./language-vectors.json', import.meta.url), 'utf8'),
).personLanguage;

describe('prompt language', () => {
  test('every shared case gets the language the file names, or none', () => {
    assert.ok(PERSON_LANGUAGE_CASES.length > 20);
    for (const sharedCase of PERSON_LANGUAGE_CASES) {
      assert.equal(detectPromptLanguage(sharedCase.text) ?? null, sharedCase.language, sharedCase.name);
    }
  });

  test('any Japanese prose makes it Japanese', () => {
    assert.equal(detectPromptLanguage('このテストを直してください'), 'ja');
    assert.equal(detectPromptLanguage('Fix the build please'), 'en');
  });

  test('code, quotes, mentions and pastes do not count', () => {
    assert.equal(detectPromptLanguage('Explain `日本語` in this file'), 'en');
    assert.equal(detectPromptLanguage('> 引用です\nWhat does this mean?'), 'en');
    assert.equal(detectPromptLanguage('Look at @"docs/ドキュメント/a.md" please'), 'en');
    assert.equal(detectPromptLanguage('```\nconst メモ = 1;\n```\nWhy does this fail?'), 'en');
    assert.equal(
      detectPromptLanguage('<pasted_content id="1">日本語の貼り付け</pasted_content>\nSummarize it'),
      'en',
    );
  });

  test('a bare command decides nothing, its argument does', () => {
    assert.equal(detectPromptLanguage('/clear'), undefined);
    assert.equal(detectPromptLanguage('/code-style:init'), undefined);
    assert.equal(detectPromptLanguage('/workflow:implement 次のタスク'), 'ja');
  });
});

describe('reports', () => {
  test('an English report is English, a Japanese one is not', () => {
    const english = 'Research Topic: the build. Findings: the linker fails because the symbol is not exported.';
    const japanese = '調査結果: リンカーはシンボルがエクスポートされていないため失敗しています。Build.cs を確認しました。';
    assert.equal(isEnglishReport(english, 0.05), true);
    assert.equal(isEnglishReport(japanese, 0.05), false);
  });

  test('too short to judge is never English', () => {
    assert.equal(isEnglishReport('Done.', 0.05), false);
  });

  test('code in a Japanese report does not tip it', () => {
    const report = 'エラーの原因を特定しました。\n```\nerror LNK2019: unresolved external symbol FooBarBaz referenced\n```\n';
    assert.equal(isEnglishReport(report, 0.05), false);
  });
});

describe('the request line', () => {
  test('is appended once and recognised afterwards', () => {
    const prompt = withLanguageRequest('Investigate the crash.\n');
    assert.equal(prompt, `Investigate the crash.\n\n${LANGUAGE_REQUEST_LINE}`);
    assert.equal(hasLanguageRequest(prompt), true);
    assert.equal(hasLanguageRequest('結果は日本語で報告してください'), true);
    assert.equal(hasLanguageRequest('Investigate the crash.'), false);
  });
});
