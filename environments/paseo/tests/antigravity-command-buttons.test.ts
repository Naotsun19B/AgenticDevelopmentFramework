import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { readAntigravitySkillNames } from '../plugins/command-buttons/server/antigravity-skills';

test('Antigravity buttons recognize any deployed ADF pack skill or standalone skill', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'adf-antigravity-skills-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const recordDirectory = join(root, 'state', 'deploy');
  const recordPath = join(recordDirectory, 'install-record.json');
  await mkdir(recordDirectory, { recursive: true });

  assert.deepEqual(await readAntigravitySkillNames(root), new Set());
  await writeFile(recordPath, JSON.stringify({
    schema: 1,
    files: {
      antigravity: {
        'config/skills/future-pack-review/SKILL.md': 'hash',
        'config/skills/systematic-debugging/SKILL.md': 'hash',
        'config/skills/extras/references/SKILL.md': 'hash',
        'config/skills/other/reference.md': 'hash',
      },
      codex: { 'config/skills/codex-only/SKILL.md': 'hash' },
    },
  }), 'utf8');
  assert.deepEqual(await readAntigravitySkillNames(root), new Set(['future-pack-review', 'systematic-debugging']));

  await writeFile(recordPath, '{', 'utf8');
  assert.deepEqual(await readAntigravitySkillNames(root), new Set());
});
