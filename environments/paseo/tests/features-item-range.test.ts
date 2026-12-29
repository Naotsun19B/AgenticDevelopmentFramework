// The lines the Features panel selects when an item of a .ai-work document opens in Paseo's file
// tab. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/features-item-range.test.ts

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { fileURLToPath, pathToFileURL } from 'node:url';

// The shared parser is installed by the deploy tool, so test the generated adapter.
const GENERATED = mkdtempSync(path.join(tmpdir(), 'workflow-panel-'));
after(() => rmSync(GENERATED, { recursive: true, force: true }));
const TOOL = fileURLToPath(new URL('../tools/lay_out_plugins.py', import.meta.url));
execFileSync(process.env.ADF_TEST_PYTHON || 'python', [TOOL, GENERATED]);
const SERVER = path.join(GENERATED, 'features-panel', 'server');
const { itemRangeOf, readItemRange } = await import(pathToFileURL(path.join(SERVER, 'item-range.ts')).href);
const { readSnapshot } = await import(pathToFileURL(path.join(SERVER, 'snapshot-reader.ts')).href);
const EXCERPT = path.join(SERVER, 'vendored-modules', 'question-background', 'section-excerpt.ts');
const { readSectionExcerpt } = await import(pathToFileURL(EXCERPT).href);

test('numbered feature labels preserve folder keys and both Q&A search spellings', async () => {
  const formatter = path.join(SERVER, '../shared/vendored-modules/feature-names/display.js');
  const { featureDisplayName } = await import(pathToFileURL(formatter).href);
  const { searchQa } = await import(pathToFileURL(path.join(SERVER, 'qa-searcher.ts')).href);
  const directory = path.join(GENERATED, 'named-workspace');
  const feature = 'b-084-improve-ui';
  const log = path.join(directory, '.agents/question-assist/log');
  mkdirSync(path.join(directory, '.agents/workflow/features', feature), { recursive: true });
  mkdirSync(log, { recursive: true });
  writeFileSync(path.join(log, 'sample.jsonl'), JSON.stringify({ version: 1, id: '1', feature, questions: [] }));

  assert.equal(readSnapshot(directory).features[0].name, feature);
  assert.equal(featureDisplayName(feature), 'B-084-ImproveUI');
  assert.equal(
    featureDisplayName('b-247-250-307-asset-and-subobject-write-gates'),
    'B-247-250-307-AssetAndSubobjectWriteGates',
  );
  assert.equal(featureDisplayName('b-001-002-1000-123abc-ui'), 'B-001-002-1000-123abcUI');
  assert.equal(featureDisplayName('b-001-002'), 'B-001-002');
  assert.equal(featureDisplayName('d-003-api-key'), 'D-003-APIKey');
  assert.equal(featureDisplayName('B-123-OldName'), 'B-123-OldName');
  assert.equal(featureDisplayName('other-name'), 'other-name');
  for (const query of [feature, 'B-084-ImproveUI']) {
    const result = searchQa({ directory, feature, query, limit: 5 });
    assert.equal(result.matched, 1);
    assert.equal(result.records[0].feature, feature);
  }
});

test('the deployed panel reads v2 and reports invalid status fields', () => {
  const directory = path.join(GENERATED, 'workspace');
  const feature = path.join(directory, '.agents/workflow/features/demo');
  mkdirSync(feature, { recursive: true });
  const file = path.join(feature, 'checks.md');
  const text = '---\nschema-version: 2\ndocument-type: checks\n---\n## Test\n- [ ] C-001: Try\n  - status: not-run';
  writeFileSync(file, text);
  assert.equal(readSnapshot(directory).features[0].checks.total, 1);
  assert.equal(readItemRange({ directory, file, line: 5 }).lineEnd, 7);
  assert.deepEqual(readSectionExcerpt(directory, file, 5), {
    text: '- [ ] C-001: Try\n  - status: not-run',
    isTruncated: false,
  });
  writeFileSync(file, text.replace('not-run', 'invalid'));
  assert.match(readSnapshot(directory).errors[0], /status/);
});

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

  test('a one-line list item is its own line alone', () => {
    assert.deepEqual(itemRangeOf(TASKS, 8), { lineStart: 9, lineEnd: 9 });
  });

  test('a code fence inside an item hides the list items and headings in it', () => {
    assert.deepEqual(itemRangeOf(TASKS, 9), { lineStart: 10, lineEnd: 14 });
  });

  test('a heading spans up to the next heading as deep or shallower', () => {
    assert.deepEqual(itemRangeOf(TASKS, 2), { lineStart: 3, lineEnd: 14 });
    assert.deepEqual(itemRangeOf(TASKS, 17), { lineStart: 18, lineEnd: 19 });
    assert.deepEqual(itemRangeOf(TASKS, 15), { lineStart: 16, lineEnd: 22 });
  });

  test('a plain line is its own line alone', () => {
    assert.deepEqual(itemRangeOf(TASKS, 18), { lineStart: 19, lineEnd: 19 });
  });

  test('the last line of a file is its own line alone', () => {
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
