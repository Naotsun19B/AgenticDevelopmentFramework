// The turn-ending guard's pure half. The regex cases are the closing-sentence
// cases of scripts/test_hooks.py, so the fallback keeps the original script's
// behaviour exactly.

import { describe, expect, test } from 'claude-code/testing'

import { haikuClosing } from '../lib/haiku-provider'
import {
  closingInput,
  type ClosingDecision,
  decideTurnEnding,
  hasWakeSource,
  parseClosingText,
  regexBlock,
  regexVerdict,
} from '../lib/turn-ending'

const blockOf = (text: string, wake = false) => regexBlock(regexVerdict(closingInput(text).closing_sentence), wake)

const decided = (kind: ClosingDecision['kind'], confidence = 0.9): ClosingDecision => ({
  schema_version: 1,
  kind,
  confidence,
})

describe('regex fallback matches the earlier stop hook script', () => {
  const cases: [string, string, boolean, 'ask' | 'declare' | null][] = [
    ['a question in prose', '作業しました。\n\n進めますか。', false, 'ask'],
    ['a prose question after a tool question', '実装しました。\n\n次の指示をいただけますか。', false, 'ask'],
    ['narration that reads like a question', 'どちら側かを確認します。次に進みます。', false, 'declare'],
    ['a request that hands the decision over', '2 案あります。\n\nどちらにするか教えてください。', false, 'ask'],
    ['a bare ですか question', '現状は把握しました。\n\nこの方針でいかがですか。', false, 'ask'],
    ['ですから is not a question', '履歴から復元できますから、上書きしました。', false, null],
    ['a request quoted inside narration', '教えてくださいと投稿者へ依頼しました。', false, null],
    ['ご確認ください closing a report', '差分を出しました。ご確認ください。', false, null],
    ['a declaration with nothing running', 'C-811 を Pass にしました。\n\nエディタを起動して 4 件を実機確認します。', false, 'declare'],
    ['a declaration backed by running work', 'worker を起動しました。\n\n完了後にゲートを判定します。', true, null],
    ['a declaration after the work reported back', '続けて T-123 を投入します。', false, 'declare'],
    ['background Bash wakes the session', 'ビルドを投入しました。結果を確認します。', true, null],
    ['a conditional declaration', '記録しました。\n\nご希望があれば分割してコミットします。', false, null],
    ['waiting on someone else', '記録しました。\n\nT-702 の完了を待って Phase 7 ゲートに入ります。', false, null],
    ['a report in the past tense', '完了しました。テストは green です。', false, null],
  ]
  for (const [name, text, wake, expected] of cases) {
    test(name, () => {
      expect(blockOf(text, wake)).toBe(expected)
    })
  }
})

describe('closing input', () => {
  test('splits off the closing and the previous sentence', () => {
    expect(closingInput('作業しました。\n\n進めますか。')).toEqual({
      closing_sentence: '進めますか',
      previous_sentence: '作業しました',
    })
  })

  // A half-width mark inside a token is not a sentence end.
  const wholeSentences: [string, string, string][] = [
    ['a file name', '設計を見直しました。決定の内容は Notes.md に記録します。', '決定の内容は Notes.md に記録します'],
    ['a version number', '検証しました。バージョンを 0.3.1 に上げます。', 'バージョンを 0.3.1 に上げます'],
    ['a URL with a query', '調べました。詳細は https://example.com/a?b=1 を見てください。', '詳細は https://example.com/a?b=1 を見てください'],
    ['a markdown link', '直しました。修正は [turn-ending.ts](lib/turn-ending.ts:55) にあります。', '修正は [turn-ending.ts](lib/turn-ending.ts:55) にあります'],
    ['half-width marks between sentences', 'Done. Shall I continue?', 'Shall I continue'],
    ['a half-width mark at the very end', '作業しました。進めますか?', '進めますか'],
    ['emphasis closing after the mark', '作業しました。\n\n**進めますか?**', '**進めますか'],
    ['a bracket closing after the mark', '作業しました。「進めますか？」', '「進めますか'],
    ['a trailing code block', 'ビルドは成功しました。次のコマンドで確認します。\n\n```bash\nclaude plugin test .\n```', '次のコマンドで確認します'],
    ['a code block in the middle', '実行しました。\n\n```bash\nnpm test\n```\n\n結果は green です。', '結果は green です'],
  ];
  for (const [name, text, expected] of wholeSentences) {
    test(`keeps the sentence whole: ${name}`, () => {
      expect(closingInput(text).closing_sentence).toBe(expected);
    });
  }

  test('a declaration naming a file is still a declaration', () => {
    expect(blockOf('設計を見直しました。決定の内容は Notes.md に記録します。')).toBe('declare');
    expect(closingInput('設計を見直しました。決定の内容は Notes.md に記録します。').previous_sentence).toBe('設計を見直しました');
  });

  test('clips long sentences from the end', () => {
    expect(closingInput(`${'あ'.repeat(400)}ますか。`).closing_sentence.length).toBe(160)
  })
})

describe('decision', () => {
  test('a confident classifier decides', () => {
    // The regexes would let this through; the classifier catches it.
    expect(decideTurnEnding('この 2 案のうち A で良いか判断をお願いしたいです', decided('asks_user_decision'), false)).toEqual({
      block: 'ask',
      source: 'model',
      regex: 'none',
    })
    // The regexes would block this narration; the classifier lets it through.
    expect(decideTurnEnding('この関数は失敗時に空配列を返します', decided('report_or_other'), false).block).toBe(null)
  })

  test('a declaration with work in flight is never blocked', () => {
    expect(decideTurnEnding('結果を確認します', decided('declares_next_action'), true).block).toBe(null)
    expect(decideTurnEnding('結果を確認します', decided('declares_next_action'), false).block).toBe('declare')
  })

  test('a failed or unsure classifier falls back to the regexes', () => {
    expect(decideTurnEnding('進めますか', null, false)).toEqual({ block: 'ask', source: 'regex', regex: 'ask' })
    expect(decideTurnEnding('進めますか', decided('report_or_other', 0.4), false)).toEqual({
      block: 'ask',
      source: 'regex',
      regex: 'ask',
    })
  })

  test('wake sources come from the Stop input', () => {
    expect(hasWakeSource([], [])).toBe(false)
    expect(hasWakeSource(undefined, undefined)).toBe(false)
    expect(hasWakeSource([{ id: 'a', type: 'subagent', status: 'running', description: 'x' }], [])).toBe(true)
    expect(hasWakeSource([], [{ id: 'c' }])).toBe(true)
  })
})

describe('classifier output', () => {
  test('parses a valid label and rejects anything else', () => {
    expect(parseClosingText('{"schema_version":1,"kind":"declares_next_action","confidence":0.8}').ok).toBe(true)
    expect(parseClosingText('{"schema_version":1,"kind":"maybe","confidence":0.8}')).toEqual({
      ok: false,
      error: 'schema-mismatch',
    })
    expect(parseClosingText('declares_next_action')).toEqual({ ok: false, error: 'invalid-json' })
  })

  test('the haiku codec sends only the two sentences', () => {
    const request = haikuClosing.request({ closing_sentence: '進めますか', previous_sentence: '作業しました' }, {})
    expect(request.kind).toBe('model')
    if (request.kind === 'model') {
      expect(request.prompt).toContain('<closing>進めますか</closing>')
      expect(request.maxTokens).toBe(60)
    }
  })
})
