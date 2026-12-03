// Which MCP servers a Codex session loads, read from a config.toml laid out in
// a temporary folder: where the file is looked for, how each server entry
// becomes a server to check, and the note when there is no file.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test harnesses/codex/tests/mcp-status/codex-servers.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  CODEX_NO_CONFIG_NOTE,
  codexHomeOf,
  codexSpecsOf,
  readCodexServers,
} from '../../core/mcp-status/codex-servers.ts';

/** A config.toml with one server of each kind. */
const CONFIG_TOML = [
  '[mcp_servers.docs]',
  'command = "npx"',
  'args = ["-y", "@scope/docs-server", 3]',
  'env = { API_KEY = "abc", PORT = 8080 }',
  '',
  '[mcp_servers.remote]',
  'url = "https://example.test/mcp"',
  'bearer_token_env_var = "REMOTE_TOKEN"',
  '',
  '[mcp_servers.remote.http_headers]',
  'X-Team = "tools"',
  '',
  '[mcp_servers.off]',
  'command = "off-server"',
  'enabled = false',
  '',
  '[mcp_servers.unset-token]',
  'url = "https://example.test/other"',
  'bearer_token_env_var = "NOT_SET"',
].join('\n');

describe('codexHomeOf', () => {
  test('CODEX_HOME is used when it is set', () => {
    assert.equal(codexHomeOf('D:/Profiles/Someone', { CODEX_HOME: 'D:/CodexHome' }), 'D:/CodexHome');
  });

  test('the .codex folder in the home folder is used otherwise', () => {
    assert.equal(codexHomeOf('D:/Profiles/Someone', {}), path.join('D:/Profiles/Someone', '.codex'));
    assert.equal(codexHomeOf('D:/Profiles/Someone', { CODEX_HOME: '' }), path.join('D:/Profiles/Someone', '.codex'));
  });
});

describe('codexSpecsOf', () => {
  test('each server entry becomes a server to check', () => {
    const specs = codexSpecsOf(CONFIG_TOML, { REMOTE_TOKEN: 'secret' });
    assert.deepEqual(specs, [
      {
        name: 'docs',
        scope: 'Codex',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@scope/docs-server'],
        env: { API_KEY: 'abc' },
        url: '',
        headers: {},
        disabledReason: null,
        fixedDetail: null,
      },
      {
        name: 'remote',
        scope: 'Codex',
        transport: 'http',
        command: '',
        args: [],
        env: {},
        url: 'https://example.test/mcp',
        headers: { 'X-Team': 'tools', 'Authorization': 'Bearer secret' },
        disabledReason: null,
        fixedDetail: null,
      },
      {
        name: 'off',
        scope: 'Codex',
        transport: 'stdio',
        command: 'off-server',
        args: [],
        env: {},
        url: '',
        headers: {},
        disabledReason: 'Turned off in config.toml',
        fixedDetail: null,
      },
      {
        name: 'unset-token',
        scope: 'Codex',
        transport: 'http',
        command: '',
        args: [],
        env: {},
        url: 'https://example.test/other',
        headers: {},
        disabledReason: null,
        fixedDetail: null,
      },
    ]);
  });

  test('an entry that is not a table is not a server', () => {
    assert.deepEqual(codexSpecsOf('[mcp_servers]\nstray = 5\n', {}), []);
  });
});

describe('readCodexServers', () => {
  // The temporary folder standing in for the home folder.
  let homeDirectory = '';

  before(() => {
    homeDirectory = mkdtempSync(path.join(tmpdir(), 'codex-servers-test-'));
    mkdirSync(path.join(homeDirectory, '.codex'), { recursive: true });
    writeFileSync(path.join(homeDirectory, '.codex', 'config.toml'), CONFIG_TOML);
    mkdirSync(path.join(homeDirectory, 'moved'), { recursive: true });
    writeFileSync(path.join(homeDirectory, 'moved', 'config.toml'), '[mcp_servers.moved]\ncommand = "moved"\n');
  });

  after(() => {
    rmSync(homeDirectory, { recursive: true, force: true });
  });

  test('the config.toml in the home folder is read', async () => {
    const { specs, notes } = await readCodexServers({ homeDirectory, environment: {} });
    assert.deepEqual(specs.map((spec) => spec.name), ['docs', 'remote', 'off', 'unset-token']);
    assert.deepEqual(notes, []);
  });

  test('the config.toml in CODEX_HOME is read when it is set', async () => {
    const environment = { CODEX_HOME: path.join(homeDirectory, 'moved') };
    const { specs } = await readCodexServers({ homeDirectory, environment });
    assert.deepEqual(specs.map((spec) => spec.name), ['moved']);
  });

  test('without a config.toml, no servers are listed and the note says why', async () => {
    const environment = { CODEX_HOME: path.join(homeDirectory, 'missing') };
    assert.deepEqual(
      await readCodexServers({ homeDirectory, environment }),
      { specs: [], notes: [CODEX_NO_CONFIG_NOTE] },
    );
  });
});
