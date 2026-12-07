// How check_style.py's findings are read, narrowed to the lines a write touched,
// and rendered for the agent.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/code-style/tests/style-findings.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  formatFindings,
  formatRuleRequest,
  interpretCheck,
  replacementLineRanges,
  type StyleFinding,
  withinRanges,
  withoutBaseline,
} from '../core/style-findings.ts';

/** One finding at the start of a line, with a message derived from its rule. */
const finding = (line: number, ruleId: string, excerpt: string, severity = 'error'): StyleFinding => ({
  line,
  column: 1,
  ruleId,
  severity,
  message: `${ruleId} message`,
  excerpt,
});

describe('findings', () => {
  test('exit 2 and broken output are unmeasured, not clean', () => {
    assert.equal(interpretCheck(2, '{}').kind, 'unmeasured');
    assert.equal(interpretCheck(0, 'not json').kind, 'unmeasured');
    assert.deepEqual(interpretCheck(0, '{"findings":[]}'), { kind: 'findings', findings: [] });
  });

  test('an Edit reports only the lines its new text occupies', () => {
    const text = 'a\nb\nnew one\nnew two\nc\n';
    const ranges = replacementLineRanges(text, 'new one\nnew two');
    assert.deepEqual(ranges, [{ first: 3, last: 4 }]);
    const kept = withinRanges([finding(2, 'R1', 'b'), finding(4, 'R2', 'new two')], ranges);
    assert.deepEqual(kept.map((item) => item.ruleId), ['R2']);
  });

  test('replacement text found twice yields both ranges', () => {
    assert.deepEqual(replacementLineRanges('x\r\ny\r\nx\r\n', 'x'), [{ first: 1, last: 1 }, { first: 3, last: 3 }]);
    assert.deepEqual(replacementLineRanges('x', ''), []);
  });

  test('an overwrite drops old findings by rule and text, counted', () => {
    const baseline = [finding(10, 'R1', 'if (a) b();')];
    const after = [finding(12, 'R1', '  if (a) b();'), finding(20, 'R1', 'if (a) b();'), finding(30, 'R2', 'x')];
    assert.deepEqual(withoutBaseline(after, baseline).map((item) => item.line), [20, 30]);
  });

  test('renders errors with a cap and counts warnings', () => {
    const findings = [finding(1, 'R1', 'a'), finding(2, 'R2', 'b'), finding(3, 'W', 'c', 'warn')];
    const rendered = formatFindings('A.cpp', findings, 1) ?? '';
    assert.ok(rendered.includes('2 error(s), 1 warning(s)'), rendered);
    assert.ok(rendered.includes('1:1 R1 R1 message'), rendered);
    assert.ok(rendered.includes('... and 1 more error(s).'), rendered);
    assert.equal(formatFindings('A.cpp', [], 20), undefined);
  });

  test('a rule request names the files to read and not their text', () => {
    const rules = [{ relativePath: 'r.generated.md', globs: [], body: 'x'.repeat(50) }];
    const request = formatRuleRequest('A.cpp', 'F:/Game', rules);
    assert.ok(request.includes('- F:/Game/r.generated.md'), request);
    assert.ok(!request.includes('x'.repeat(50)), request);
  });
});
