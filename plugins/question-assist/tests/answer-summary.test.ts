// Reading what the person answered to a call that asks them, from the result text the agent received.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/question-assist/tests/answer-summary.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { resultTextOf, summarizeAnswers } from '../core/answer-summary.ts';

/** The closing sentence of a result whose answers all name options. */
const PLAIN_CLOSING = '. You can now continue with these answers in mind.';

/** The closing sentence of a result with typed text or notes. */
const CAREFUL_CLOSING = '. Read the answers carefully — they may request clarification, changes, '
  + 'or that you not proceed — and follow what they actually say.';

/** The input of a call with one single choice and one multiple choice. */
const INPUT = [
  {
    question: 'Explorer の既定のタブをどうしますか？',
    header: '方針',
    multiSelect: false,
    options: [
      { label: 'Folders と Q&A を足す (推奨)', description: 'Files と Changes はタブとして残ります。' },
      { label: '何もしない', description: '今のまま Files と Changes だけを開きます。' },
    ],
  },
  {
    question: 'どのパネルを開きますか？',
    header: '対象',
    multiSelect: true,
    options: [
      { label: 'Folders', description: 'フォルダのツリーです。' },
      { label: 'Q&A', description: '質問の履歴です。' },
      { label: 'Red, Green', description: 'ラベルにカンマを含む選択肢です。' },
    ],
  },
];

describe('answered results', () => {
  test('reads a picked option per question and folds the rest', () => {
    const resultText = 'Your questions have been answered: '
      + '"Explorer の既定のタブをどうしますか？"="Folders と Q&A を足す (推奨)", '
      + `"どのパネルを開きますか？"="Folders, Q&A"${PLAIN_CLOSING}`;
    const summary = summarizeAnswers(INPUT, resultText, 'completed');

    assert.equal(summary.outcome, 'answered');
    assert.equal(summary.questions.length, 2);

    const [first, second] = summary.questions;
    assert.equal(first.isAnswered, true);
    assert.deepEqual(first.chosenOptions.map((option) => option.label), ['Folders と Q&A を足す (推奨)']);
    assert.equal(first.chosenOptions[0].description, 'Files と Changes はタブとして残ります。');
    assert.deepEqual(first.otherOptions.map((option) => option.label), ['何もしない']);
    assert.equal(first.freeText, '');
    assert.equal(first.question.header, '方針');

    assert.deepEqual(second.chosenOptions.map((option) => option.label), ['Folders', 'Q&A']);
    assert.deepEqual(second.otherOptions.map((option) => option.label), ['Red, Green']);
    assert.equal(summary.resultText, resultText);
  });

  test('a picked label holding ", " is read as one option', () => {
    const resultText = `Your questions have been answered: "どのパネルを開きますか？"="Red, Green, Q&A"${PLAIN_CLOSING}`;
    const [first, second] = summarizeAnswers(INPUT, resultText, 'completed').questions;

    assert.equal(first.isAnswered, false);
    assert.deepEqual(second.chosenOptions.map((option) => option.label), ['Red, Green', 'Q&A']);
    assert.equal(second.freeText, '');
  });

  test('typed text in a single choice is the answer as written', () => {
    const resultText = 'The user answered: '
      + `"Explorer の既定のタブをどうしますか？"="Folders だけ足す, Q&A は要らない"${CAREFUL_CLOSING}`;
    const summary = summarizeAnswers(INPUT, resultText, 'completed');

    assert.equal(summary.outcome, 'answered');
    assert.deepEqual(summary.questions[0].chosenOptions, []);
    assert.equal(summary.questions[0].freeText, 'Folders だけ足す, Q&A は要らない');
    assert.equal(summary.questions[0].otherOptions.length, 2);
  });

  test('typed text among picked options in a multiple choice is kept apart', () => {
    const resultText = `The user answered: "どのパネルを開きますか？"="Folders, 端末の一覧, Q&A"${CAREFUL_CLOSING}`;
    const second = summarizeAnswers(INPUT, resultText, 'completed').questions[1];

    assert.deepEqual(second.chosenOptions.map((option) => option.label), ['Folders', 'Q&A']);
    assert.equal(second.freeText, '端末の一覧');
  });

  test('reads notes and a selected preview', () => {
    const resultText = 'The user answered: '
      + '"Explorer の既定のタブをどうしますか？"="何もしない" selected preview:\n<pre>tabs</pre> notes: 後で決める, '
      + `"どのパネルを開きますか？"="Q&A" notes: 履歴だけ${CAREFUL_CLOSING}`;
    const [first, second] = summarizeAnswers(INPUT, resultText, 'completed').questions;

    assert.deepEqual(first.chosenOptions.map((option) => option.label), ['何もしない']);
    assert.equal(first.preview, '<pre>tabs</pre>');
    assert.equal(first.notes, '後で決める');
    assert.deepEqual(second.chosenOptions.map((option) => option.label), ['Q&A']);
    assert.equal(second.notes, '履歴だけ');
  });

  test('a question with notes but no option is answered without a pick', () => {
    const resultText = 'The user answered: '
      + `"Explorer の既定のタブをどうしますか？"=(no option selected) notes: 相談したい${CAREFUL_CLOSING}`;
    const first = summarizeAnswers(INPUT, resultText, 'completed').questions[0];

    assert.equal(first.isAnswered, true);
    assert.deepEqual(first.chosenOptions, []);
    assert.equal(first.freeText, '');
    assert.equal(first.notes, '相談したい');
  });

  test('a question left out of the result is unanswered', () => {
    const resultText = `Your questions have been answered: "どのパネルを開きますか？"="Q&A"${PLAIN_CLOSING}`;
    const [first, second] = summarizeAnswers(INPUT, resultText, 'completed').questions;

    assert.equal(first.isAnswered, false);
    assert.equal(first.otherOptions.length, 2);
    assert.equal(second.isAnswered, true);
  });

  test('a question text holding quotes and "=" is still found', () => {
    const input = [{
      question: '"a"="b" の形をどう読みますか？',
      header: '形',
      multiSelect: false,
      options: [{ label: '文字どおり', description: '引用符も含めて読みます。' }],
    }];
    const resultText = 'Your questions have been answered: '
      + `""a"="b" の形をどう読みますか？"="文字どおり"${PLAIN_CLOSING}`;
    const summary = summarizeAnswers(input, resultText, 'completed');

    assert.equal(summary.outcome, 'answered');
    assert.deepEqual(summary.questions[0].chosenOptions.map((option) => option.label), ['文字どおり']);
  });

  test('an answer holding quotes keeps them', () => {
    const resultText = 'The user answered: '
      + `"Explorer の既定のタブをどうしますか？"="\"Folders\" だけ"${CAREFUL_CLOSING}`;
    const first = summarizeAnswers(INPUT, resultText, 'completed').questions[0];

    assert.equal(first.freeText, '"Folders" だけ');
  });
});

