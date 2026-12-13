import assert from 'node:assert/strict';
import { test } from 'node:test';

import { antigravityQuestions, findAnswers } from '../plugins/question-assist/shared/antigravity';
import { summarizeNativeAnswers } from '../../../plugins/question-assist/core/answer-summary';

const QUESTIONS = antigravityQuestions({
  questions: [{ question: 'Targets?', options: ['A', 'B', 'C'], is_multi_select: true }],
});

test('matches the full elicitation ID and session, ignoring broken or pending rows', () => {
  const record = {
    sessionId: 'agent', id: 'elicitation:call_12:2', status: 'answered', answers: { 'Targets?': 'A, B' },
  };
  const lines = ['{', JSON.stringify(record)];
  assert.equal(findAnswers(lines, 'other', 'call_12'), null);
  assert.equal(findAnswers(lines, 'agent', 'call_1'), null);
  assert.equal(findAnswers([JSON.stringify({ ...record, status: 'open' })], 'agent', 'call_12'), null);
  const answers = findAnswers(lines, 'agent', 'call_12');
  const summary = summarizeNativeAnswers(QUESTIONS, answers, 'completed');
  assert.deepEqual(summary.questions[0].chosenOptions.map((option) => option.label), ['A', 'B']);
  assert.equal(summary.questions[0].otherOptions[0].label, 'C');
});

test('preserves a typed answer and handles a missing log', () => {
  const answers = findAnswers([JSON.stringify({
    sessionId: 'agent', id: 'call', status: 'answered', answers: { 'Targets?': 'Other' },
  })], 'agent', 'call');
  assert.equal(summarizeNativeAnswers(QUESTIONS, answers, 'completed').questions[0].freeText, 'Other');
  assert.equal(findAnswers([], 'agent', 'call'), null);
});
