// The lines of the Q&A log, their in-place update by the session that asked, and
// what a viewer outside the session may add to them.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/question-assist/tests/qa-log.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { QaEntry } from '../core/types';
import { annotateRecord, logFileName, toLogRecord, upsertRecord } from '../core/qa-log.ts';

/** An open decision with one option, one reference and a long prompt. */
const ENTRY: QaEntry = {
  id: 'call_1',
  askedAtMs: Date.parse('2026-10-05T10:00:00Z'),
  kind: 'decision',
  status: 'open',
  questions: [{
    question: 'どこに保存しますか？',
    header: '保存先',
    multiSelect: false,
    options: [{ label: 'A', description: 'a の説明', preview: 'long preview' }],
  }],
  answers: {},
  references: [{ id: 'D-1', kind: 'tbd', title: 't', detail: ['d'], file: 'f.md', line: 3 }],
  feature: 'Feature',
  lastPrompt: 'x'.repeat(400),
  lead: 'lead',
  explainState: 'none',
  explanation: '',
  followUps: [],
};

/** The lines of a log file's text. */
function linesOf(fileText: string): string[] {
  return fileText.trim().split('\n');
}

describe('records', () => {
  test('a record drops previews, detail lines and long prompts', () => {
    const record = toLogRecord(ENTRY, 'session-1');

    assert.deepEqual(record.questions[0]?.options[0], { label: 'A', description: 'a の説明' });
    assert.deepEqual(record.references[0], { id: 'D-1', kind: 'tbd', title: 't', file: 'f.md', line: 3 });
    assert.equal(record.lastPrompt.length, 301);
    assert.equal(record.feature, 'Feature');
    assert.equal(record.closedAt, undefined);
    assert.equal(record.followUps, undefined);
  });

  test('only answered follow-ups are kept, without their state or tokens', () => {
    const record = toLogRecord({
      ...ENTRY,
      followUps: [
        {
          question: 'A を選ぶと何が残る？',
          reply: '設定ファイルが残ります。',
          state: 'done',
          askedAtMs: ENTRY.askedAtMs,
          tokens: 120,
        },
        { question: '失敗した質問', reply: 'api-error', state: 'error', askedAtMs: ENTRY.askedAtMs },
        { question: '回答中の質問', reply: '', state: 'pending', askedAtMs: ENTRY.askedAtMs },
      ],
    }, 's');

    assert.deepEqual(record.followUps, [
      { question: 'A を選ぶと何が残る？', reply: '設定ファイルが残ります。', askedAt: '2026-10-05T10:00:00.000Z' },
    ]);
  });

  test('a follow-up keeps the model that answered it, when the entry names one', () => {
    const record = toLogRecord({
      ...ENTRY,
      followUps: [
        { question: '一つ目', reply: '旧い回答', state: 'done', askedAtMs: ENTRY.askedAtMs },
        { question: '二つ目', reply: '新しい回答', state: 'done', askedAtMs: ENTRY.askedAtMs + 1, model: 'sonnet' },
      ],
    }, 's');

    assert.deepEqual(record.followUps?.map((followUp) => followUp.model), [undefined, 'sonnet']);
    assert.equal(Object.hasOwn(record.followUps?.[0] ?? {}, 'model'), false);
  });

  test('the file name is the local day and a short session id', () => {
    const fileName = logFileName(Date.parse('2026-10-05T10:00:00Z'), 'e3cd3871-a3ac-4de3');

    assert.match(fileName, /^2026-10-0[56]-e3cd3871\.jsonl$/);
  });

  test('the lead-in text is kept, shortened, and left out when empty', () => {
    assert.equal(toLogRecord(ENTRY, 's').lead, 'lead');
    assert.equal(toLogRecord({ ...ENTRY, lead: 'y'.repeat(2000) }, 's').lead?.length, 1501);
    assert.equal(toLogRecord({ ...ENTRY, lead: '' }, 's').lead, undefined);
  });
});

