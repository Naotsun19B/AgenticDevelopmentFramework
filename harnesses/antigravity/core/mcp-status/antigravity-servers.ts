import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { McpServerSpec, SessionServers } from './server-spec';

type Table = Record<string, unknown>;

/** An object from a JSON file, or an empty table for other values. */
function tableOf(value: unknown): Table {
  return (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Table : {});
}

/** Only string values can be passed as environment variables or HTTP headers. */
function stringsOf(value: unknown): Record<string, string> {
  const entries = Object.entries(tableOf(value)).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return Object.fromEntries(entries);
}

/** Reads global and workspace MCP settings, applying workspace entries last. */
export async function readAntigravityServers(cwd: string, homeDirectory: string = homedir()): Promise<SessionServers> {
  const configs = [
    { file: path.join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), scope: 'User' },
    { file: path.join(cwd, '.agents', 'mcp_config.json'), scope: 'Project' },
  ] as const;
  const notes = ['MCP servers bundled in Antigravity plugins are managed in Antigravity’s /mcp panel.'];
  const servers = new Map<string, McpServerSpec>();
  for (const { file, scope } of configs) {
    let settings: Table;
    try {
      settings = tableOf(JSON.parse(await readFile(file, 'utf8')));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        notes.push(`The Antigravity ${scope.toLowerCase()} MCP configuration could not be read.`);
      }

      continue;
    }

    for (const [name, value] of Object.entries(tableOf(settings.mcpServers))) {
      const entry = tableOf(value);
      const remoteUrl = entry.serverUrl ?? entry.url;
      const url = (typeof remoteUrl === 'string' ? remoteUrl : '');
      const command = (typeof entry.command === 'string' ? entry.command : '');
      if (url === '' && command === '') {
        continue;
      }

      const needsNativeAuth = entry.oauth !== undefined || entry.authProviderType !== undefined;
      servers.set(name, {
        name,
        scope,
        transport: (url === '' ? 'stdio' : 'http'),
        command,
        args: (Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === 'string') : []),
        env: stringsOf(entry.env),
        url,
        headers: stringsOf(entry.headers),
        cwd: (typeof entry.cwd === 'string' ? path.resolve(cwd, entry.cwd) : undefined),
        disabledReason: (entry.disabled === true ? 'Disabled in Antigravity' : null),
        unavailableDetail: (needsNativeAuth ? 'Check authentication and connection in Antigravity’s /mcp panel' : undefined),
        fixedDetail: null,
      });
    }
  }

  return { specs: [...servers.values()], notes };
}
