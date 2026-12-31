/** Parse only in-panel references. React Native may provide a partial URL implementation. */
export function parseLink(text: string, label?: string): Record<string, string> {
  if (text.length > 8192 || /[\s\x00-\x1f]/u.test(text)) {
    throw new Error('invalid');
  }
  const parts = /^ucg:\/\/v1\/(symbol|activity)\?([^#]+)$/.exec(text);
  if (!parts) {
    throw new Error('invalid');
  }
  const fields = new Map<string, string>();
  const keys = parts[1] === 'activity' ? ['label', 'id', 'batch'] :
    ['label', 'name', 'mode', 'hash', 'line', 'column', 'identity'];
  for (const pair of parts[2].split('&')) {
    const separator = pair.indexOf('=');
    const key = pair.slice(0, separator);
    const value = decodeURIComponent(pair.slice(separator + 1).replace(/\+/g, ' '));
    if (separator < 1 || fields.has(key) || !keys.includes(key) || !value.trim() || /[\x00-\x1f]/.test(value)) {
      throw new Error('invalid');
    }
    fields.set(key, value);
  }
  const data = Object.fromEntries(fields);
  if (!data.label || !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,79}$/u.test(data.label) || (label && data.label !== label)) {
    throw new Error('invalid');
  }
  if (parts[1] === 'activity') {
    if (!/^[1-9]\d*$/.test(data.id) || !/^\d+-\d+-\d+$/.test(data.batch) || !Number.isSafeInteger(Number(data.id))) {
      throw new Error('invalid');
    }
  } else if (!data.name || !data.mode || /[\\/]/.test(data.name) || !['declarations', 'calls', 'related'].includes(data.mode) ||
    (data.identity && (data.mode !== 'declarations' || !/^[\w.-]+\.[\w-]+$/.test(data.identity))) ||
    (fields.size !== 3 && (fields.size !== (data.identity ? 7 : 6) || !Number.isSafeInteger(Number(data.line)) ||
      !Number.isSafeInteger(Number(data.column)) || !/^[a-f0-9]{64}$/.test(data.hash) ||
      !/^[1-9]\d*$/.test(data.line) || !/^[1-9]\d*$/.test(data.column)))) {
    throw new Error('invalid');
  }
  return data;
}

/** Keep ordinary Markdown untouched. Only collect complete portable references in recent replies. */
export function replyLinks(replies: readonly string[]): string[] {
  const links = new Set<string>();
  for (const reply of replies) {
    let fence = '';
    for (const line of reply.split(/\r?\n/u)) {
      const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
      if (marker) {
        if (!fence) {
          fence = marker;
        } else if (marker.startsWith(fence)) {
          fence = '';
        }
        continue;
      }
      if (fence) {
        continue;
      }
      for (const match of line.matchAll(/(?:^|[\s(`<])(ucg:\/\/v1\/[^\s`)>]+)/gu)) {
        try {
          parseLink(match[1]);
          links.add(match[1]);
          if (links.size >= 20) {
            return [...links];
          }
        } catch {
          // An invalid reference must not prevent opening other citations.
        }
      }
    }
  }
  return [...links];
}


/** A short lookup hint, never authorization. Only a unique original citation can be opened. */
export function citationKey(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(16);
}

/** Keep ordinary Markdown and fenced examples intact. Neutralize OS navigation for citations. */
export function displayText(text: string): string {
  const links = replyLinks([text]);
  if (!links.length) {
    return text;
  }
  let fence = '';
  return text.split('\n').map((line) => {
    const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      fence = !fence ? marker : marker.startsWith(fence) ? '' : fence;
      return line;
    }
    if (fence) {
      return line;
    }
    return line.replace(/\[([^\]\n]*)\]\((ucg:\/\/v1\/[^)\s]+)\)|<?(ucg:\/\/v1\/[^\s`)>]+)>?/gu,
      (raw, caption, target, plain) => {
        const link = target ?? plain;
        return links.includes(link) ? (caption || 'Code Graph') + ' [' + (links.indexOf(link) + 1) + ']' : raw;
      });
  }).join('\n');
}
