// Tests of the turn-ending judgement. They use only Node's built-in test runner,
// so they need no harness and no installed package.
//
// The regex cases are the closing-sentence cases of the stop hook script the
// guard grew out of, so the fallback keeps that script's behaviour exactly.
//
// Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/turn-ending.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type ClosingDecision,
  closingInput,
  decideTurnEnding,
  type GuardBlock,
  hasWakeSource,
  parseClosingText,
  regexBlock,
  regexVerdict,
  SENTENCE_LIMIT,
  validateClosing,
} from '../core/turn-ending.ts';

/** What the regexes alone refuse a reply for. */
function blockOf(text: string, hasWake = false): GuardBlock | null {
  return regexBlock(regexVerdict(closingInput(text).closing_sentence), hasWake);
}

/** A classifier's decision with the given label. */
function decided(kind: ClosingDecision['kind'], confidence = 0.9): ClosingDecision {
  return { schema_version: 1, kind, confidence };
}

describe('regex fallback matches the earlier stop hook script', () => {
  const cases: [string, string, boolean, GuardBlock | null][] = [
    ['a question in prose', '作業しました。\n\n進めますか。', false, 'ask'],
    ['a prose question after a tool question', '実装しました。\n\n次の指示をいただけますか。', false, 'ask'],
    ['narration that reads like a question', 'どちら側かを確認します。次に進みます。', false, 'declare'],
    ['a request that hands the decision over', '2 案あります。\n\nどちらにするか教えてください。', false, 'ask'],
    ['a bare ですか question', '現状は把握しました。\n\nこの方針でいかがですか。', false, 'ask'],
    ['ですから is not a question', '履歴から復元できますから、上書きしました。', false, null],
    ['a request quoted inside narration', '教えてくださいと投稿者へ依頼しました。', false, null],
    ['ご確認ください closing a report', '差分を出しました。ご確認ください。', false, null],
    [
      'a declaration with nothing running',
      'C-811 を Pass にしました。\n\nエディタを起動して 4 件を実機確認します。',
      false,
      'declare',
    ],
    ['a declaration backed by running work', 'worker を起動しました。\n\n完了後にゲートを判定します。', true, null],
    ['a declaration after the work reported back', '続けて T-123 を投入します。', false, 'declare'],
    ['background work wakes the session', 'ビルドを投入しました。結果を確認します。', true, null],
    ['a conditional declaration', '記録しました。\n\nご希望があれば分割してコミットします。', false, null],
    ['waiting on someone else', '記録しました。\n\nT-702 の完了を待って Phase 7 ゲートに入ります。', false, null],
    ['a report in the past tense', '完了しました。テストは green です。', false, null],
  ];
  for (const [name, text, hasWake, expected] of cases) {
    test(name, () => {
      assert.equal(blockOf(text, hasWake), expected);
    });
  }
});

describe('closing input', () => {
  test('splits off the closing and the previous sentence', () => {
    assert.deepEqual(closingInput('作業しました。\n\n進めますか。'), {
      closing_sentence: '進めますか',
      previous_sentence: '作業しました',
    });
  });

  // A half-width mark inside a token is not a sentence end.
  const wholeSentences: [string, string, string][] = [
    ['a file name', '設計を見直しました。決定の内容は Notes.md に記録します。', '決定の内容は Notes.md に記録します'],
    ['a version number', '検証しました。バージョンを 0.3.1 に上げます。', 'バージョンを 0.3.1 に上げます'],
    [
      'a URL with a query',
      '調べました。詳細は https://example.com/a?b=1 を見てください。',
      '詳細は https://example.com/a?b=1 を見てください',
    ],
    [
      'a markdown link',
      '直しました。修正は [turn-ending.ts](lib/turn-ending.ts:55) にあります。',
      '修正は [turn-ending.ts](lib/turn-ending.ts:55) にあります',
    ],
    ['half-width marks between sentences', 'Done. Shall I continue?', 'Shall I continue'],
    ['a half-width mark at the very end', '作業しました。進めますか?', '進めますか'],
    ['emphasis closing after the mark', '作業しました。\n\n**進めますか?**', '**進めますか'],
    ['a bracket closing after the mark', '作業しました。「進めますか？」', '「進めますか'],
    [
      'a trailing code block',
      'ビルドは成功しました。次のコマンドで確認します。\n\n```bash\nnpm test\n```',
      '次のコマンドで確認します',
    ],
    ['a code block in the middle', '実行しました。\n\n```bash\nnpm test\n```\n\n結果は green です。', '結果は green です'],
  ];
  for (const [name, text, expected] of wholeSentences) {
    test(`keeps the sentence whole: ${name}`, () => {
      assert.equal(closingInput(text).closing_sentence, expected);
    });
  }

  test('a declaration naming a file is still a declaration', () => {
    const reply = '設計を見直しました。決定の内容は Notes.md に記録します。';
    assert.equal(blockOf(reply), 'declare');
    assert.equal(closingInput(reply).previous_sentence, '設計を見直しました');
  });

  test('clips long sentences from the end', () => {
    assert.equal(closingInput(`${'あ'.repeat(400)}ますか。`).closing_sentence.length, SENTENCE_LIMIT);
  });

  test('a reply without a sentence has no closing sentence', () => {
    assert.deepEqual(closingInput('```\ncode only\n```'), { closing_sentence: '', previous_sentence: '' });
    assert.deepEqual(closingInput('  \n'), { closing_sentence: '', previous_sentence: '' });
  });
});