describe('results without answers', () => {
  test('closing the questions without answering is unanswered', () => {
    const summary = summarizeAnswers(INPUT, 'The user did not answer the questions.', 'completed');

    assert.equal(summary.outcome, 'unanswered');
    assert.ok(summary.questions.every((question) => !question.isAnswered));
    assert.equal(summary.questions[1].otherOptions.length, 3);
  });

  test('a reply instead of picks keeps the reply', () => {
    const summary = summarizeAnswers(INPUT, 'The user responded: 先に設計を見せてください', 'completed');

    assert.equal(summary.outcome, 'responded');
    assert.equal(summary.response, '先に設計を見せてください');
    assert.ok(summary.questions.every((question) => !question.isAnswered));
  });

  test('a result in no known form is unreadable and kept as it was', () => {
    const summary = summarizeAnswers(INPUT, 'Something else entirely', 'completed');

    assert.equal(summary.outcome, 'unreadable');
    assert.equal(summary.resultText, 'Something else entirely');
  });

  test('a known opening that names no asked question is unreadable', () => {
    const resultText = `Your questions have been answered: "別の質問"="A"${PLAIN_CLOSING}`;
    const summary = summarizeAnswers(INPUT, resultText, 'completed');

    assert.equal(summary.outcome, 'unreadable');
  });

  test('a refused or cancelled call picks nothing', () => {
    assert.equal(summarizeAnswers(INPUT, 'refused', 'failed').outcome, 'refused');
    assert.equal(summarizeAnswers(INPUT, '', 'canceled').outcome, 'cancelled');
  });

  test('malformed questions are dropped', () => {
    const summary = summarizeAnswers('not a list', 'The user did not answer the questions.', 'completed');

    assert.deepEqual(summary.questions, []);
  });
});

describe('the stored result', () => {
  test('reads the shapes a result is kept in', () => {
    assert.equal(resultTextOf('plain'), 'plain');
    assert.equal(resultTextOf({ output: 'wrapped' }), 'wrapped');
    assert.equal(resultTextOf({ message: 'an error' }), 'an error');
    const blocks = [{ type: 'text', text: 'one' }, { type: 'image' }, { type: 'text', text: 'two' }];
    assert.equal(resultTextOf({ content: blocks }), 'one\ntwo');
    assert.equal(resultTextOf(undefined), '');
    assert.equal(resultTextOf(42), '');
  });
});
