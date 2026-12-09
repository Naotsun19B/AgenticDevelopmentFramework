// The Folders panel's context menu: which actions an entry offers, the changes it makes to files
// and folders inside the workspace's roots only, the file Download reads, the composer's file
// search, and the attachment a file becomes. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/multi-root-entry-menu.test.ts

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { entryMenuItemsOf } from '../plugins/multi-root/client/entry-menu-actions';
import { createEntry, deleteEntry, duplicateEntry, renameEntry } from '../plugins/multi-root/server/entry-ops';
import { searchFiles } from '../plugins/multi-root/server/file-search';
import { readDownload } from '../plugins/multi-root/server/paths';
import { fileAttachmentItemOf, fileUrlOf, relativePathIn } from '../plugins/multi-root/shared/file-attachment';

/** Everything the desktop app can do, with an agent's composer focused. */
const DESKTOP_APP = {
  canReveal: true,
  canOpenInDefaultApp: true,
  canOpenInEditor: true,
  canDownload: true,
  canAddToChat: true,
} as const;

/** The actions of the items, with `|` where the menu draws a line between groups. */
function actionsOf(items: ReturnType<typeof entryMenuItemsOf>): string[] {
  return items.flatMap((item) => (item.hasSeparatorBefore ? ['|', item.action] : [item.action]));
}

describe('entryMenuItemsOf', () => {
  test('offers a file the Files panel\'s actions in its groups, with Open in default app beside Reveal', () => {
    const items = entryMenuItemsOf({ isDirectory: false, isRoot: false, isExpanded: false }, DESKTOP_APP);

    assert.deepEqual(actionsOf(items), [
      'open-to-side',
      '|', 'copy-path', 'copy-relative-path', 'reveal-in-file-manager', 'open-in-default-app',
      'download', 'add-to-chat',
      '|', 'rename', 'duplicate',
      '|', 'delete',
    ]);
    assert.deepEqual(items.filter((item) => item.isDestructive).map((item) => item.action), ['delete']);
  });

  test('offers an open folder New, Collapse and Open in the editor, and no file actions', () => {
    const items = entryMenuItemsOf({ isDirectory: true, isRoot: false, isExpanded: true }, DESKTOP_APP);

    assert.deepEqual(actionsOf(items), [
      'new-file', 'new-folder',
      '|', 'collapse-folder', 'open-in-editor',
      '|', 'copy-path', 'copy-relative-path', 'reveal-in-file-manager',
      '|', 'rename', 'duplicate',
      '|', 'delete',
    ]);
  });

  test('never renames, duplicates or deletes a root, and leaves out Collapse for a closed folder', () => {
    const items = entryMenuItemsOf({ isDirectory: true, isRoot: true, isExpanded: false }, DESKTOP_APP);

    assert.deepEqual(actionsOf(items), [
      'new-file', 'new-folder',
      '|', 'open-in-editor',
      '|', 'copy-path', 'reveal-in-file-manager',
    ]);
  });

  test('leaves out what the app cannot run, such as the desktop bridge in a browser', () => {
    const browser = {
      canReveal: false,
      canOpenInDefaultApp: false,
      canOpenInEditor: false,
      canDownload: true,
      canAddToChat: false,
    };
    const items = entryMenuItemsOf({ isDirectory: false, isRoot: false, isExpanded: false }, browser);

    assert.deepEqual(actionsOf(items), [
      'open-to-side',
      '|', 'copy-path', 'copy-relative-path', 'download',
      '|', 'rename', 'duplicate',
      '|', 'delete',
    ]);
  });
});

