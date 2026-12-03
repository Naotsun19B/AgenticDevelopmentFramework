// Which MCP servers a Claude Code session loads, read from settings files laid
// out in a temporary folder: the user, local and project scopes and which of
// them wins a name, the approvals of the project's servers, the variables in
// the settings, and the servers of the enabled plugins.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test harnesses/claude/tests/mcp-status/claude-servers.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  CLAUDE_CONNECTOR_NOTE,
  expandVariables,
  readClaudeServers,
} from '../../core/mcp-status/claude-servers.ts';

/** Writes `content` as JSON to `file`, making its folders. */
function writeJson(file: string, content: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(content, null, 2));
}

describe('expandVariables', () => {
  test('a name is read from the extra values first, then from the environment', () => {
    assert.equal(
      expandVariables('${ROOT}/${NAME}', { ROOT: 'D:/Plugins/tools' }, { ROOT: 'ignored', NAME: 'bridge' }),
      'D:/Plugins/tools/bridge',
    );
  });

  test('an unknown name takes its fallback, or becomes empty', () => {
    assert.equal(expandVariables('${MISSING:-8080}:${ALSO_MISSING}', {}, {}), '8080:');
  });

  test('text without variables is kept', () => {
    assert.equal(expandVariables('$HOME and {braces}', {}, { HOME: 'x' }), '$HOME and {braces}');
  });
});