describe('the session that asked', () => {
  test('an answered record replaces its open line; others are kept', () => {
    const open = toLogRecord(ENTRY, 's');
    const other = toLogRecord({ ...ENTRY, id: 'call_2' }, 's');
    const first = upsertRecord(upsertRecord('', open), other);
    assert.equal(linesOf(first).length, 2);

    const answered = toLogRecord({ ...ENTRY, status: 'answered', answers: { 'どこに保存しますか？': 'A' } }, 's');
    const lines = linesOf(upsertRecord(`${first}not json\n`, answered));

    assert.equal(lines.length, 3);
    assert.equal(JSON.parse(lines[0] ?? '{}').status, 'answered');
    assert.equal(lines[2], 'not json');
  });

  test('answering keeps the explanation and follow-ups another writer added to the line', () => {
    const open = toLogRecord(ENTRY, 's');
    const foreignFollowUp = { question: '別の画面からの質問', reply: '答え', askedAt: '2026-10-05T10:05:00.000Z' };
    const annotated = JSON.stringify({ ...open, explanation: '外で作った解説', followUps: [foreignFollowUp] });
    const ownFollowUp = {
      question: 'セッション内の質問',
      reply: '答え 2',
      state: 'done' as const,
      askedAtMs: Date.parse('2026-10-05T10:01:00Z'),
    };
    const answered = toLogRecord({ ...ENTRY, status: 'answered', followUps: [ownFollowUp] }, 's');

    const merged = JSON.parse(upsertRecord(`${annotated}\n`, answered).trim());

    assert.equal(merged.status, 'answered');
    assert.equal(merged.explanation, '外で作った解説');
    assert.deepEqual(
      merged.followUps.map((followUp: { question: string }) => followUp.question),
      ['セッション内の質問', '別の画面からの質問'],
    );
  });

  test('an explanation made in the session replaces the one on the line', () => {
    const annotated = JSON.stringify({ ...toLogRecord(ENTRY, 's'), explanation: '古い解説' });
    const explained = toLogRecord({ ...ENTRY, explainState: 'done', explanation: '新しい解説' }, 's');

    assert.equal(JSON.parse(upsertRecord(`${annotated}\n`, explained).trim()).explanation, '新しい解説');
  });
});

describe('a viewer outside the session', () => {
  /** A file with the open call, a line that is not JSON, and another call. */
  const FILE_TEXT = [
    JSON.stringify(toLogRecord(ENTRY, 's')),
    'not json',
    JSON.stringify(toLogRecord({ ...ENTRY, id: 'call_2' }, 's')),
    '',
  ].join('\n');

  test('an explanation is stored on the line of its call and nowhere else', () => {
    const lines = linesOf(annotateRecord(FILE_TEXT, 'call_1', { explanation: '外で作った解説' }) ?? '');

    assert.equal(lines.length, 3);
    assert.deepEqual(JSON.parse(lines[0] ?? '{}'), { ...toLogRecord(ENTRY, 's'), explanation: '外で作った解説' });
    assert.equal(lines[1], 'not json');
    assert.equal(lines[2], linesOf(FILE_TEXT)[2]);
  });

  test('a follow-up is appended after the ones the line already has', () => {
    const firstFollowUp = { question: '一つ目', reply: '答え 1', askedAt: '2026-10-05T10:05:00.000Z' };
    const secondFollowUp = { question: '二つ目', reply: '答え 2', askedAt: '2026-10-05T10:06:00.000Z' };

    const once = annotateRecord(FILE_TEXT, 'call_1', { followUp: firstFollowUp }) ?? '';
    const twice = annotateRecord(once, 'call_1', { followUp: secondFollowUp }) ?? '';

    assert.deepEqual(JSON.parse(linesOf(twice)[0] ?? '{}').followUps, [firstFollowUp, secondFollowUp]);
  });

  test('what the session wrote on the line is left as it was', () => {
    const annotated = JSON.parse(linesOf(annotateRecord(FILE_TEXT, 'call_1', { explanation: '解説' }) ?? '')[0] ?? '{}');

    assert.equal(annotated.status, 'open');
    assert.deepEqual(annotated.questions, toLogRecord(ENTRY, 's').questions);
  });

  test('a call the file does not hold is reported, and nothing is written for it', () => {
    assert.equal(annotateRecord(FILE_TEXT, 'call_9', { explanation: '解説' }), undefined);
    assert.equal(annotateRecord('', 'call_1', { explanation: '解説' }), undefined);
  });
});
