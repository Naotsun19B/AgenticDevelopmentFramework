// The Folders panel's context menu: which actions an entry offers, and the file Download reads
// only inside the workspace's roots. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/multi-root-entry-menu.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { entryMenuActionsOf } from '../plugins/multi-root/client/entry-menu-actions';
import { readDownload } from '../plugins/multi-root/server/paths';

/** Everything the desktop app can do. */
const DESKTOP_APP = { canReveal: true, canOpenInDefaultApp: true, canDownload: true } as const;

describe('entryMenuActionsOf', () => {
  test('offers a file every action, in the order of Paseo\'s own menu', () => {
    assert.deepEqual(
      entryMenuActionsOf(false, DESKTOP_APP),
      ['reveal-in-file-manager', 'open-in-default-app', 'download', 'copy-path'],
    );
  });

  test('offers a folder only Reveal and Copy path', () => {
    assert.deepEqual(entryMenuActionsOf(true, DESKTOP_APP), ['reveal-in-file-manager', 'copy-path']);
  });

  test('leaves out what the app cannot run, such as the desktop bridge in a browser', () => {
    const browser = { canReveal: false, canOpenInDefaultApp: false, canDownload: true };
    const phone = { canReveal: false, canOpenInDefaultApp: false, canDownload: false };

    assert.deepEqual(entryMenuActionsOf(false, browser), ['download', 'copy-path']);
    assert.deepEqual(entryMenuActionsOf(false, phone), ['copy-path']);
  });
});

describe('readDownload', () => {
  // The scratch folder holding a root and a folder outside it.
  let scratchRoot = '';

  // The root the downloads are read from.
  let rootFolder = '';

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'multi-root-entry-menu-'));
    rootFolder = path.join(scratchRoot, 'root');
    mkdirSync(path.join(rootFolder, 'folder'), { recursive: true });
    writeFileSync(path.join(rootFolder, 'folder', 'notes.md'), '# Notes\n');
    writeFileSync(path.join(rootFolder, 'large.bin'), Buffer.alloc(32));
    mkdirSync(path.join(scratchRoot, 'outside'));
    writeFileSync(path.join(scratchRoot, 'outside', 'secret.txt'), 'secret\n');
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  test('reads a file inside a root with its name', async () => {
    const result = await readDownload([rootFolder], path.join(rootFolder, 'folder', 'notes.md'), 1024);

    assert.equal(result.name, 'notes.md');
    assert.equal(Buffer.from(result.bytes).toString('utf8'), '# Notes\n');
  });

  test('refuses a file outside the roots', async () => {
    await assert.rejects(
      readDownload([rootFolder], path.join(scratchRoot, 'outside', 'secret.txt'), 1024),
      /not in the workspace's roots/,
    );
  });

  test('refuses a path that climbs out of a root', async () => {
    const climbing = path.join(rootFolder, '..', 'outside', 'secret.txt');

    await assert.rejects(readDownload([rootFolder], climbing, 1024), /not in the workspace's roots/);
  });

  test('refuses a folder and a file larger than the limit', async () => {
    await assert.rejects(readDownload([rootFolder], path.join(rootFolder, 'folder'), 1024), /Not a file/);
    await assert.rejects(readDownload([rootFolder], path.join(rootFolder, 'large.bin'), 16), /larger than/);
  });
});
