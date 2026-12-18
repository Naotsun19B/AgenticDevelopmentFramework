// Reads which MCP servers a Claude Code session loads, from the settings
// Claude Code reads: the user, local and project scopes in `~/.claude.json` and
// the project's `.mcp.json`, the approvals in the `settings*.json` files, and
// the servers of the plugins those files enable (`installed_plugins.json` and
// each plugin's manifest or `.mcp.json`).
//
// This file is laid over the mcp-status pack's `core/` by whatever imports it,
// so `./server-spec` is the pack's file beside it. Only types come from there,
// which keeps this file runnable on its own in its tests.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { McpServerSpec, SessionServers } from './server-spec';

/** Environment variables as the reading process sees them. */
type Environment = Readonly<Record<string, string | undefined>>;

/** A plain object read from JSON. */
type Table = Record<string, unknown>;

/** Where the settings are looked for; the running user's when omitted. */
export interface ClaudeReadOptions {
  /** The home folder that holds `.claude.json` and `.claude/`. */
  homeDirectory?: string;

  /** The variables `${NAME}` in the settings expands from. */
  environment?: Environment;
}

/** The remark shown under every Claude Code list. */
export const CLAUDE_CONNECTOR_NOTE =
  'Connectors added on claude.ai are kept by your Claude account, not on this machine, so they are not listed.';

/** Whether a value is a plain object. */
function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A JSON file's content, or undefined when it is missing, unreadable or not an object. */
async function readJson(file: string): Promise<Table | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return (isTable(parsed) ? parsed : undefined);
  } catch {
    return undefined;
  }
}

/** A path in the form two paths are compared in: absolute, with forward slashes, case-folded on Windows. */
export function comparablePath(target: string): string {
  const resolved = path.resolve(target).replace(/\\/g, '/').replace(/\/+$/, '');
  return (process.platform === 'win32' ? resolved.toLowerCase() : resolved);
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

/**
 * Expands `${NAME}` and `${NAME:-fallback}` the way Claude Code does in MCP
 * settings, from `extra` first and then `environment`; an unknown name without
 * a fallback becomes empty.
 */
export function expandVariables(
  text: string,
  extra: Readonly<Record<string, string>>,
  environment: Environment,
): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => (
    extra[name] ?? environment[name] ?? fallback ?? ''
  ));
}

/** A server from one settings entry, or undefined when the entry is not a server. */
function specOf(
  name: string,
  scope: string,
  entry: unknown,
  extra: Readonly<Record<string, string>>,
  environment: Environment,
): McpServerSpec | undefined {
  if (!isTable(entry)) {
    return undefined;
  }

  const expand = (text: string): string => expandVariables(text, extra, environment);
  const type = (typeof entry.type === 'string' ? entry.type : (typeof entry.url === 'string' ? 'http' : 'stdio'));
  const transport = (type === 'sse' ? 'sse' : (type === 'http' || type === 'streamable-http' ? 'http' : 'stdio'));
  const env = stringRecord(entry.env);
  const args = (Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === 'string') : []);
  return {
    name,
    scope,
    transport,
    command: expand(typeof entry.command === 'string' ? entry.command : ''),
    args: args.map(expand),
    env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, expand(value)])),
    url: expand(typeof entry.url === 'string' ? entry.url : ''),
    headers: Object.fromEntries(Object.entries(stringRecord(entry.headers)).map(([key, value]) => [key, expand(value)])),
    disabledReason: null,
    fixedDetail: null,
  };
}

/** The servers a table of server entries holds. */
function specsOf(
  servers: unknown,
  scope: string,
  namePrefix: string,
  extra: Readonly<Record<string, string>>,
  environment: Environment,
): McpServerSpec[] {
  if (!isTable(servers)) {
    return [];
  }

  const specs: McpServerSpec[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    const spec = specOf(`${namePrefix}${name}`, scope, entry, extra, environment);
    if (spec !== undefined) {
      specs.push(spec);
    }
  }

  return specs;
}

