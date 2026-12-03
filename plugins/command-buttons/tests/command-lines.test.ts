// Finding the slash commands a reply recommends, and writing them on a button.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --test plugins/command-buttons/tests/command-lines.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { findCommandCandidates, formatButtonLabel, formatCommandLine } from '../core/command-lines.ts';

/** The labels of the buttons a reply asks for, in order. */
function labelsOf(replyText: string): string[] {
  return findCommandCandidates(replyText).map(formatButtonLabel);
}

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
