// Reads which MCP servers an agent's session loads, by the agent's provider:
// Claude Code's settings or Codex's config.toml, through the reading module of
// that harness. Paseo adds its own MCP server to every agent when the daemon is
// set to, so that one is listed for every kind. Only the reading differs by
// kind; the check that follows treats every server alike.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { arePaseoToolsEnabled, type PaseoToolsConfig } from './paseo-tools-setting';
import { readAntigravityServers } from './vendored-modules/mcp-status/antigravity-servers';
import { readClaudeServers } from './vendored-modules/mcp-status/claude-servers';
import { readCodexServers } from './vendored-modules/mcp-status/codex-servers';
import type { SessionServers } from './vendored-modules/mcp-status/server-spec';

/** Whether the daemon gives its own MCP server to the agents it starts. */
async function isPaseoMcpInjected(): Promise<boolean> {
  try {
    const configPath = path.join(process.env.PASEO_HOME ?? path.join(homedir(), '.paseo'), 'config.json');
    return arePaseoToolsEnabled(JSON.parse(await readFile(configPath, 'utf8')) as PaseoToolsConfig | null);
  } catch {
    return true;
  }
}

/** The MCP servers a session of `provider` started in `cwd` loads. */
export async function readSessionServers(provider: string, cwd: string): Promise<SessionServers> {
  let servers: SessionServers;
  const native = baseProviderId(provider);
  if (native === 'claude') {
    servers = await readClaudeServers(cwd);
  } else if (native === 'codex') {
    servers = await readCodexServers({ cwd });
  } else if (native === 'antigravity') {
    servers = await readAntigravityServers(cwd);
  } else {
    servers = { specs: [], notes: [`The MCP settings of ${provider} agents are not read yet.`] };
  }

  if (await isPaseoMcpInjected()) {
    servers.specs.push({
      name: 'paseo',
      scope: 'Paseo',
      transport: 'http',
      command: '',
      args: [],
      env: {},
      url: '',
      headers: {},
      disabledReason: null,
      fixedDetail: 'Served by the Paseo daemon itself, which is running',
    });
  }

  return servers;
}
