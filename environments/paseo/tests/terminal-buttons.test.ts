import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitRecommendation } from '../../../plugins/command-buttons/core/command-lines';
import { hasShellBlock, splitMessage } from '../plugins/command-buttons/client/terminals/shared/blocks';
import { hasHiddenCharacters } from '../plugins/command-buttons/client/terminals/shared/hidden';
import { launchOf } from '../plugins/command-buttons/client/terminals/shared/launch';

const WINDOWS = 'F:/Projects';
const FENCE = '```';

test('preserves multiline commands and keeps the recommendation on its own route', () => {
  const text = [
    'Intro', FENCE + 'PowerShell', 'git status', 'git diff', FENCE,
    '【次の推奨コマンド】', FENCE, '/clear', '$workflow:test example', FENCE,
  ].join('\n');
  const parsed = splitRecommendation(text);
  assert.ok(parsed);
  assert.deepEqual(parsed.batches, [['/clear', '$workflow:test example']]);
  const parts = splitMessage(parsed.beforeRecommended);
  assert.equal(parts.length, 3);
  assert.equal(parts[1].type, 'code');
  assert.equal(parts[1].code, 'git status\ngit diff');
  assert.equal(parts[2].type, 'markdown');
});

test('requires a closed, non-empty, explicit shell fence outside other fences', () => {
  for (const language of ['', 'text', 'typescript', 'constructor', '__proto__']) {
    assert.equal(hasShellBlock([FENCE + language, 'git status', FENCE].join('\n')), false);
  }

  assert.equal(hasShellBlock('~~~cmd\n  \n~~~'), false);
  assert.equal(hasShellBlock('~~~cmd\ngit status'), false);
  assert.equal(hasShellBlock([FENCE + 'md', '~~~cmd', 'git status', '~~~', FENCE].join('\n')), false);
  assert.equal(hasShellBlock('~~~cmd\r\ngit status\r\n~~~'), true);
});

test('selects the correct shell and rejects incompatible workspaces', () => {
  assert.equal(launchOf('PowerShell', WINDOWS)?.command, 'powershell.exe');
  assert.equal(launchOf('ps1', WINDOWS)?.command, 'powershell.exe');
  assert.equal(launchOf('pwsh', WINDOWS)?.command, 'pwsh');
  assert.equal(launchOf('bat', WINDOWS)?.command, 'cmd.exe');
  assert.equal(launchOf('bash', WINDOWS), null);
  assert.equal(launchOf('bash', '/work')?.command, 'bash');
  assert.equal(launchOf('cmd', '/work'), null);
  assert.equal(launchOf('sh', ''), null);
});

test('detects invisible keys and text direction overrides in runnable content', () => {
  assert.equal(hasHiddenCharacters('echo 日本語\ngit status'), false);
  for (const key of ['\r', '\u001b', '\u202e', '\u200b']) {
    assert.equal(hasHiddenCharacters('echo ' + key + 'text'), true);
  }
});
