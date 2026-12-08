// The Git states the Folders panel shows, read from a real repository made for each run. Run from
// the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/multi-root-git-status.test.ts

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { GitStatusReader } from '../plugins/multi-root/server/git-status';

// The scratch folder holding the repository, the folder outside it and the Git config.
let scratchRoot = '';

// The repository the states are read from.
let repositoryRoot = '';

// The Git config variables as they were before the tests, restored after them.
const originalGitConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
const originalGitConfigNoSystem = process.env.GIT_CONFIG_NOSYSTEM;

/** Runs Git in the repository, with the identity a commit needs. */
function git(...gitArguments: string[]): void {
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...gitArguments],
    { cwd: repositoryRoot, stdio: 'ignore' },
  );
}

/** Writes a file below the repository, making its folders. */
function writeRepositoryFile(relativePath: string, content: string): void {
  const filePath = path.join(repositoryRoot, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

/** The states of the named entries of one folder below the repository. */
async function statesIn(
  reader: GitStatusReader,
  relativeFolder: string,
  entries: readonly { name: string; isDirectory: boolean }[],
): Promise<Record<string, string | null>> {
  const folder = path.join(repositoryRoot, relativeFolder);
  const listed = entries.map((entry) => ({ path: path.join(folder, entry.name), isDirectory: entry.isDirectory }));
  const states = await reader.statesOf(folder, listed);
  return Object.fromEntries(entries.map((entry, index) => [entry.name, states[index]]));
}

describe('GitStatusReader', () => {
  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'multi-root-git-status-'));
    repositoryRoot = path.join(scratchRoot, 'repository');
    mkdirSync(repositoryRoot);

    // The person's own Git config, such as hooks or a default branch, must not change the repository.
    const emptyConfig = path.join(scratchRoot, 'gitconfig');
    writeFileSync(emptyConfig, '');
    process.env.GIT_CONFIG_GLOBAL = emptyConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';

    git('init', '-b', 'main');
    writeRepositoryFile('.gitignore', 'build/\n*.log\n');
    writeRepositoryFile('clean.txt', 'clean\n');
    writeRepositoryFile('changed.txt', 'before\n');
    writeRepositoryFile('conflicted.txt', 'base\n');
    writeRepositoryFile('source/kept.txt', 'kept\n');
    writeRepositoryFile('source/edited.txt', 'before\n');
    writeRepositoryFile('quiet/kept.txt', 'kept\n');
    git('add', '.');
    git('commit', '-m', 'base');

    // A conflict: both branches change the same line, and the merge stops.
    git('checkout', '-b', 'other');
    writeRepositoryFile('conflicted.txt', 'other\n');
    git('commit', '-am', 'other');
    git('checkout', 'main');
    writeRepositoryFile('conflicted.txt', 'main\n');
    git('commit', '-am', 'main');
    assert.throws(() => git('merge', 'other'));

    writeRepositoryFile('changed.txt', 'after\n');
    writeRepositoryFile('source/edited.txt', 'after\n');
    writeRepositoryFile('source/new.txt', 'new\n');
    writeRepositoryFile('staged.txt', 'staged\n');
    git('add', 'staged.txt');
    writeRepositoryFile('fresh/inner/file.txt', 'fresh\n');
    writeRepositoryFile('build/output.bin', 'output\n');
    writeRepositoryFile('debug.log', 'log\n');
    mkdirSync(path.join(scratchRoot, 'outside'));
    writeFileSync(path.join(scratchRoot, 'outside', 'file.txt'), 'outside\n');
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
    if (originalGitConfigGlobal === undefined) {
      delete process.env.GIT_CONFIG_GLOBAL;
    } else {
      process.env.GIT_CONFIG_GLOBAL = originalGitConfigGlobal;
    }

    if (originalGitConfigNoSystem === undefined) {
      delete process.env.GIT_CONFIG_NOSYSTEM;
    } else {
      process.env.GIT_CONFIG_NOSYSTEM = originalGitConfigNoSystem;
    }
  });

  test('gives the files at the top their own states', async () => {
    const states = await statesIn(new GitStatusReader(), '', [
      { name: 'clean.txt', isDirectory: false },
      { name: 'changed.txt', isDirectory: false },
      { name: 'staged.txt', isDirectory: false },
      { name: 'conflicted.txt', isDirectory: false },
      { name: 'debug.log', isDirectory: false },
    ]);

    assert.deepEqual(states, {
      'clean.txt': null,
      'changed.txt': 'modified',
      'staged.txt': 'added',
      'conflicted.txt': 'conflict',
      'debug.log': 'ignored',
    });
  });

  test('gives a folder the strongest state of what it holds', async () => {
    const states = await statesIn(new GitStatusReader(), '', [
      { name: 'source', isDirectory: true },
      { name: 'quiet', isDirectory: true },
      { name: 'fresh', isDirectory: true },
      { name: 'build', isDirectory: true },
    ]);

    // source holds a modified and a new file, so modified wins; quiet holds nothing changed.
    assert.deepEqual(states, { source: 'modified', quiet: null, fresh: 'added', build: 'ignored' });
  });

  test('gives entries inside a folder reported whole the folder\'s state', async () => {
    const reader = new GitStatusReader();
    const freshStates = await statesIn(reader, 'fresh', [{ name: 'inner', isDirectory: true }]);
    const innerStates = await statesIn(reader, 'fresh/inner', [{ name: 'file.txt', isDirectory: false }]);
    const buildStates = await statesIn(reader, 'build', [{ name: 'output.bin', isDirectory: false }]);

    assert.deepEqual(freshStates, { inner: 'added' });
    assert.deepEqual(innerStates, { 'file.txt': 'added' });
    assert.deepEqual(buildStates, { 'output.bin': 'ignored' });
  });

  test('gives the entries of a subfolder their own states', async () => {
    const states = await statesIn(new GitStatusReader(), 'source', [
      { name: 'kept.txt', isDirectory: false },
      { name: 'edited.txt', isDirectory: false },
      { name: 'new.txt', isDirectory: false },
    ]);

    assert.deepEqual(states, { 'kept.txt': null, 'edited.txt': 'modified', 'new.txt': 'added' });
  });

  test('answers the last states read until the next read is due', async () => {
    const reader = new GitStatusReader();
    const before = await statesIn(reader, '', [{ name: 'late.txt', isDirectory: false }]);
    writeRepositoryFile('late.txt', 'late\n');
    const soonAfter = await statesIn(reader, '', [{ name: 'late.txt', isDirectory: false }]);
    const freshReader = await statesIn(new GitStatusReader(), '', [{ name: 'late.txt', isDirectory: false }]);

    assert.deepEqual(before, { 'late.txt': null });
    assert.deepEqual(soonAfter, { 'late.txt': null });
    assert.deepEqual(freshReader, { 'late.txt': 'added' });
  });

  test('reads the states of a folder named through a link', async () => {
    // Git reports the repository's real path, so a folder opened through a link, or through a
    // Windows short name such as `RUNNER~1`, is a different spelling of a path inside it.
    const linkedRoot = path.join(scratchRoot, 'linked');
    symlinkSync(repositoryRoot, linkedRoot, 'junction');
    const folder = path.join(linkedRoot, 'source');
    const states = await new GitStatusReader().statesOf(
      folder,
      [
        { path: path.join(folder, 'kept.txt'), isDirectory: false },
        { path: path.join(folder, 'edited.txt'), isDirectory: false },
      ],
    );

    assert.deepEqual(states, [null, 'modified']);
  });

  test('gives no states outside any repository', async () => {
    const folder = path.join(scratchRoot, 'outside');
    const states = await new GitStatusReader().statesOf(
      folder,
      [{ path: path.join(folder, 'file.txt'), isDirectory: false }],
    );

    assert.deepEqual(states, [null]);
  });
});