describe('decision', () => {
  test('a confident classifier decides', () => {
    // The regexes would let this through; the classifier catches it.
    assert.deepEqual(
      decideTurnEnding('この 2 案のうち A で良いか判断をお願いしたいです', decided('asks_user_decision'), false),
      { block: 'ask', source: 'model', regex: 'none' },
    );
    // The regexes would block this narration; the classifier lets it through.
    assert.equal(decideTurnEnding('この関数は失敗時に空配列を返します', decided('report_or_other'), false).block, null);
  });

  test('a declaration with work in flight is never blocked', () => {
    assert.equal(decideTurnEnding('結果を確認します', decided('declares_next_action'), true).block, null);
    assert.equal(decideTurnEnding('結果を確認します', decided('declares_next_action'), false).block, 'declare');
  });

  test('a question is blocked whether or not work is in flight', () => {
    assert.equal(decideTurnEnding('進めますか', decided('asks_user_decision'), true).block, 'ask');
    assert.equal(decideTurnEnding('進めますか', null, true).block, 'ask');
  });

  test('a failed or unsure classifier falls back to the regexes', () => {
    assert.deepEqual(decideTurnEnding('進めますか', null, false), { block: 'ask', source: 'regex', regex: 'ask' });
    assert.deepEqual(
      decideTurnEnding('進めますか', decided('report_or_other', 0.4), false),
      { block: 'ask', source: 'regex', regex: 'ask' },
    );
  });

  test('the floor is the caller\'s to set', () => {
    const unsure = decided('report_or_other', 0.7);
    // 0.7 passes the general floor (0.6) but not a floor of 0.8.
    assert.equal(decideTurnEnding('進めますか', unsure, false).source, 'model');
    assert.deepEqual(decideTurnEnding('進めますか', unsure, false, 0.8), { block: 'ask', source: 'regex', regex: 'ask' });
  });

  test('anything in flight or scheduled is a wake source', () => {
    assert.equal(hasWakeSource([], []), false);
    assert.equal(hasWakeSource(undefined, undefined), false);
    assert.equal(hasWakeSource([{ id: 'a', type: 'subagent', status: 'running', description: 'x' }], []), true);
    assert.equal(hasWakeSource([], [{ id: 'c' }]), true);
  });
});

describe('classifier output', () => {
  test('parses a valid label and rejects anything else', () => {
    assert.equal(parseClosingText('{"schema_version":1,"kind":"declares_next_action","confidence":0.8}').ok, true);
    assert.deepEqual(parseClosingText('{"schema_version":1,"kind":"maybe","confidence":0.8}'), {
      ok: false,
      error: 'schema-mismatch',
    });
    assert.deepEqual(parseClosingText('declares_next_action'), { ok: false, error: 'invalid-json' });
    assert.deepEqual(parseClosingText('{"schema_version":1,'), { ok: false, error: 'invalid-json' });
  });

  test('reads the object out of text around it', () => {
    const parsed = parseClosingText('Here it is: {"schema_version":1,"kind":"report_or_other","confidence":1} done');
    assert.deepEqual(parsed, { ok: true, decision: decided('report_or_other', 1) });
  });

  test('a confidence outside 0 to 1, or another version, does not pass', () => {
    assert.equal(validateClosing({ schema_version: 1, kind: 'report_or_other', confidence: 1.2 }).ok, false);
    assert.equal(validateClosing({ schema_version: 1, kind: 'report_or_other', confidence: Number.NaN }).ok, false);
    assert.equal(validateClosing({ schema_version: 2, kind: 'report_or_other', confidence: 0.9 }).ok, false);
    assert.equal(validateClosing(['report_or_other']).ok, false);
  });
});
