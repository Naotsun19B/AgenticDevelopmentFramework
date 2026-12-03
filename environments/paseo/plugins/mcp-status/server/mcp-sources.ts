// Reads which MCP servers an agent's session loads, from the settings its kind of
// agent reads: Claude Code's user, local and project scopes and its enabled
// plugins, or Codex's config.toml. Paseo adds its own MCP server to every agent
// when the daemon is set to, so that one is listed for every kind. Only the
// reading differs by kind; the check that follows treats every server alike.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** One server as the settings describe it, ready to be checked. */
export interface McpServerSpec {
  // The name the agent knows it by.
  name: string;

  // Where it is configured.
  scope: string;

  // How the agent reaches it.
  transport: 'stdio' | 'http' | 'sse';

  // The program a stdio server runs, and its arguments and extra environment.
  command: string;
  args: string[];
  env: Record<string, string>;

  // The URL an HTTP or SSE server answers at, and the headers sent with it.
  url: string;
  headers: Record<string, string>;

  // Why the agent does not load it; null when it does.
  disabledReason: string | null;

  // Set for a server the plugin does not start or call itself, with what to show instead.
  fixedDetail: string | null;
}

/** The servers of one session and the remarks about what is not in the list. */
export interface SessionServers {
  // The servers, in the order the settings list them.
  specs: McpServerSpec[];

  // Remarks shown under the list.
  notes: string[];
}

/** A plain object read from JSON or TOML. */
type Table = Record<string, unknown>;

/** Whether a value is a plain object. */
function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A JSON file's content, or undefined when it is missing or unreadable. */
async function readJson(file: string): Promise<Table | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return (isTable(parsed) ? parsed : undefined);
  } catch {
    return undefined;
  }
}

/** A path in the form two paths are compared in: absolute, with forward slashes, case-folded on Windows. */
function comparablePath(target: string): string {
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
 * settings, from `extra` first and then the daemon's environment.
 */
function expandVariables(text: string, extra: Readonly<Record<string, string>>): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => (
    extra[name] ?? process.env[name] ?? fallback ?? ''
  ));
}