describe('readClaudeServers', () => {
  // The temporary folder holding the home folder, the project and the plugins.
  let rootDirectory = '';

  // The home folder the settings are read from.
  let homeDirectory = '';

  // The folder the session runs in.
  let projectDirectory = '';

  // The environment the settings' variables expand from.
  const environment = { TOKEN: 'abc', HOME_TOOL: 'D:/Tools' };

  before(() => {
    rootDirectory = mkdtempSync(path.join(tmpdir(), 'claude-servers-test-'));
    homeDirectory = path.join(rootDirectory, 'home');
    projectDirectory = path.join(rootDirectory, 'project');
    const pluginsDirectory = path.join(rootDirectory, 'plugins');

    writeJson(path.join(homeDirectory, '.claude.json'), {
      mcpServers: {
        'shared': { command: 'user-shared' },
        'user-http': {
          type: 'http',
          url: 'https://example.test/${API_PATH:-mcp}',
          headers: { Authorization: 'Bearer ${TOKEN}', Ignored: 5 },
        },
        'user-streamable': { type: 'streamable-http', url: 'https://example.test/stream' },
        'user-sse': { type: 'sse', url: 'https://example.test/sse' },
        'user-implicit-http': { url: 'https://example.test/implicit' },
        'not-a-server': 'just text',
      },
      projects: {
        // Written the way another tool might: a trailing separator, and upper case on Windows.
        [`${(process.platform === 'win32' ? projectDirectory.toUpperCase() : projectDirectory)}${path.sep}`]: {
          mcpServers: {
            'shared': { command: 'local-shared' },
            'local-only': { command: 'node', args: ['${HOME_TOOL}/server.js', 3, '--verbose'], env: { LEVEL: 'debug' } },
          },
          enabledMcpjsonServers: ['approved-in-local'],
        },
        [path.join(rootDirectory, 'elsewhere')]: {
          mcpServers: { 'elsewhere-only': { command: 'never' } },
        },
      },
    });
    writeJson(path.join(projectDirectory, '.mcp.json'), {
      mcpServers: {
        'shared': { command: 'project-shared' },
        'approved': { command: 'approved-server' },
        'refused': { command: 'refused-server' },
        'pending': { command: 'pending-server' },
        'approved-in-local': { command: 'local-approved-server' },
      },
    });
    writeJson(path.join(homeDirectory, '.claude', 'settings.json'), {
      enabledPlugins: {
        'tools@market': true,
        'off@market': true,
        'linked@market': true,
        'inline@market': true,
        'missing@market': true,
      },
    });
    writeJson(path.join(projectDirectory, '.claude', 'settings.json'), {
      enabledMcpjsonServers: ['approved', 'refused'],
      enabledPlugins: { 'off@market': false },
    });
    writeJson(path.join(projectDirectory, '.claude', 'settings.local.json'), {
      disabledMcpjsonServers: ['refused'],
    });

    const installPathOf = (name: string): string => path.join(pluginsDirectory, name);
    writeJson(path.join(homeDirectory, '.claude', 'plugins', 'installed_plugins.json'), {
      plugins: {
        'tools@market': [{ installPath: installPathOf('tools') }],
        'off@market': [{ installPath: installPathOf('off') }],
        'linked@market': [{ installPath: installPathOf('linked') }],
        'inline@market': [{ installPath: installPathOf('inline') }],
      },
    });
    writeJson(path.join(installPathOf('tools'), '.claude-plugin', 'plugin.json'), { name: 'tools' });
    writeJson(path.join(installPathOf('tools'), '.mcp.json'), {
      mcpServers: {
        bridge: { command: '${CLAUDE_PLUGIN_ROOT}/bin/bridge', env: { ROOT: '${CLAUDE_PLUGIN_ROOT}' } },
      },
    });
    writeJson(path.join(installPathOf('off'), '.mcp.json'), { mcpServers: { never: { command: 'never' } } });
    writeJson(path.join(installPathOf('linked'), '.claude-plugin', 'plugin.json'), {
      name: 'linked',
      mcpServers: '${CLAUDE_PLUGIN_ROOT}/config/servers.json',
    });
    writeJson(path.join(installPathOf('linked'), 'config', 'servers.json'), {
      'remote': { type: 'sse', url: 'https://example.test/linked' },
    });
    writeJson(path.join(installPathOf('inline'), '.claude-plugin', 'plugin.json'), {
      name: 'inline',
      mcpServers: { tool: { command: 'inline-tool' } },
    });
  });

  after(() => {
    rmSync(rootDirectory, { recursive: true, force: true });
  });

  test('the servers of every scope are listed once, local first, then project, user and plugins', async () => {
    const { specs, notes } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
    assert.deepEqual(
      specs.map((spec) => [spec.name, spec.scope]),
      [
        ['shared', 'Local'],
        ['local-only', 'Local'],
        ['approved', 'Project'],
        ['refused', 'Project'],
        ['pending', 'Project'],
        ['approved-in-local', 'Project'],
        ['user-http', 'User'],
        ['user-streamable', 'User'],
        ['user-sse', 'User'],
        ['user-implicit-http', 'User'],
        ['plugin:tools:bridge', 'Plugin tools'],
        ['plugin:linked:remote', 'Plugin linked'],
        ['plugin:inline:tool', 'Plugin inline'],
      ],
    );
    assert.deepEqual(notes, [CLAUDE_CONNECTOR_NOTE]);
  });

  test('a name in several scopes takes the local entry', async () => {
    const { specs } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
    assert.equal(specs.find((spec) => spec.name === 'shared')?.command, 'local-shared');
  });

  test('a project server loads only once approved, and a refusal wins over an approval', async () => {
    const { specs } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
    const reasonOf = (name: string): string | null | undefined => specs.find((spec) => spec.name === name)?.disabledReason;
    assert.equal(reasonOf('approved'), null);
    assert.equal(reasonOf('approved-in-local'), null);
    assert.equal(reasonOf('refused'), 'Turned off for this project');
    assert.equal(reasonOf('pending'), 'Not approved for this project yet');
  });

  test('the transport follows the type, or the URL when no type is given', async () => {
    const { specs } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
    const transportOf = (name: string): string | undefined => specs.find((spec) => spec.name === name)?.transport;
    assert.equal(transportOf('local-only'), 'stdio');
    assert.equal(transportOf('user-http'), 'http');
    assert.equal(transportOf('user-streamable'), 'http');
    assert.equal(transportOf('user-sse'), 'sse');
    assert.equal(transportOf('user-implicit-http'), 'http');
  });

  test('variables are expanded in commands, arguments, URLs and headers, and only strings are kept', async () => {
    const { specs } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
    const localOnly = specs.find((spec) => spec.name === 'local-only');
    assert.deepEqual(localOnly?.args, ['D:/Tools/server.js', '--verbose']);
    assert.deepEqual(localOnly?.env, { LEVEL: 'debug' });

    const userHttp = specs.find((spec) => spec.name === 'user-http');
    assert.equal(userHttp?.url, 'https://example.test/mcp');
    assert.deepEqual(userHttp?.headers, { Authorization: 'Bearer abc' });
  });

  test('a plugin server sees its install folder as CLAUDE_PLUGIN_ROOT', async () => {
    const { specs } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
    const bridge = specs.find((spec) => spec.name === 'plugin:tools:bridge');
    const toolsRoot = path.join(rootDirectory, 'plugins', 'tools');
    assert.equal(bridge?.command, `${toolsRoot}/bin/bridge`);
    assert.deepEqual(bridge?.env, { ROOT: toolsRoot });

    const remote = specs.find((spec) => spec.name === 'plugin:linked:remote');
    assert.equal(remote?.transport, 'sse');
    assert.equal(remote?.url, 'https://example.test/linked');
  });

  test('approving every project server loads the ones not refused', async () => {
    writeJson(path.join(projectDirectory, '.claude', 'settings.local.json'), {
      disabledMcpjsonServers: ['refused'],
      enableAllProjectMcpServers: true,
    });
    try {
      const { specs } = await readClaudeServers(projectDirectory, { homeDirectory, environment });
      const reasonOf = (name: string): string | null | undefined => specs.find((spec) => spec.name === name)?.disabledReason;
      assert.equal(reasonOf('pending'), null);
      assert.equal(reasonOf('refused'), 'Turned off for this project');
    } finally {
      writeJson(path.join(projectDirectory, '.claude', 'settings.local.json'), { disabledMcpjsonServers: ['refused'] });
    }
  });

  test('a folder with no settings at all lists no servers', async () => {
    const emptyDirectory = path.join(rootDirectory, 'empty');
    mkdirSync(emptyDirectory, { recursive: true });
    const result = await readClaudeServers(emptyDirectory, { homeDirectory: emptyDirectory, environment });
    assert.deepEqual(result, { specs: [], notes: [CLAUDE_CONNECTOR_NOTE] });
  });

  test('a settings file that is not JSON is passed over', async () => {
    const brokenHome = path.join(rootDirectory, 'broken-home');
    mkdirSync(brokenHome, { recursive: true });
    writeFileSync(path.join(brokenHome, '.claude.json'), '{ not json');
    const result = await readClaudeServers(projectDirectory, { homeDirectory: brokenHome, environment });
    assert.deepEqual(
      result.specs.map((spec) => spec.name),
      ['shared', 'approved', 'refused', 'pending', 'approved-in-local'],
    );
  });
});
