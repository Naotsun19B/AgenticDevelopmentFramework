import assert from 'node:assert/strict';
import { test } from 'node:test';

import { files, inspect, loadFolder, pickFolder, save, type Candidate } from '../plugins/android-downloads/client/storage.ts';

const ROOT = 'file:///data/user/0/sh.paseo/cache/';
const SOURCE = ROOT + encodeURIComponent('確認 1.zip');
const FOLDER = 'content://provider/tree/primary%3ADownload%2FPaseo';

test('Android cache export stays local and never overwrites a destination', async (context) => {
  const hosts = globalThis as typeof globalThis & { expo?: unknown };
  const original = hosts.expo;
  context.after(() => {
    hosts.expo = original;
  });
  hosts.expo = undefined;
  assert.throws(files, /FileSystem/);

  let stored = '';
  let isGranted = true;
  let size = 42;
  let copies = 0;
  class Directory {
    // URI passed to the Android directory constructor.
    readonly uri: string;

    constructor(uri: string) {
      this.uri = uri;
    }

    listAsRecords(): { uri: string; isDirectory: boolean }[] {
      assert.equal(this.uri, ROOT);
      return [
        { uri: SOURCE, isDirectory: false },
        { uri: ROOT + 'folder', isDirectory: true },
        { uri: ROOT + 'x.part', isDirectory: false },
        { uri: ROOT + 'sub%2Ffile', isDirectory: false },
        { uri: ROOT + '.private', isDirectory: false },
        { uri: 'file:///elsewhere', isDirectory: false },
      ];
    }
  }

  class LocalFile {
    // URI passed to the Android file constructor.
    readonly uri: string;

    constructor(uri: string) {
      this.uri = uri;
    }

    async copy(directory: Directory, options: object): Promise<void> {
      assert.equal(this.uri, SOURCE);
      assert.equal(directory.uri, FOLDER);
      assert.deepEqual(options, { overwrite: false });
      if (copies > 0) {
        throw new Error('Already exists');
      }

      copies++;
    }
  }

  hosts.expo = {
    modules: {
      FileSystem: { FileSystemDirectory: Directory, FileSystemFile: LocalFile, cacheDirectory: ROOT },
      ExponentFileSystem: {
        documentDirectory: 'file:///files/',
        requestDirectoryPermissionsAsync: async () => ({ granted: isGranted, directoryUri: FOLDER }),
        readAsStringAsync: async () => stored,
        writeAsStringAsync: async (_path: string, value: string) => {
          stored = value;
        },
        getInfoAsync: async (path: string) => ({
          exists: path === SOURCE || !!stored,
          modificationTime: 100,
          size,
        }),
      },
    },
  };

  assert.equal(await loadFolder(), '');
  assert.equal(await pickFolder(''), FOLDER);
  assert.equal(await loadFolder(), FOLDER);
  isGranted = false;
  assert.equal(await pickFolder(FOLDER), FOLDER);
  assert.deepEqual(files(), [SOURCE]);
  const file: Candidate | undefined = await inspect(SOURCE);
  assert.ok(file);
  assert.equal(file.name, '確認 1.zip');
  await assert.rejects(save(file, 'file:///other'), /保存先/);
  await assert.rejects(save({ ...file, uri: ROOT + 'other' }, FOLDER), /保存先/);
  size++;
  await assert.rejects(save(file, FOLDER), /変更/);
  size--;
  assert.equal(copies, 0);
  await save(file, FOLDER);
  await assert.rejects(save(file, FOLDER), /Already exists/);
  assert.equal(copies, 1);
});
