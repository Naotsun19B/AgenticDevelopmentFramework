// Finding the slash commands a reply recommends, and writing them on a button.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --test plugins/command-buttons/tests/command-lines.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  checkRecommendation,
  findCommandCandidates,
  findRecommendation,
  findReplyCandidates,
  formatButtonLabel,
  formatCommandLine,
  formatShortLabel,
  splitRecommendation,
  type RecommendationCheckContext,
} from '../core/command-lines.ts';

/** The labels of the buttons a reply asks for, in order. */
function labelsOf(replyText: string): string[] {
  return findCommandCandidates(replyText).map(formatButtonLabel);
}

/** The labels of the agreed recommendation's buttons, or null when the reply has none. */
function recommendationLabelsOf(replyText: string): string[] | null {
  return findRecommendation(replyText)?.candidates.map(formatButtonLabel) ?? null;
}

/** A reply that recommends in the agreed form, with one alternative. */
const AGREED_REPLY = [
  'テストの準備ができました。',
  '',
  '【次の推奨コマンド】',
  '```',
  '/clear',
  '/workflow:test "F:\\Projects\\Foo" feature-x',
  '```',
  '【ほかの候補】',
  '```',
  '/git-workflow:commit "F:\\Projects\\Foo"',
  '```',
  '',
].join('\n');

test('only command fences become controls and the surrounding Markdown stays intact', () => {
  const reply = AGREED_REPLY + 'A trailing note.';
  const parsed = splitRecommendation(reply);
  assert.ok(parsed);
  assert.equal(parsed.beforeRecommended, reply.split('\n').slice(0, 3).join('\n'));
  assert.equal(parsed.beforeAlternatives, '【ほかの候補】');
  assert.equal(parsed.trailing, 'A trailing note.');
  assert.deepEqual(parsed.batches, [reply.split('\n').slice(4, 6), [reply.split('\n')[9]]]);
  assert.equal(splitRecommendation('ordinary text'), null);
  assert.equal(splitRecommendation(AGREED_REPLY.slice(0, -4)), null);
});

test('a single batch leaves other fences and notes as Markdown', () => {
  const body = ['```ts', 'const example = 1;', '```', '【次の推奨コマンド】', ''].join('\n');
  const reply = [body, '```sh', '$workflow:test "path with spaces"', '```', 'Note'].join('\n');
  assert.deepEqual(splitRecommendation(reply), {
    beforeRecommended: body,
    beforeAlternatives: '',
    trailing: 'Note',
    batches: [['$workflow:test "path with spaces"']],
  });
});

/** The commands a mention of which counts as recommending it. */
const COMMAND_NAMES: ReadonlySet<string> = new Set(['workflow:test', 'git-workflow:commit']);

/** A turn where a plugin's skill ran. */
const SKILL_TURN: RecommendationCheckContext = { isSkillTurn: true, commandNames: COMMAND_NAMES };

/** A turn where no plugin's skill ran. */
const PLAIN_TURN: RecommendationCheckContext = { isSkillTurn: false, commandNames: COMMAND_NAMES };

describe('single commands', () => {
  test('a line that is itself a command is a button', () => {
    assert.deepEqual(labelsOf('次はこれです。\n\n/workflow:implement\n'), ['▶ /workflow:implement']);
  });

  test('the arguments are kept as written', () => {
    const [candidate] = findCommandCandidates('/workflow:test Checks の 3 番だけ');

    assert.deepEqual(candidate?.steps, [{ name: 'workflow:test', commandArguments: 'Checks の 3 番だけ' }]);
    assert.equal(formatCommandLine(candidate!.steps[0]!), '/workflow:test Checks の 3 番だけ');
  });

  test('a command quoted in inline code is a button, a bare word in prose is not', () => {
    assert.deepEqual(labelsOf('終わったら `/simplify` を実行し、/usr/bin は触りません。'), ['▶ /simplify']);
  });

  test('a repeated command draws one button', () => {
    assert.deepEqual(labelsOf('`/simplify` のあと、もう一度 `/simplify`。\n/simplify\n'), ['▶ /simplify']);
  });

  test('a bare clear right above a command becomes its first step', () => {
    assert.deepEqual(labelsOf('/clear\n/workflow:implement\n'), ['▶ /clear → /workflow:implement']);
  });

  test('a clear with something between it and the command is dropped', () => {
    assert.deepEqual(labelsOf('/clear\nそのあとで\n/workflow:implement\n'), ['▶ /workflow:implement']);
  });
});

describe('the recommendation block', () => {
  test('the code block under the heading is one button', () => {
    const replyText = '## 次の推奨コマンド\n\n```\n/clear\n/workflow:test\n```\n';

    assert.deepEqual(labelsOf(replyText), ['▶ /clear → /workflow:test']);
  });

  test('a block that is still open is read like any other text', () => {
    const replyText = '## 次の推奨コマンド\n\n```\n/workflow:test\n';

    assert.deepEqual(labelsOf(replyText), ['▶ /workflow:test']);
  });

  test('a block that holds prose is not a sequence', () => {
    const replyText = '## 次の推奨コマンド\n\n```\n/workflow:test\nのあとに\n/workflow:make-report\n```\n';

    assert.deepEqual(labelsOf(replyText), ['▶ /workflow:test', '▶ /workflow:make-report']);
  });
});

