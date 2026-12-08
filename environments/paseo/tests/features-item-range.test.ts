// The lines the Features panel selects when an item of a .ai-work document opens in Paseo's file
// tab. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/features-item-range.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { itemRangeOf, readItemRange } from '../plugins/features-panel/server/item-range';

/** A Tasks.md-like document: a phase heading, items with bodies, a nested list and a code fence. */
const TASKS = [
  '# Tasks', //                         0
  '', //                                1
  '## Phase 1', //                      2
  '', //                                3
  '- [ ] T-001 First task', //          4
  '  - detail one', //                  5
  '  - detail two', //                  6
  '', //                                7
  '- [x] T-002 One-line task', //       8
  '- [ ] T-003 Task with code', //      9
  '  ```', //                          10
  '  - not an item', //                11
  '  ## not a heading', //             12
  '  ```', //                          13
  '', //                               14
  '## Phase 2', //                     15
  '', //                               16
  '### DEC-001 A decision', //         17
  'Status: 決定', //                   18
  '', //                               19
  '### DEC-002 Last decision', //      20
  'Body.', //                          21
  '', //                               22
] as const;

describe('itemRangeOf', () => {
  test('a list item spans its nested lines, without the blank line after them', () => {
    assert.deepEqual(itemRangeOf(TASKS, 4), { lineStart: 5, lineEnd: 7 });
  });

  test('a one-line list item is widened to the line after it', () => {
    assert.deepEqual(itemRangeOf(TASKS, 8), { lineStart: 9, lineEnd: 10 });
  });

  test('a code fence inside an item hides the list items and headings in it', () => {
    assert.deepEqual(itemRangeOf(TASKS, 9), { lineStart: 10, lineEnd: 14 });
  });

  test('a heading spans up to the next heading as deep or shallower', () => {
    assert.deepEqual(itemRangeOf(TASKS, 2), { lineStart: 3, lineEnd: 14 });
    assert.deepEqual(itemRangeOf(TASKS, 17), { lineStart: 18, lineEnd: 19 });
    assert.deepEqual(itemRangeOf(TASKS, 15), { lineStart: 16, lineEnd: 22 });
  });

  test('a plain line is widened to the line after it', () => {
    assert.deepEqual(itemRangeOf(TASKS, 18), { lineStart: 19, lineEnd: 20 });
  });

  test('the last line of a file is selected alone', () => {
    const lines = ['# Title', '- [ ] only'];
    assert.deepEqual(itemRangeOf(lines, 1), { lineStart: 2, lineEnd: 2 });
  });

  test('a line past the end is taken as the last line', () => {
    assert.deepEqual(itemRangeOf(['a', 'b'], 10), { lineStart: 2, lineEnd: 2 });
  });
});

describe('readItemRange', () => {
  // The scratch workspace holding a .ai-work document and a file outside it.
  let workspace = '';

  before(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'features-item-range-'));
    mkdirSync(path.join(workspace, '.ai-work', 'Feature'), { recursive: true });
    writeFileSync(path.join(workspace, '.ai-work', 'Feature', 'Tasks.md'), TASKS.join('\r\n'));
    writeFileSync(path.join(workspace, 'outside.md'), TASKS.join('\n'));
  });

  after(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  test('reads a document under .ai-work, with Windows line ends', () => {
    const file = path.join(workspace, '.ai-work', 'Feature', 'Tasks.md');
    assert.deepEqual(readItemRange({ directory: workspace, file, line: 4 }), { lineStart: 5, lineEnd: 7 });
  });

  test('refuses a file outside .ai-work', () => {
    const file = path.join(workspace, 'outside.md');
    assert.throws(() => readItemRange({ directory: workspace, file, line: 4 }), /outside \.ai-work/);
  });
});
