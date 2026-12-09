// Splitting rule files into parts that a harness delivers whole, and the messages
// that carry them.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/code-style/tests/rule-parts.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { RuleFile } from '../core/rule-files.ts';
import { formatPartRefusal, formatRulePart, MAX_PART_BYTES, splitRuleFile } from '../core/rule-parts.ts';

/** A rule file with the given body. */
const ruleWith = (body: string): RuleFile => ({ relativePath: 'rules/30-acme.generated.md', globs: ['**/*.h'], body });

/** A body of numbered sections, each a heading and a few lines of Japanese text. */
const sectionedBody = (sectionCount: number): string => Array.from(
  { length: sectionCount },
  (_, index) => `## ${index + 1}. 節\n\n${'- 規則の本文の行。\n'.repeat(40)}`,
).join('\n');

describe('rule parts', () => {
  test('a small rule file stays one piece', () => {
    const parts = splitRuleFile(ruleWith('# Rules\n\n- one rule'));
    assert.equal(parts.length, 1);
    assert.equal(parts[0].text, '# Rules\n\n- one rule');
    assert.deepEqual([parts[0].pieceNumber, parts[0].pieceCount], [1, 1]);
  });

  test('a large rule file splits into pieces within the limit that rejoin into the whole', () => {
    const body = sectionedBody(30);
    const parts = splitRuleFile(ruleWith(body));
    assert.ok(parts.length > 1);
    for (const part of parts) {
      assert.ok(Buffer.byteLength(part.text, 'utf8') <= MAX_PART_BYTES);
      assert.equal(part.pieceCount, parts.length);
    }

    assert.equal(parts.map((part) => part.text).join('\n'), body);
  });

  test('a piece past half the limit ends before a heading rather than inside a section', () => {
    const parts = splitRuleFile(ruleWith(sectionedBody(30)));
    for (const part of parts.slice(1)) {
      assert.match(part.text, /^## \d+\. 節/);
    }
  });

  test('a line longer than the limit is cut without splitting a character', () => {
    const line = 'あ'.repeat(100);
    const parts = splitRuleFile(ruleWith(line), 31);
    assert.ok(parts.every((part) => Buffer.byteLength(part.text, 'utf8') <= 31));
    assert.equal(parts.map((part) => part.text).join(''), line);
  });

  test('the messages number the part among all parts and say what comes next', () => {
    const part = splitRuleFile(ruleWith(sectionedBody(30)))[1];
    const context = formatRulePart('C:/Project', part, 2, 9);
    assert.match(context, /part 2 of 9: C:\/Project\/rules\/30-acme.generated.md, piece 2 of \d+ of the file/);
    assert.ok(context.endsWith(part.text));
    assert.match(formatPartRefusal(['Source/A.h'], 2, 9), /Source\/A\.h .*Part 2 of 9 .*the next part/);
    assert.match(formatPartRefusal(['Source/A.h'], 9, 9), /That was the last part/);
  });
});
