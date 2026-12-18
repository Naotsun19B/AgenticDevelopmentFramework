// Reads which MCP servers a Codex session loads, from the `mcp_servers` tables
// of `$CODEX_HOME/config.toml` (`~/.codex/config.toml` when the variable is
// not set) and the trusted workspace's own config.
//
// This file is laid over the mcp-status pack's `core/` by whatever imports it,
// so `./server-spec` is the pack's file beside it. Only types come from there,
// which keeps this file runnable on its own in its tests.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { parseCodexMcpServers } from './codex-toml';
import type { McpServerSpec, SessionServers } from './server-spec';

/** Environment variables as the reading process sees them. */
type Environment = Readonly<Record<string, string | undefined>>;

/** Where the settings are looked for; the running user's when omitted. */
export interface CodexReadOptions {
  /** Include a project file only for this working directory. */
  cwd?: string;

  /** The home folder that holds `.codex/` when `CODEX_HOME` is not set. */
  homeDirectory?: string;

  /** The variables `CODEX_HOME` and the servers' bearer tokens are read from. */
  environment?: Environment;
}

/** The remark shown when Codex has no config.toml. */
export const CODEX_NO_CONFIG_NOTE = 'Codex has no config.toml, so it loads no MCP servers of its own.';

/** Whether a value is a plain object. */
function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The string values of a table, leaving out anything else. */
function stringRecord(value: unknown): Record<string, string> {
  const record: Record<string, string> = {};
  if (isTable(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'string') {
        record[key] = entry;
      }
    }
  }

  return record;
}

/** The folder Codex keeps its settings in. */
export function codexHomeOf(homeDirectory: string, environment: Environment): string {
  const variable = environment.CODEX_HOME;
  return (variable !== undefined && variable !== '' ? variable : path.join(homeDirectory, '.codex'));
}

/** The servers the text of a config.toml configures. */
export function codexSpecsOf(toml: string, environment: Environment): McpServerSpec[] {
  const specs: McpServerSpec[] = [];
  for (const [name, entry] of Object.entries(parseCodexMcpServers(toml))) {
    if (!isTable(entry)) {
      continue;
    }

    const headers = stringRecord(entry.http_headers);
    const tokenVariable = (typeof entry.bearer_token_env_var === 'string' ? entry.bearer_token_env_var : '');
    const token = (tokenVariable === '' ? undefined : environment[tokenVariable]);
    if (token !== undefined && token !== '') {
      headers.Authorization = `Bearer ${token}`;
    }

    specs.push({
      name,
      scope: 'Codex',
      transport: (typeof entry.url === 'string' ? 'http' : 'stdio'),
      command: (typeof entry.command === 'string' ? entry.command : ''),
      args: (Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === 'string') : []),
      env: stringRecord(entry.env),
      url: (typeof entry.url === 'string' ? entry.url : ''),
      headers,
      disabledReason: (entry.enabled === false ? 'Turned off in config.toml' : null),
      fixedDetail: null,
    });
  }

  return specs;
}

/** The servers a Codex session loads. */
export async function readCodexServers(options: CodexReadOptions = {}): Promise<SessionServers> {
  const environment = options.environment ?? process.env;
  const codexHome = codexHomeOf(options.homeDirectory ?? homedir(), environment);
  let toml: string;
  try {
    toml = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
  } catch {
    return { specs: [], notes: [CODEX_NO_CONFIG_NOTE] };
  }

  const listing: SessionServers = { specs: codexSpecsOf(toml, environment), notes: [] };
  if (!options.cwd) {
    return listing;
  }

  const file = path.join(options.cwd, '.codex', 'config.toml');
  if (path.relative(codexHome, path.dirname(file)) === '') {
    return listing;
  }

  let project: string;
  try {
    project = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      listing.notes.push('Cannot read project config.toml.');
    }

    return listing;
  }

  // Only an explicit trust decision in the user's file can allow running project commands.
  let isTrusted = false;
  let isCurrentProject = false;
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      const header = /^\s*\[projects\.(?:'([^']+)'|("(?:[^"\\]|\\.)+"))\]\s*(?:#.*)?$/.exec(line);
      isCurrentProject = false;
      if (header) {
        const key = (header[1] ?? JSON.parse(header[2])) as string;
        isCurrentProject = path.relative(key.replace(/^\\\\\?\\/, ''), options.cwd) === '';
      }
    } else if (isCurrentProject && /^\s*trust_level\s*=/.test(line)) {
      isTrusted = /^\s*trust_level\s*=\s*["']trusted["']\s*(#.*)?$/.test(line);
    }
  }

  const local = codexSpecsOf(project, environment);
  const names = new Set(local.map((spec) => spec.name));
  listing.specs = listing.specs.filter((spec) => !names.has(spec.name));
  for (const spec of local) {
    const disabledReason = (isTrusted ? spec.disabledReason : 'Project trust not verified');
    listing.specs.push({ ...spec, scope: 'Codex Project', disabledReason });
  }

  return listing;
}