/** The list values of one key across several settings files, joined. */
function stringListsOf(sources: readonly (Table | undefined)[], key: string): string[] {
  return sources.flatMap((source) => {
    const value = source?.[key];
    return (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  });
}

/** The settings files for a folder, in the order they override each other: user, project, the project's local file. */
async function readSettings(cwd: string, homeDirectory: string): Promise<(Table | undefined)[]> {
  return Promise.all([
    readJson(path.join(homeDirectory, '.claude', 'settings.json')),
    readJson(path.join(cwd, '.claude', 'settings.json')),
    readJson(path.join(cwd, '.claude', 'settings.local.json')),
  ]);
}

/** The MCP servers of the plugins the settings enable. */
async function readPluginSpecs(
  settings: readonly (Table | undefined)[],
  homeDirectory: string,
  environment: Environment,
): Promise<McpServerSpec[]> {
  // Later files override earlier ones, as the project's settings override the user's.
  const enabled = new Map<string, boolean>();
  for (const source of settings) {
    if (isTable(source?.enabledPlugins)) {
      for (const [key, value] of Object.entries(source.enabledPlugins)) {
        enabled.set(key, value === true);
      }
    }
  }

  const installed = await readJson(path.join(homeDirectory, '.claude', 'plugins', 'installed_plugins.json'));
  const installs = (isTable(installed?.plugins) ? installed.plugins : {});
  const specs: McpServerSpec[] = [];
  for (const [key, isEnabled] of enabled) {
    const entries = installs[key];
    const installPath = (Array.isArray(entries) && isTable(entries[0]) ? entries[0].installPath : undefined);
    if (!isEnabled || typeof installPath !== 'string') {
      continue;
    }

    const pluginName = key.split('@')[0];
    const extra = { CLAUDE_PLUGIN_ROOT: installPath };
    const manifest = await readJson(path.join(installPath, '.claude-plugin', 'plugin.json'));
    let servers: unknown = manifest?.mcpServers;
    if (typeof servers === 'string') {
      const linked = await readJson(path.resolve(installPath, expandVariables(servers, extra, environment)));
      servers = linked?.mcpServers ?? linked;
    } else if (servers === undefined) {
      const bundled = await readJson(path.join(installPath, '.mcp.json'));
      servers = bundled?.mcpServers ?? bundled;
    }

    specs.push(...specsOf(servers, `Plugin ${pluginName}`, `plugin:${pluginName}:`, extra, environment));
  }

  return specs;
}

/** The servers a Claude Code session started in `cwd` loads. */
export async function readClaudeServers(cwd: string, options: ClaudeReadOptions = {}): Promise<SessionServers> {
  const homeDirectory = options.homeDirectory ?? homedir();
  const environment = options.environment ?? process.env;
  const globalConfig = await readJson(path.join(homeDirectory, '.claude.json'));
  const projects = (isTable(globalConfig?.projects) ? globalConfig.projects : {});
  const projectKey = Object.keys(projects).find((key) => comparablePath(key) === comparablePath(cwd));
  const project = (projectKey === undefined || !isTable(projects[projectKey]) ? undefined : projects[projectKey]);
  const settings = await readSettings(cwd, homeDirectory);
  const projectFile = await readJson(path.join(cwd, '.mcp.json'));

  // A server of the project's .mcp.json loads once the person approves it, or when all of them are approved.
  const approvalSources = [...settings, project];
  const approved = new Set(stringListsOf(approvalSources, 'enabledMcpjsonServers'));
  const refused = new Set(stringListsOf(approvalSources, 'disabledMcpjsonServers'));
  const isAllApproved = approvalSources.some((source) => source?.enableAllProjectMcpServers === true);
  const projectSpecs = specsOf(projectFile?.mcpServers, 'Project', '', {}, environment).map((spec) => {
    if (refused.has(spec.name)) {
      return { ...spec, disabledReason: 'Turned off for this project' };
    }

    return (
      approved.has(spec.name) || isAllApproved ?
      spec :
      { ...spec, disabledReason: 'Not approved for this project yet' }
    );
  });

  // A name defined in several scopes resolves local first, then project, then user.
  const byName = new Map<string, McpServerSpec>();
  const disabled = new Set(stringListsOf([project], 'disabledMcpServers'));
  const scoped = [
    ...specsOf(project?.mcpServers, 'Local', '', {}, environment),
    ...projectSpecs,
    ...specsOf(globalConfig?.mcpServers, 'User', '', {}, environment),
    ...(await readPluginSpecs(settings, homeDirectory, environment)),
  ];
  for (const spec of scoped) {
    if (!byName.has(spec.name)) {
      byName.set(spec.name, (
        disabled.has(spec.name) && !spec.disabledReason ?
        { ...spec, disabledReason: 'Disabled in Claude Code' } :
        spec
      ));
    }
  }

  return { specs: [...byName.values()], notes: [CLAUDE_CONNECTOR_NOTE] };
}