describe('file entries inside the roots', () => {
  // The scratch folder holding a root and a folder outside it.
  let scratchRoot = '';

  // The root the entries are changed in.
  let rootFolder = '';

  // The folder outside every root.
  let outsideFolder = '';

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'multi-root-entry-menu-'));
    rootFolder = path.join(scratchRoot, 'root');
    outsideFolder = path.join(scratchRoot, 'outside');
    mkdirSync(path.join(rootFolder, 'folder'), { recursive: true });
    writeFileSync(path.join(rootFolder, 'folder', 'notes.md'), '# Notes\n');
    writeFileSync(path.join(rootFolder, 'large.bin'), Buffer.alloc(32));
    mkdirSync(outsideFolder);
    writeFileSync(path.join(outsideFolder, 'secret.txt'), 'secret\n');
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  test('makes a file and a folder, and refuses a name that exists or holds a separator', async () => {
    const filePath = await createEntry([rootFolder], rootFolder, ' made.txt ', 'file');
    const folderPath = await createEntry([rootFolder], rootFolder, 'made-folder', 'directory');

    assert.equal(filePath, path.join(rootFolder, 'made.txt'));
    assert.equal(readFileSync(filePath, 'utf8'), '');
    assert.ok(existsSync(folderPath));
    await assert.rejects(createEntry([rootFolder], rootFolder, 'made.txt', 'file'), /"made.txt" already exists/);
    await assert.rejects(createEntry([rootFolder], rootFolder, 'a/b', 'file'), /path separators/);
    await assert.rejects(createEntry([rootFolder], rootFolder, '..', 'directory'), /Invalid name/);
  });

  test('refuses to change anything outside the roots or a root itself', async () => {
    await assert.rejects(createEntry([rootFolder], outsideFolder, 'x.txt', 'file'), /not in the workspace's roots/);
    const secretPath = path.join(outsideFolder, 'secret.txt');
    await assert.rejects(deleteEntry([rootFolder], secretPath), /not in the workspace's roots/);
    await assert.rejects(
      deleteEntry([rootFolder], path.join(rootFolder, '..', 'outside', 'secret.txt')),
      /not in the workspace's roots/,
    );
    await assert.rejects(deleteEntry([rootFolder], rootFolder), /Cannot delete a root folder/);
    await assert.rejects(renameEntry([rootFolder], rootFolder, 'other'), /Cannot rename a root folder/);
    assert.ok(existsSync(path.join(outsideFolder, 'secret.txt')));
  });

  test('duplicates as "<name> copy", then "<name> copy 2", keeping the extension', async () => {
    const source = path.join(rootFolder, 'folder', 'notes.md');
    const firstCopy = await duplicateEntry([rootFolder], source);
    const secondCopy = await duplicateEntry([rootFolder], source);
    const folderCopy = await duplicateEntry([rootFolder], path.join(rootFolder, 'folder'));

    assert.equal(path.basename(firstCopy), 'notes copy.md');
    assert.equal(path.basename(secondCopy), 'notes copy 2.md');
    assert.equal(readFileSync(firstCopy, 'utf8'), '# Notes\n');
    assert.equal(path.basename(folderCopy), 'folder copy');
    assert.ok(existsSync(path.join(folderCopy, 'notes.md')));
  });

  test('renames in place, allows a change of letter case, and refuses a name that exists', async () => {
    const source = await createEntry([rootFolder], rootFolder, 'rename-me.txt', 'file');
    const renamed = await renameEntry([rootFolder], source, 'renamed.txt');
    const recased = await renameEntry([rootFolder], renamed, 'Renamed.txt');

    assert.equal(renamed, path.join(rootFolder, 'renamed.txt'));
    assert.equal(recased, path.join(rootFolder, 'Renamed.txt'));
    assert.ok(!existsSync(source));
    await assert.rejects(renameEntry([rootFolder], recased, 'large.bin'), /"large.bin" already exists/);
  });

  test('deletes a file and a whole folder for good', async () => {
    const folderPath = await createEntry([rootFolder], rootFolder, 'doomed', 'directory');
    await createEntry([rootFolder], folderPath, 'inner.txt', 'file');
    const filePath = await createEntry([rootFolder], rootFolder, 'doomed.txt', 'file');

    await deleteEntry([rootFolder], folderPath);
    await deleteEntry([rootFolder], filePath);

    assert.ok(!existsSync(folderPath));
    assert.ok(!existsSync(filePath));
    await assert.rejects(deleteEntry([rootFolder], filePath), /no longer exists/);
  });

  test('reads a file to download inside a root, and refuses one outside, a folder or one too large', async () => {
    const result = await readDownload([rootFolder], path.join(rootFolder, 'folder', 'notes.md'), 1024);

    assert.equal(result.name, 'notes.md');
    assert.equal(Buffer.from(result.bytes).toString('utf8'), '# Notes\n');
    const secretPath = path.join(outsideFolder, 'secret.txt');
    await assert.rejects(readDownload([rootFolder], secretPath, 1024), /not in the workspace's roots/);
    await assert.rejects(readDownload([rootFolder], path.join(rootFolder, 'folder'), 1024), /Not a file/);
    await assert.rejects(readDownload([rootFolder], path.join(rootFolder, 'large.bin'), 16), /larger than/);
  });

  test('finds files by the words of the query, names first, and none for an empty query', async () => {
    const root = { path: rootFolder, name: 'root' };
    const items = await searchFiles([root], 'notes');

    assert.deepEqual(items.slice(0, 1).map((item) => item.identifier), ['folder/notes.md']);
    assert.ok(items.every((item) => item.identifier.toLowerCase().includes('notes')));
    const byWords = (await searchFiles([root], 'folder md')).map((item) => item.identifier);
    assert.ok(byWords.includes('folder/notes.md'));
    assert.ok(byWords.every((identifier) => identifier.includes('folder') && identifier.includes('md')));
    assert.deepEqual(await searchFiles([root], '   '), []);
  });
});

describe('renameEntry in a Git repository', () => {
  // The repository the rename runs in.
  let repositoryRoot = '';

  before(() => {
    repositoryRoot = mkdtempSync(path.join(tmpdir(), 'multi-root-entry-rename-'));
    const git = (...gitArguments: string[]): void => {
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...gitArguments], {
        cwd: repositoryRoot,
        stdio: 'ignore',
      });
    };
    git('init', '-b', 'main');
    writeFileSync(path.join(repositoryRoot, 'tracked.txt'), 'tracked\n');
    git('add', 'tracked.txt');
    git('commit', '-m', 'base');
  });

  after(() => {
    rmSync(repositoryRoot, { recursive: true, force: true });
  });

  test('renames a tracked file through git mv, so Git sees a rename', async () => {
    await renameEntry([repositoryRoot], path.join(repositoryRoot, 'tracked.txt'), 'moved.txt');
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repositoryRoot, encoding: 'utf8' });

    assert.match(status, /^R {2}tracked\.txt -> moved\.txt$/m);
  });
});

describe('file attachments', () => {
  test('names a file by its path inside its root, and points at it by a file URL', () => {
    const root = { path: 'F:\\Projects\\Game', name: 'Game' };
    const item = fileAttachmentItemOf(root, 'F:\\Projects\\Game\\Docs\\My Notes#1.md');

    assert.equal(item.identifier, 'Docs/My Notes#1.md');
    assert.equal(item.title, 'Game');
    assert.equal(item.url, 'file:///F:/Projects/Game/Docs/My%20Notes%231.md');
    assert.equal(item.text, 'File: F:\\Projects\\Game\\Docs\\My Notes#1.md');
  });

  test('finds a path inside a root, ignoring case on a Windows drive', () => {
    assert.equal(relativePathIn('F:\\Projects\\Game', 'f:\\projects\\game\\Source\\Main.cpp'), 'Source/Main.cpp');
    assert.equal(relativePathIn('/home/me/game', '/home/me/game'), '');
    assert.equal(relativePathIn('/home/me/game', '/home/me/gamer/file.txt'), null);
    assert.equal(fileUrlOf('/home/me/a b.txt'), 'file:///home/me/a%20b.txt');
  });
});
