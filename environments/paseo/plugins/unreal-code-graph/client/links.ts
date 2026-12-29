/** Parse only in-panel references. React Native may provide a partial URL implementation. */
export function parseLink(text: string, label?: string): Record<string, string> {
  if (text.length > 2048 || /[\s\x00-\x1f]/u.test(text)) {
    throw new Error('invalid');
  }
  const parts = /^ucg:\/\/v1\/(symbol|activity)\?([^#]+)$/.exec(text);
  if (!parts) {
    throw new Error('invalid');
  }
  const fields = new Map<string, string>();
  const keys = parts[1] === 'activity' ? ['label', 'id', 'batch'] : ['label', 'name', 'mode', 'hash', 'line', 'column'];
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
    (fields.size !== 3 && (fields.size !== 6 || !Number.isSafeInteger(Number(data.line)) ||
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

/** Restrict a pending handoff to the single tab returned by workspaceLayout.open. */
export function linkInbox(): {
  deliver(scope: string, links: string[], open: (token: number) => string): void;
  take(scope: string, tab: string, token: number): string[] | undefined;
} {
  let serial = 0;
  const pending = new Map<string, { token: number; links: string[]; expires: number; timer: ReturnType<typeof setTimeout> }>();
  return {
    deliver(scope: string, links: string[], open: (token: number) => string) {
      const token = ++serial;
      const tab = open(token);
      const key = JSON.stringify([scope, tab]);
      clearTimeout(pending.get(key)?.timer);
      const timer = setTimeout(() => {
        if (pending.get(key)?.token === token) {
          pending.delete(key);
        }
      }, 60000);
      pending.set(key, { token, links, expires: Date.now() + 60000, timer });
    },
    take(scope: string, tab: string, token: number) {
      const key = JSON.stringify([scope, tab]);
      const entry = pending.get(key);
      if (entry?.token !== token) {
        return undefined;
      }
      pending.delete(key);
      clearTimeout(entry.timer);
      return (Date.now() <= entry.expires ? entry.links : undefined);
    },
  };
}