describe('the agreed form', () => {
  test('the recommended block is one press, and each alternative line is a press of its own', () => {
    const recommendation = findRecommendation(AGREED_REPLY);

    assert.deepEqual(recommendation?.candidates.map(formatButtonLabel), [
      '▶ /clear → /workflow:test "F:\\Projects\\Foo" feature-x',
      '▶ /git-workflow:commit "F:\\Projects\\Foo"',
    ]);
    assert.deepEqual(recommendation?.candidates.map((candidate) => candidate.kind), ['recommended', 'alternative']);
    assert.equal(recommendation?.textBefore, 'テストの準備ができました。\n');
    assert.equal(recommendation?.isAtEnd, true);
  });

  test('the alternatives are optional, and markdown around a heading is allowed', () => {
    const replyText = '## 【次の推奨コマンド】\n\n```\n/workflow:test B-1\n```\n';

    assert.deepEqual(recommendationLabelsOf(replyText), ['▶ /workflow:test B-1']);
    assert.deepEqual(recommendationLabelsOf('**【次の推奨コマンド】**\n```\n/simplify\n```'), ['▶ /simplify']);
  });

  test('prose after the last block is read, but the recommendation is not at the end', () => {
    const recommendation = findRecommendation('【次の推奨コマンド】\n```\n/simplify\n```\nそのあとで決めます。');

    assert.equal(recommendation?.isAtEnd, false);
  });

  test('a heading in another form, or a broken block, is no recommendation', () => {
    assert.equal(recommendationLabelsOf('## 次の推奨コマンド\n\n```\n/clear\n/workflow:test\n```\n'), null);
    assert.equal(recommendationLabelsOf('【次の推奨コマンド】\n/workflow:test B-1\n'), null);
    assert.equal(recommendationLabelsOf('【次の推奨コマンド】\n```\n/workflow:test B-1\n'), null);
    assert.equal(recommendationLabelsOf('【次の推奨コマンド】\n```\n/workflow:test\nのあとに\n```\n'), null);
  });

  test('a heading shown inside a fenced block is an example, not a recommendation', () => {
    const replyText = '書式の例です。\n\n````\n【次の推奨コマンド】\n```\n/workflow:test\n```\n````\n';

    assert.equal(findRecommendation(replyText), null);
    assert.equal(checkRecommendation(replyText, SKILL_TURN)?.kind, 'prose-recommendation');
    assert.equal(checkRecommendation(replyText, PLAIN_TURN), null);
  });

  test('under a reply with the agreed form, only its buttons are drawn', () => {
    const replyText = `\`/workflow:test\` を引数なしで書いても、ボタンは増えません。\n\n${AGREED_REPLY}`;

    assert.deepEqual(findReplyCandidates(replyText).map(formatButtonLabel), [
      '▶ /clear → /workflow:test "F:\\Projects\\Foo" feature-x',
      '▶ /git-workflow:commit "F:\\Projects\\Foo"',
    ]);
    assert.deepEqual(findReplyCandidates('次は `/simplify` です。').map(formatButtonLabel), ['▶ /simplify']);
  });
});

describe('checking the agreed form', () => {
  test('a reply in the agreed form, or with no command at all, passes', () => {
    assert.equal(checkRecommendation(AGREED_REPLY, SKILL_TURN), null);
    assert.equal(checkRecommendation('調査を終えました。', SKILL_TURN), null);
  });

  test('a broken recommendation is a violation in any turn', () => {
    const brokenReplies = [
      '## 次の推奨コマンド\n```\n/workflow:test\n```',
      '【次の推奨コマンド】\n次は /workflow:test です。',
      '【次の推奨コマンド】\n```\n/workflow:test\n',
      '【次の推奨コマンド】\n```\n/workflow:test（Checks の 3 番）\nのあと\n```',
      '【次の推奨コマンド】\n```\n```',
      '【次の推奨コマンド】\n```\n/simplify\n```\n【次の推奨コマンド】\n```\n/simplify\n```',
      '【ほかの候補】\n```\n/simplify\n```',
    ];

    for (const replyText of brokenReplies) {
      assert.equal(checkRecommendation(replyText, PLAIN_TURN)?.kind, 'broken-block', replyText);
    }
  });

  test('the detail names what is wrong', () => {
    const violation = checkRecommendation('【次の推奨コマンド】\n```\n/workflow:test B-1\n', PLAIN_TURN);

    assert.match(violation?.detail ?? '', /not closed/);
  });

  test('a command recommended in prose is a violation only in a turn where a skill ran', () => {
    const replyText = '実装が終わりました。次は `/workflow:test` を実行してください。';

    assert.deepEqual(checkRecommendation(replyText, SKILL_TURN), {
      kind: 'prose-recommendation',
      detail: '/workflow:test',
    });
    assert.equal(checkRecommendation(replyText, PLAIN_TURN), null);
  });

  test('a command the session does not know is not counted', () => {
    assert.equal(checkRecommendation('`/not-installed:skill` は使いません。', SKILL_TURN), null);
  });
});

describe('short labels', () => {
  test('a leading clear is left out, and a label that fits is kept whole', () => {
    const [candidate] = findRecommendation(AGREED_REPLY)?.candidates ?? [];

    assert.equal(formatShortLabel(candidate!, 80), '/workflow:test "F:\\Projects\\Foo" feature-x');
  });

  test('a long path loses its middle first', () => {
    const [candidate] = findCommandCandidates('/workflow:test "F:\\Projects\\Clients\\Foo\\Game" feature-x');

    assert.equal(formatShortLabel(candidate!, 48), '/workflow:test "F:\\…\\Game" feature-x');
  });

  test('a label still too long loses its middle, keeping both ends', () => {
    const [candidate] = findCommandCandidates('/workflow:test a-very-long-feature-name-that-goes-on-and-on-and-on');
    const shortLabel = formatShortLabel(candidate!, 30);

    assert.equal(shortLabel.length, 30);
    assert.ok(shortLabel.startsWith('/workflow:test'));
    assert.ok(shortLabel.endsWith('on-and-on'));
    assert.ok(shortLabel.includes('…'));
  });
});
