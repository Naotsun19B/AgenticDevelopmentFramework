// Reading which files a patch writes and which lines it adds.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/code-style/tests/patch-files.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { isPatchText, parsePatchFiles } from '../core/patch-files.ts';

const PATCH = [
  '*** Begin Patch',
  '*** Add File: src/new.py',
  '+first = 1',
  '+second = 2',
  '*** Update File: src/old.py',
  '*** Move to: src/renamed.py',
  '@@ def greet():',
  '-    print("hi")',
  '+    print("hello")',
  '+    print("again")',
  '     return None',
  '+value = 3',
  '*** Delete File: src/gone.py',
  '*** End Patch',
].join('\n');

describe('patch files', () => {
  test('lists each file with what the patch does to it', () => {
    assert.deepEqual(parsePatchFiles(PATCH), [
      { kind: 'add', path: 'src/new.py', addedBlocks: ['first = 1\nsecond = 2'] },
      { kind: 'update', path: 'src/renamed.py', addedBlocks: ['    print("hello")\n    print("again")', 'value = 3'] },
      { kind: 'delete', path: 'src/gone.py', addedBlocks: [] },
    ]);
  });

  test('reads Windows line breaks the same way', () => {
    assert.deepEqual(parsePatchFiles(PATCH.replace(/\n/g, '\r\n')), parsePatchFiles(PATCH));
  });

  test('text that is not a patch touches no file', () => {
    assert.equal(isPatchText('print("hello")'), false);
    assert.deepEqual(parsePatchFiles('+not a patch'), []);
  });
});
