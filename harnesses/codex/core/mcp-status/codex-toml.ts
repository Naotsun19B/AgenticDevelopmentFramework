// A partial TOML reader for the MCP part of Codex's config.toml. A full TOML
// parser is not a part of the runtime's standard library, and the MCP settings
// use only a little of TOML, so only that little is read:
//
//   - the tables `[mcp_servers]`, `[mcp_servers.<name>]` and
//     `[mcp_servers.<name>.<table>]` (such as `.env` and `.http_headers`), with
//     bare, "basic" or 'literal' keys in the header;
//   - `key = value` lines in them, with a bare or quoted key;
//   - values that are basic or literal strings, numbers, booleans, arrays and
//     inline tables, which may span lines while a bracket or brace stays open.
//
// Anything else (multi-line strings, dotted keys, dates, arrays of tables) is
// passed over without touching the servers read so far.

/** A plain object read from TOML. */
export type TomlTable = Record<string, unknown>;

/** The escapes of a basic string that stand for one character. */
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  'b': '\b',
  't': '\t',
  'n': '\n',
  'f': '\f',
  'r': '\r',
  '"': '"',
  '\\': '\\',
};

/** Whether a value is a plain object. */
function isTable(value: unknown): value is TomlTable {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One TOML value as far as Codex's MCP settings use them: strings, numbers, booleans, arrays and inline tables. */
export function parseTomlValue(text: string): unknown {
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

  const parseBasicString = (): string => {
    let value = '';
    index += 1;
    while (index < text.length && text[index] !== '"') {
      if (text[index] !== '\\') {
        value += text[index];
        index += 1;
        continue;
      }

      const escaped = text[index + 1] ?? '';
      const hexLength = (escaped === 'u' ? 4 : (escaped === 'U' ? 8 : 0));
      if (hexLength > 0) {
        const codePoint = Number.parseInt(text.slice(index + 2, index + 2 + hexLength), 16);
        value += (Number.isNaN(codePoint) ? escaped : String.fromCodePoint(codePoint));
        index += 2 + hexLength;
      } else {
        value += SIMPLE_ESCAPES[escaped] ?? escaped;
        index += 2;
      }
    }

    index += 1;
    return value;
  };

  const parseValue = (): unknown => {
    skipBlank();
    const character = text[index];
    if (character === '\'') {
      const end = text.indexOf('\'', index + 1);
      const literalEnd = (end === -1 ? text.length : end);
      const literal = text.slice(index + 1, literalEnd);
      index = literalEnd + 1;
      return literal;
    }

    if (character === '"') {
      return parseBasicString();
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
      const table: TomlTable = {};
      skipBlank();
      while (index < text.length && text[index] !== '}') {
        const key = parseKey();
        skipBlank();
        // Steps over the `=` between the key and its value.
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

    // Always moves on, so a stray closing bracket cannot stop the reading of an array or table.
    if (index === start) {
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
export function headerPartsOf(header: string): string[] {
  const parts: string[] = [];
  const pattern = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(?:\.|$)/gy;
  let match = pattern.exec(header);
  while (match !== null && match[0] !== '') {
    parts.push(match[1] ?? match[2] ?? match[3]);
    match = pattern.exec(header);
  }

  return parts;
}

/** How many brackets and braces a TOML value leaves open, not counting those in strings and comments. */
export function bracketDepthOf(text: string): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== undefined) {
      if (character === '\n') {
        // A one-line string that is not closed ends with its line.
        quote = undefined;
      } else if (character === '\\' && quote === '"') {
        index += 1;
      } else if (character === quote) {
        quote = undefined;
      }

      continue;
    }

    if (character === '"' || character === '\'') {
      quote = character;
    } else if (character === '#') {
      const lineEnd = text.indexOf('\n', index);
      if (lineEnd === -1) {
        break;
      }

      index = lineEnd;
    } else if (character === '[' || character === '{') {
      depth += 1;
    } else if (character === ']' || character === '}') {
      depth -= 1;
    }
  }

  return depth;
}

/** The table of `servers` a header points the following lines into, or undefined when it is not an MCP table. */
function targetOf(servers: TomlTable, parts: readonly string[]): TomlTable | undefined {
  if (parts[0] !== 'mcp_servers' || parts.includes('__proto__')) {
    return undefined;
  }

  if (parts.length === 1) {
    return servers;
  }

  const server = (isTable(servers[parts[1]]) ? servers[parts[1]] as TomlTable : {});
  servers[parts[1]] = server;
  if (parts.length === 2) {
    return server;
  }

  if (parts.length > 3) {
    return undefined;
  }

  const nested = (isTable(server[parts[2]]) ? server[parts[2]] as TomlTable : {});
  server[parts[2]] = nested;
  return nested;
}

/**
 * The `mcp_servers` tables of a Codex config.toml, by server name. Each server
 * is a table of its keys, with `env` and `http_headers` as nested tables
 * whether they are written inline or as tables of their own.
 */
export function parseCodexMcpServers(toml: string): TomlTable {
  const servers: TomlTable = {};
  let target: TomlTable | undefined;
  const lines = toml.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex].trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }

    if (line.startsWith('[')) {
      // An array of tables, or a header this reader cannot split, ends the table before it.
      const header = /^\[([^[\]]+)\]\s*(#.*)?$/.exec(line);
      target = (header === null ? undefined : targetOf(servers, headerPartsOf(header[1])));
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
    if (key !== '__proto__') {
      target[key] = parseTomlValue(valueText);
    }
  }

  return servers;
}
