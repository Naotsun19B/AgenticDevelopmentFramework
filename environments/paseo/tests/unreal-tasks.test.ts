import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { discoverProjects, folderKey } from '../plugins/unreal-tasks/server/projects';

test('nested UE projects, linked worktrees and fallback owners', async () => {
  // Git reports long worktree paths even when Windows supplies an 8.3 name for TEMP.
  const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'ue-trees-'));
  const main = path.join(root, 'main project');
  const linked = path.join(root, 'linked');
  const other = path.join(root, 'extra');
  const relative = path.join('games', 'nested', 'client');
  const git = (...args: string[]) => execFileSync('git', ['-C', main, ...args]);
  try {
    mkdirSync(path.join(main, relative), { recursive: true });
    writeFileSync(path.join(main, relative, 'Sample.uproject'), '{}', 'utf8');
    mkdirSync(path.join(main, 'Saved'));
    writeFileSync(path.join(main, 'Saved', 'Ignore.uproject'), '{}', 'utf8');
    git('init', '-b', 'release');
    git('add', 'games');
    git('-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '-m', 'fixture');
    git('worktree', 'add', '-b', 'alche-dev', linked);
    git('worktree', 'add', '-b', 'ai/topic', other);

    const workspaces = new Map([['development', linked]]);
    const single = await discoverProjects(workspaces);
    const key = folderKey(path.join(other, relative));
    assert.equal([...single.values()].filter((project) => project.isProject).length, 3);
    assert.equal(single.get(key)?.tree, 'ai/topic');
    assert.equal(single.get(key)?.projectName, 'Sample');
    assert.equal(single.get(key)?.owner, 'development');

    workspaces.set('release', main);
    const both = await discoverProjects(workspaces);
    assert.equal(both.get(key)?.owner, 'release');
    assert.equal(both.get(folderKey(path.join(linked, relative)))?.owner, 'development');
    assert.deepEqual(both.get(key)?.workspaceIds, ['development', 'release']);

    workspaces.delete('release');
    workspaces.set('topic', other);
    const siblings = await discoverProjects(workspaces);
    assert.equal(siblings.get(folderKey(path.join(main, relative)))?.owner, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
