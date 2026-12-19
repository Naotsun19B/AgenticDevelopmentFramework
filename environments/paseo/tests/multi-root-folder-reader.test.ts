import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFolderReader, folderRefreshInterval } from '../plugins/multi-root/client/folder-reader';

test('33 simultaneous folder queries use three calls and keep their original order', async () => {
  const sizes: number[] = [];
  const read = createFolderReader(async (paths) => {
    sizes.push(paths.length);
    return paths.map((path) => ({
      entries: [{ name: path, path, isDirectory: true, gitStatus: null }],
      error: null,
    }));
  });

  const folders = Array.from({ length: 33 }, (_, index) => String(index));
  const results = await Promise.all(folders.map(read));
  assert.deepEqual(sizes, [16, 16, 1]);
  assert.deepEqual(results.map((result) => result.entries[0].path), folders);

  await read('0');
  assert.deepEqual(sizes, [16, 16, 1, 1]);
});

test('a missing folder only fails its own query', async () => {
  const read = createFolderReader(async (paths) => paths.map((path) => ({
    entries: [],
    error: (path === 'missing' ? 'gone' : null),
  })));
  const results = await Promise.allSettled([read('first'), read('missing'), read('last')]);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(folderRefreshInterval(true), 30_000);
  assert.equal(folderRefreshInterval(false), 5_000);
});

test('a failed RPC releases the batch and a later refresh can recover', async () => {
  let calls = 0;
  const read = createFolderReader(async (paths) => {
    calls += 1;
    if (calls === 1) {
      throw new Error('timeout');
    }

    return paths.map(() => ({ entries: [], error: null }));
  });

  await Promise.all([assert.rejects(read('first'), /timeout/), assert.rejects(read('second'), /timeout/)]);
  assert.deepEqual(await read('first'), { entries: [], error: null });
  assert.equal(calls, 2);
});