/** A server from one Claude Code settings entry, or undefined when the entry is not a server. */
function claudeSpecOf(
  name: string,
  scope: string,
  entry: unknown,
  extra: Readonly<Record<string, string>>,
): McpServerSpec | undefined {
  if (!isTable(entry)) {
    return undefined;
  }

  const expand = (text: string): string => expandVariables(text, extra);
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

/** The servers a table of Claude Code server entries holds. */
function claudeSpecsOf(
  servers: unknown,
  scope: string,
  namePrefix: string,
  extra: Readonly<Record<string, string>>,
): McpServerSpec[] {
  if (!isTable(servers)) {
    return [];
  }

  const specs: McpServerSpec[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    const spec = claudeSpecOf(`${namePrefix}${name}`, scope, entry, extra);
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

/** Claude Code's settings files for a folder: user, project and the project's local file. */
async function readClaudeSettings(cwd: string): Promise<(Table | undefined)[]> {
  return Promise.all([
    readJson(path.join(homedir(), '.claude', 'settings.json')),
    readJson(path.join(cwd, '.claude', 'settings.json')),
    readJson(path.join(cwd, '.claude', 'settings.local.json')),
  ]);
}

/** The MCP servers of the Claude Code plugins enabled for a folder. */
async function readClaudePluginSpecs(settings: readonly (Table | undefined)[]): Promise<McpServerSpec[]> {
  // Later files override earlier ones, as the project's settings override the user's.
  const enabled = new Map<string, boolean>();
  for (const source of settings) {
    if (isTable(source?.enabledPlugins)) {
      for (const [key, value] of Object.entries(source.enabledPlugins)) {
        enabled.set(key, value === true);
      }
    }
  }

  const installed = await readJson(path.join(homedir(), '.claude', 'plugins', 'installed_plugins.json'));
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
      const linked = await readJson(path.resolve(installPath, expandVariables(servers, extra)));
      servers = linked?.mcpServers ?? linked;
    } else if (servers === undefined) {
      const bundled = await readJson(path.join(installPath, '.mcp.json'));
      servers = bundled?.mcpServers ?? bundled;
    }

    specs.push(...claudeSpecsOf(servers, `Plugin ${pluginName}`, `plugin:${pluginName}:`, extra));
  }

  return specs;
}

/** The servers a Claude Code session started in `cwd` loads. */
async function readClaudeServers(cwd: string): Promise<SessionServers> {
  const globalConfig = await readJson(path.join(homedir(), '.claude.json'));
  const projects = (isTable(globalConfig?.projects) ? globalConfig.projects : {});
  const projectKey = Object.keys(projects).find((key) => comparablePath(key) === comparablePath(cwd));
  const project = (projectKey === undefined || !isTable(projects[projectKey]) ? undefined : projects[projectKey]);
  const settings = await readClaudeSettings(cwd);
  const projectFile = await readJson(path.join(cwd, '.mcp.json'));

  // A server of the project's .mcp.json loads once the person approves it, or when all of them are approved.
  const approvalSources = [...settings, project];
  const approved = new Set(stringListsOf(approvalSources, 'enabledMcpjsonServers'));
  const refused = new Set(stringListsOf(approvalSources, 'disabledMcpjsonServers'));
  const isAllApproved = approvalSources.some((source) => source?.enableAllProjectMcpServers === true);
  const projectSpecs = claudeSpecsOf(projectFile?.mcpServers, 'Project', '', {}).map((spec) => {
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
  const scoped = [
    ...claudeSpecsOf(project?.mcpServers, 'Local', '', {}),
    ...projectSpecs,
    ...claudeSpecsOf(globalConfig?.mcpServers, 'User', '', {}),
    ...(await readClaudePluginSpecs(settings)),
  ];
  for (const spec of scoped) {
    if (!byName.has(spec.name)) {
      byName.set(spec.name, spec);
    }
  }

  return {
    specs: [...byName.values()],
    notes: ['Connectors added on claude.ai are kept by your Claude account, not on this machine, so they are not listed.'],
  };
}

/** One TOML value as far as Codex's MCP settings use them: strings, numbers, booleans, arrays and inline tables. */
function parseTomlValue(text: string): unknown {
  let index = 0;

  const skipBlank = (): void => {
    while (index < text.length) {
      if (/\s|,/.test(text[index])) {
        index += 1;
      } else if (text[index] === '#') {
        while (index < text.length && text[index] !== '\n') {
          index += 1;
        }
      } else {
        return;
      }
    }
  };

  const parseKey = (): string => {
    skipBlank();
    if (text[index] === '"' || text[index] === '\'') {
      return String(parseValue());
    }

    const start = index;
    while (index < text.length && /[A-Za-z0-9_-]/.test(text[index])) {
      index += 1;
    }

    return text.slice(start, index);
  };

  const parseValue = (): unknown => {
    skipBlank();
    const character = text[index];
    if (character === '\'') {
      const end = text.indexOf('\'', index + 1);
      const literal = text.slice(index + 1, end);
      index = end + 1;
      return literal;
    }

    if (character === '"') {
      let value = '';
      index += 1;
      while (index < text.length && text[index] !== '"') {
        if (text[index] === '\\') {
          const escaped = text[index + 1];
          value += ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[escaped] ?? escaped;
          index += 2;
        } else {
          value += text[index];
          index += 1;
        }
      }

      index += 1;
      return value;
    }

    if (character === '[') {
      index += 1;
      const items: unknown[] = [];
      skipBlank();
      while (index < text.length && text[index] !== ']') {
        items.push(parseValue());
        skipBlank();
      }

      index += 1;
      return items;
    }

    if (character === '{') {
      index += 1;
      const table: Table = {};
      skipBlank();
      while (index < text.length && text[index] !== '}') {
        const key = parseKey();
        skipBlank();
        index += 1;
        table[key] = parseValue();
        skipBlank();
      }

      index += 1;
      return table;
    }

    const start = index;
    while (index < text.length && !/[\s,\]}#]/.test(text[index])) {
      index += 1;
    }

    const bare = text.slice(start, index);
    if (bare === 'true' || bare === 'false') {
      return bare === 'true';
    }

    const number = Number(bare);
    return (Number.isNaN(number) ? bare : number);
  };

  return parseValue();
}

/** The dotted parts of a TOML table header such as `mcp_servers."my.server".env`. */
function headerPartsOf(header: string): string[] {
  const parts: string[] = [];
  const pattern = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(?:\.|$)/gy;
  let match = pattern.exec(header);
  while (match !== null && match[0] !== '') {
    parts.push(match[1] ?? match[2] ?? match[3]);
    match = pattern.exec(header);
  }

  return parts;
}

/** How many brackets and braces a TOML value leaves open. */
function bracketDepthOf(text: string): number {
  return (text.match(/[[{]/g)?.length ?? 0) - (text.match(/[\]}]/g)?.length ?? 0);
}

/**
 * The `mcp_servers` tables of a Codex config.toml. Only what MCP settings use is
 * read: `[mcp_servers.<name>]` and its `.env` and `.http_headers` tables, with
 * values that may span lines while a bracket or brace stays open.
 */
export function parseCodexMcpServers(toml: string): Table {
  const servers: Table = {};
  let target: Table | undefined;
  const lines = toml.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex].trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }

    const header = /^\[([^[\]]+)\]\s*(#.*)?$/.exec(line);
    if (header !== null) {
      const parts = headerPartsOf(header[1]);
      target = undefined;
      if (parts[0] === 'mcp_servers' && parts.length >= 2) {
        const server = (isTable(servers[parts[1]]) ? servers[parts[1]] as Table : {});
        servers[parts[1]] = server;
        if (parts.length === 2) {
          target = server;
        } else if (parts.length === 3) {
          const nested = (isTable(server[parts[2]]) ? server[parts[2]] as Table : {});
          server[parts[2]] = nested;
          target = nested;
        }
      }

      continue;
    }

    const assignment = /^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (target === undefined || assignment === null) {
      continue;
    }

    // A value whose brackets stay open continues on the next lines.
    let valueText = assignment[2];
    while (bracketDepthOf(valueText) > 0 && lineIndex + 1 < lines.length) {
      lineIndex += 1;
      valueText += `\n${lines[lineIndex]}`;
    }

    const key = assignment[1].replace(/^["']|["']$/g, '');
    target[key] = parseTomlValue(valueText);
  }

  return servers;
}

/** The servers a Codex session loads, from `$CODEX_HOME/config.toml`. */
async function readCodexServers(): Promise<SessionServers> {
  const codexHome = process.env.CODEX_HOME ?? path.join(homedir(), '.codex');
  let toml = '';
  try {
    toml = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
  } catch {
    return { specs: [], notes: ['Codex has no config.toml, so it loads no MCP servers of its own.'] };
  }

  const specs: McpServerSpec[] = [];
  for (const [name, entry] of Object.entries(parseCodexMcpServers(toml))) {
    if (!isTable(entry)) {
      continue;
    }

    const headers = stringRecord(entry.http_headers);
    const tokenVariable = (typeof entry.bearer_token_env_var === 'string' ? entry.bearer_token_env_var : '');
    if (tokenVariable !== '' && process.env[tokenVariable]) {
      headers.Authorization = `Bearer ${process.env[tokenVariable]}`;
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

  return { specs, notes: [] };
}

/** Whether the daemon gives its own MCP server to the agents it starts. */
async function isPaseoMcpInjected(): Promise<boolean> {
  const config = await readJson(path.join(process.env.PASEO_HOME ?? path.join(homedir(), '.paseo'), 'config.json'));
  const daemon = (isTable(config?.daemon) ? config.daemon : undefined);
  const mcp = (isTable(daemon?.mcp) ? daemon.mcp : undefined);
  return mcp?.injectIntoAgents !== false;
}

/** The MCP servers a session of `provider` started in `cwd` loads. */
export async function readSessionServers(provider: string, cwd: string): Promise<SessionServers> {
  let servers: SessionServers;
  if (provider === 'claude') {
    servers = await readClaudeServers(cwd);
  } else if (provider === 'codex') {
    servers = await readCodexServers();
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
