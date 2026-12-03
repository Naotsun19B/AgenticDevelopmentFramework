// The partial TOML reader for the MCP part of Codex's config.toml: the server
// tables and their nested tables, the values MCP settings use, values that
// span lines, and the parts of a file it passes over without disturbing the
// servers.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test harnesses/codex/tests/mcp-status/codex-toml.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  bracketDepthOf,
  headerPartsOf,
  parseCodexMcpServers,
  parseTomlValue,
} from '../../core/mcp-status/codex-toml.ts';

describe('parseTomlValue', () => {
  test('basic strings take their escapes, literal strings are kept as written', () => {
    assert.equal(parseTomlValue('"C:\\\\Tools\\\\npx.cmd"'), 'C:\\Tools\\npx.cmd');
    assert.equal(parseTomlValue('"say \\"hi\\"\\tthen\\n"'), 'say "hi"\tthen\n');
    assert.equal(parseTomlValue('"caf\\u00e9 \\U0001F600"'), 'caf\u00e9 \u{1F600}');
    assert.equal(parseTomlValue('\'C:\\Tools\\npx.cmd\''), 'C:\\Tools\\npx.cmd');
  });

  test('numbers and booleans are read as such, other bare words as text', () => {
    assert.equal(parseTomlValue('20'), 20);
    assert.equal(parseTomlValue('1.5'), 1.5);
    assert.equal(parseTomlValue('true'), true);
    assert.equal(parseTomlValue('false # off for now'), false);
    assert.equal(parseTomlValue('1979-05-27'), '1979-05-27');
  });

  test('arrays and inline tables nest, with comments and trailing commas', () => {
    assert.deepEqual(
      parseTomlValue('[\n  "-y", # the package\n  "@scope/server",\n  [1, 2],\n]'),
      ['-y', '@scope/server', [1, 2]],
    );
    assert.deepEqual(
      parseTomlValue('{ API_KEY = "abc", "dotted.key" = \'x\', nested = { on = true } }'),
      { 'API_KEY': 'abc', 'dotted.key': 'x', 'nested': { on: true } },
    );
  });

  test('a broken value ends instead of reading forever', () => {
    assert.deepEqual(parseTomlValue('[1, }]'), [1, '}']);
    assert.equal(parseTomlValue('\'not closed'), 'not closed');
    assert.equal(parseTomlValue('"not closed'), 'not closed');
  });
});

describe('headerPartsOf', () => {
  test('bare, basic and literal parts are split at the dots between them', () => {
    assert.deepEqual(headerPartsOf('mcp_servers.docs'), ['mcp_servers', 'docs']);
    assert.deepEqual(headerPartsOf('mcp_servers."my.server".env'), ['mcp_servers', 'my.server', 'env']);
    assert.deepEqual(headerPartsOf(' mcp_servers . \'a b\' '), ['mcp_servers', 'a b']);
  });
});

describe('bracketDepthOf', () => {
  test('open brackets and braces are counted', () => {
    assert.equal(bracketDepthOf('["a", { b = 1'), 2);
    assert.equal(bracketDepthOf('["a"]'), 0);
  });

  test('brackets in strings and comments are not counted', () => {
    assert.equal(bracketDepthOf('["--pattern=[a-z", \'{\']'), 0);
    assert.equal(bracketDepthOf('"a \\" [" # ]]'), 0);
    assert.equal(bracketDepthOf('[ # ]\n'), 1);
  });
});

describe('parseCodexMcpServers', () => {
  test('each server table and its nested tables are read, and other tables are not', () => {
    const toml = [
      'model = "gpt-5"',
      '',
      '[mcp_servers.docs] # the documentation server',
      'command = "npx"',
      'args = ["-y", "@scope/docs-server"]',
      'startup_timeout_sec = 20',
      '',
      '[mcp_servers.docs.env]',
      'API_KEY = "abc"',
      '',
      '[profiles.fast]',
      'command = "not a server"',
      '',
      '[mcp_servers."my.remote"]',
      'url = "https://example.test/mcp"',
      'bearer_token_env_var = "REMOTE_TOKEN"',
      'http_headers = { "X-Team" = "tools" }',
      'enabled = false',
    ].join('\n');
    assert.deepEqual(parseCodexMcpServers(toml), {
      'docs': {
        command: 'npx',
        args: ['-y', '@scope/docs-server'],
        startup_timeout_sec: 20,
        env: { API_KEY: 'abc' },
      },
      'my.remote': {
        url: 'https://example.test/mcp',
        bearer_token_env_var: 'REMOTE_TOKEN',
        http_headers: { 'X-Team': 'tools' },
        enabled: false,
      },
    });
  });

  test('a value continues on the next lines while its brackets stay open', () => {
    const toml = [
      '[mcp_servers.multi]',
      'args = [',
      '  "--root", # where to look',
      '  "D:/Work",',
      ']',
      'env = {',
      '  LEVEL = "debug" }',
      'command = "server"',
    ].join('\r\n');
    assert.deepEqual(parseCodexMcpServers(toml), {
      multi: { args: ['--root', 'D:/Work'], env: { LEVEL: 'debug' }, command: 'server' },
    });
  });

  test('a bracket inside a string does not take the following lines into the value', () => {
    const toml = [
      '[mcp_servers.search]',
      'args = ["--pattern=[a-z", "--flag"]',
      'enabled = false',
    ].join('\n');
    assert.deepEqual(parseCodexMcpServers(toml), {
      search: { args: ['--pattern=[a-z', '--flag'], enabled: false },
    });
  });

  test('an array of tables ends the server table before it', () => {
    const toml = [
      '[mcp_servers.first]',
      'command = "first"',
      '[[skills]]',
      'command = "not the server"',
    ].join('\n');
    assert.deepEqual(parseCodexMcpServers(toml), { first: { command: 'first' } });
  });

  test('servers may be written as inline tables under [mcp_servers]', () => {
    const toml = [
      '[mcp_servers]',
      'docs = { command = "docs-server", args = ["--stdio"] }',
    ].join('\n');
    assert.deepEqual(parseCodexMcpServers(toml), { docs: { command: 'docs-server', args: ['--stdio'] } });
  });

  test('a table deeper than a server\'s nested table is passed over', () => {
    const toml = [
      '[mcp_servers.deep]',
      'command = "deep"',
      '[mcp_servers.deep.env.more]',
      'IGNORED = "yes"',
    ].join('\n');
    assert.deepEqual(parseCodexMcpServers(toml), { deep: { command: 'deep' } });
  });

  test('a file without MCP servers gives none', () => {
    assert.deepEqual(parseCodexMcpServers('model = "gpt-5"\n[profiles.fast]\nmodel = "mini"\n'), {});
    assert.deepEqual(parseCodexMcpServers(''), {});
  });
});
