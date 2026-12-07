import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { readAntigravityServers } from '../../../harnesses/antigravity/core/mcp-status/antigravity-servers';
import { findRecommendation, formatCommandLine } from '../../../plugins/command-buttons/core/command-lines';
import { endsWithQuestionMark } from '../../../plugins/lightweight-router/core/turn-ending';
import { summarizeNativeAnswers } from '../../../plugins/question-assist/core/answer-summary';
import { commandForProvider } from '../plugins/features-panel/client/chat-starter';
import { parseWorkflowCommand } from '../plugins/work-item-title/server/title-script';

test('workflow buttons and chat titles understand both native command forms', () => {
  const original = '/workflow:decide D-042';
  for (const [provider, expected] of [['codex', '$workflow:decide D-042'], ['antigravity', '/workflow-decide D-042']]) {
    const command = commandForProvider(original, provider);
    assert.equal(command, expected);
    assert.deepEqual(parseWorkflowCommand(command), { skill: 'decide', arguments: 'D-042' });
    const recommendation = findRecommendation(['【次の推奨コマンド】', '```', command, '```'].join('\n'));
    assert.equal(recommendation?.candidates[0]?.steps.map(formatCommandLine).join('\n'), expected);
  }
});

test('Codex question metadata maps a selected answer to the matching option', () => {
  const questions = [{ id: 'route', header: 'Route', question: 'Which route?', options: [{ label: 'A' }, { label: 'B' }] }];
  const answer = summarizeNativeAnswers(questions, { route: ['B'] }, 'completed');
  assert.equal(answer.outcome, 'answered');
  assert.equal(answer.questions[0].chosenOptions[0].label, 'B');
});

test('an English closing question is detected outside Markdown formatting', () => {
  assert.equal(endsWithQuestionMark('**Which option should I choose?**'), true);
  assert.equal(endsWithQuestionMark('A check completed.\n```\nIs this a question?\n```'), false);
});

test('Antigravity MCP inventory applies workspace overrides and honors disabled servers', async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), 'adf-mcp-'));
  context.after(() => rm(root, { force: true, recursive: true }));
  const global = path.join(root, '.gemini', 'config');
  const workspace = path.join(root, 'workspace');
  const local = path.join(workspace, '.agents');
  await Promise.all([mkdir(global, { recursive: true }), mkdir(local, { recursive: true })]);
  await Promise.all([
    writeFile(path.join(global, 'mcp_config.json'), JSON.stringify({ mcpServers: {
      review: { command: 'python' },
      cloud: { serverUrl: 'https://example.test/mcp', authProviderType: 'google_credentials' },
    } }), 'utf8'),
    writeFile(path.join(local, 'mcp_config.json'), JSON.stringify({ mcpServers: {
      review: { command: 'node', cwd: 'tools', disabled: true },
    } }), 'utf8'),
  ]);
  const { specs } = await readAntigravityServers(workspace, root);
  assert.equal(specs.length, 2);
  assert.equal(specs[0].command, 'node');
  assert.equal(specs[0].cwd, path.join(workspace, 'tools'));
  assert.equal(specs[0].disabledReason, 'Disabled in Antigravity');
  assert.match(specs[1].unavailableDetail ?? '', /authentication/i);
});
