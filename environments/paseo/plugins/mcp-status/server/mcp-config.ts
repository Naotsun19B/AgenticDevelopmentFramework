import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Edit only a simple server table. Leave unrelated TOML and comments byte-for-byte intact. */
export function toggleToml(text: string, name: string, isEnabled: boolean): string {
  if (text.includes('"""') || text.includes("'''")) {
    throw new Error('Cannot safely edit multiline TOML. Edit config.toml directly.');
  }

  const newline = (text.includes('\r\n') ? '\r\n' : '\n');
  const lines = text.split(newline);
  const headers = [JSON.stringify(name), "'" + name + "'"];
  if (/^[\w-]+$/.test(name)) {
    headers.push(name);
  }

  const start = lines.findIndex((line) => headers.some((key) =>
    line.split('#')[0].trim() === '[mcp_servers.' + key + ']'));
  if (start < 0) {
    throw new Error('Expected a dedicated MCP server table in config.toml.');
  }

  for (let index = start + 1; index < lines.length && !/^\s*\[/.test(lines[index]); index += 1) {
    if (/^\s*(?:enabled|"enabled"|'enabled')\s*=/.test(lines[index])) {
      const pattern = /^(\s*(?:enabled|"enabled"|'enabled')\s*=\s*)(true|false)(\s*(?:#.*)?)$/;
      if (!pattern.test(lines[index])) {
        throw new Error('Unexpected enabled value.');
      }

      lines[index] = lines[index].replace(pattern, '$1' + String(isEnabled) + '$3');
      return lines.join(newline);
    }
  }

  lines.splice(start + 1, 0, 'enabled = ' + String(isEnabled));
  return lines.join(newline);
}

/** Claude stores the per-project opt-out separately from initial approval. */
export function toggleClaude(text: string, cwd: string, name: string, isEnabled: boolean): string {
  const config = JSON.parse(text);
  const normalize = (value: string): string => {
    const resolved = path.resolve(value).replace(/\\/g, '/');
    return (process.platform === 'win32' ? resolved.toLowerCase() : resolved);
  };
  const key = Object.keys(config.projects ?? {}).find((entry) => normalize(entry) === normalize(cwd));
  if (!key) {
    throw new Error('Open this project in Claude Code first.');
  }

  const project = config.projects[key];
  const entries = project.disabledMcpServers ?? [];
  if (!Array.isArray(entries) || !entries.every((entry) => typeof entry === 'string')) {
    throw new Error('Invalid disabledMcpServers setting.');
  }

  const disabled = new Set(entries);
  if (isEnabled) {
    disabled.delete(name);
  } else {
    disabled.add(name);
  }

  project.disabledMcpServers = [...disabled];
  const formatted = JSON.stringify(config, null, text.match(/\n([ \t]+)"/)?.[1] ?? 2);
  const newline = (text.includes('\r\n') ? '\r\n' : '\n');
  return formatted.replace(/\n/g, newline) + (text.endsWith('\n') ? newline : '');
}

/** Serialize local edits and check for provider writes immediately before replacement. */
const editing = new Set<string>();

/** Fail closed on links, concurrent edits and malformed files. */
export async function editConfig(file: string, update: (text: string) => string): Promise<void> {
  if (editing.has(file)) {
    throw new Error('Another settings update is in progress.');
  }

  editing.add(file);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1) {
      throw new Error('Cannot edit linked settings.');
    }

    const original = await readFile(file, 'utf8');
    const next = update(original);
    await writeFile(temporary, next, { encoding: 'utf8', mode: info.mode & 0o600, flag: 'wx' });
    try {
      if (await readFile(file, 'utf8') !== original) {
        throw new Error('Settings changed. Refresh the list first.');
      }

      await rename(temporary, file);
    } catch (error) {
      await unlink(temporary);
      throw error;
    }
  } finally {
    editing.delete(file);
  }
}
