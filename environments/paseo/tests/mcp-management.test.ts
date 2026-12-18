import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { readClaudeServers } from '../../../harnesses/claude/core/mcp-status/claude-servers.ts';
import { readCodexServers } from '../../../harnesses/codex/core/mcp-status/codex-servers.ts';
import { editConfig, toggleClaude, toggleToml } from '../plugins/mcp-status/server/mcp-config.ts';
import { supervisorsOf } from '../plugins/mcp-status/server/supervisors.ts';

test('a Claude opt-out survives a reread and affects only the selected project', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-edit-'));
  try {
    const file = path.join(directory, '.claude.json');
    const original = {
      projects: { [directory]: { disabledMcpServers: ['two'] }, other: { disabledMcpServers: ['one'] } },
      mcpServers: { one: { command: 'first' }, two: { command: 'second' } },
    };
    await writeFile(file, JSON.stringify(original), 'utf8');
    await editConfig(file, (text) => toggleClaude(text, directory, 'one', false));
    const listing = await readClaudeServers(directory, { homeDirectory: directory });
    assert.deepEqual(listing.specs.map((entry) => Boolean(entry.disabledReason)), [true, true]);
    await editConfig(file, (text) => toggleClaude(text, directory, 'one', true));
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), original);
    await assert.rejects(editConfig(file, (text) => toggleClaude(text, 'missing', 'one', true)));
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), original);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test('Codex toggles preserve other registrations, comments, nested tables and CRLF', () => {
  const text = '[mcp_servers."one.x"]\r\nenabled = true # flag\r\n[mcp_servers.two]\r\ncommand = "two"\r\n';
  assert.equal(toggleToml(text, 'one.x', false), text.replace('true', 'false'));
  assert.equal(toggleToml(text, 'two', false), text.replace('command', 'enabled = false\r\ncommand'));
  assert.throws(() => toggleToml(text, 'absent', true));
  assert.throws(() => toggleToml('key = """\n[mcp_servers.two]\n"""', 'two', true));
});

test('Codex project commands require user trust and override global names', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-project-'));
  try {
    const cwd = await mkdtemp(path.join(directory, 'project-'));
    const options = { cwd, environment: { CODEX_HOME: directory } };
    const userConfig = path.join(directory, 'config.toml');
    const global = '[mcp_servers.test]\ncommand = "global"\n';
    await writeFile(userConfig, global, 'utf8');
    await mkdir(path.join(cwd, '.codex'));
    const local = '[mcp_servers.test]\ncommand = "local"\n';
    await writeFile(path.join(cwd, '.codex', 'config.toml'), local, 'utf8');
    const denied = await readCodexServers(options);
    assert.equal(denied.specs.length, 1);
    assert.ok(denied.specs[0].disabledReason);
    await writeFile(userConfig, global + `[projects.'${cwd}']\ntrust_level = "trusted"\n`, 'utf8');
    const trusted = await readCodexServers(options);
    assert.equal(trusted.specs.length, 1);
    assert.equal(trusted.specs[0].command, 'local');
    assert.equal(trusted.specs[0].scope, 'Codex Project');
    assert.equal(trusted.specs[0].disabledReason, null);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test('a supervisor must match the live process, agent and working directory', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-owner-'));
  try {
    const registration = {
      protocol_version: 1,
      paseo_agent_id: 'first',
      supervisor_pid: process.pid,
      working_directory: directory,
      server_name: 'test',
      control_port: 1234,
      control_token: 'fixture',
    };
    await writeFile(path.join(directory, String(process.pid) + '.json'), JSON.stringify(registration), 'utf8');
    assert.equal((await supervisorsOf('first', directory, directory)).size, 1);
    assert.equal((await supervisorsOf('other', directory, directory)).size, 0);
    assert.equal((await supervisorsOf('first', tmpdir(), directory)).size, 0);
  } finally {
    await rm(directory, { recursive: true });
  }
});
