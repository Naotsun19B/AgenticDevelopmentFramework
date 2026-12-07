// Reading the input of a question to the user, telling approvals from decisions, and the
// checks a decision must pass.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/question-assist/tests/question-lint.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { QaQuestion } from '../core/types';
import {
  classifyQuestions,
  denyReason,
  lintQuestions,
  toQuestions,
} from '../core/question-lint.ts';

/** A question with the given labels and descriptions. */
function question(text: string, options: [string, string][]): QaQuestion {
  return {
    question: text,
    header: '方針',
    multiSelect: false,
    options: options.map(([label, description]) => ({ label, description })),
  };
}

const GOOD_DECISION = question('Features パネルの Q&A 履歴をどこに保存しますか？', [
  ['.ai-work/QaLog (推奨)', 'パネルの監視範囲に入るので、置くだけで再描画されます。'],
  ['ユーザーのホーム配下', 'プロジェクトをまたいで残りますが、パネルからは見えません。'],
]);

describe('reading the input', () => {
  test('drops malformed items and keeps previews', () => {
    const questions = toQuestions([
      { question: 'Q?', header: 'H', multiSelect: true, options: [{ label: 'A', description: 'a', preview: 'p' }, 3] },
      'not a question',
    ]);
    assert.deepEqual(questions, [
      { question: 'Q?', header: 'H', multiSelect: true, options: [{ label: 'A', description: 'a', preview: 'p' }] },
    ]);
    assert.deepEqual(toQuestions(undefined), []);
  });
});

describe('approval or decision', () => {
  test('a go / stop question is an approval', () => {
    const approval = question('コミットに進めますか？', [['コミットする', 'する'], ['今回は見送る', 'しない']]);
    assert.equal(classifyQuestions([approval]), 'approval');
  });

  test('a choice between approaches is a decision', () => {
    assert.equal(classifyQuestions([GOOD_DECISION]), 'decision');
  });

  test('four options make it a decision even with a stop option', () => {
    const many = question('どれにしますか？', [['A', 'a'], ['B', 'b'], ['C', 'c'], ['見送る', 'd']]);
    assert.equal(classifyQuestions([many]), 'decision');
  });
});

describe('checks', () => {
  test('a well-formed decision passes', () => {
    assert.deepEqual(lintQuestions([GOOD_DECISION], 'decision'), []);
  });

  test('a short description is reported per option', () => {
    const thin = question('Features パネルの Q&A 履歴をどこに保存しますか？', [['A', '速い'], ['B', 'B']]);
    const messages = lintQuestions([thin], 'decision').map((issue) => issue.message);
    assert.equal(messages.length, 2);
    assert.ok(messages[0].includes('「A」'));
  });

  test('a question too short to name its subject is reported', () => {
    const vague = question('どうしますか？', GOOD_DECISION.options.map((option) => [option.label, option.description]));
    const messages = lintQuestions([vague], 'decision').map((issue) => issue.message);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].includes('対象'));
  });

  test('the recommended option must come first, even in an approval', () => {
    const late = question('コミットに進めますか？', [['見送る', 'x'], ['コミットする (推奨)', 'y']]);
    assert.deepEqual(lintQuestions([late], 'approval').map((issue) => issue.message), [
      'Q1: (推奨) を付けた選択肢を先頭に置いてください',
    ]);
  });

  test('an approval is not held to the description rules', () => {
    const approval = question('進めますか？', [['進める', 'OK'], ['見送る', 'NG']]);
    assert.deepEqual(lintQuestions([approval], 'approval'), []);
  });

  test('options without descriptions must say in their own text what they lead to', () => {
    const plain = question('Features パネルの Q&A 履歴をどこに保存しますか？', [
      ['.ai-work/QaLog に置き、パネルが置くだけで再描画する (推奨)', ''],
      ['B 案', ''],
    ]);
    const messages = lintQuestions([plain], 'decision', { hasOptionDescriptions: false }).map((issue) => issue.message);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].includes('「B 案」'));
    assert.ok(messages[0].includes('選択肢の文'));
  });

  test('the deny text lists every issue under the retry promise', () => {
    const reason = denyReason([{ questionIndex: 0, message: 'one' }, { questionIndex: 1, message: 'two' }]);
    assert.ok(reason.includes('出し直した 1 回目は検査せずに通します'));
    assert.ok(reason.includes('- one\n- two'));
  });
});
