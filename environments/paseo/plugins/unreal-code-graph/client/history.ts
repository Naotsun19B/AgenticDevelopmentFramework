import { record, type Fields } from '../shared/protocol';

const MEMORY = new Map<string, string>();
const PREFIX = 'adf.code-graph.v1.';

/** A restricted webview can still retain history until its plugin unloads. */
export function readLocal(key: string): string {
  if (MEMORY.has(key)) {
    return MEMORY.get(key) ?? '';
  }
  try {
    return localStorage.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

/** Store on the viewing device only. */
export function writeLocal(key: string, value: string): void {
  try {
    if (value) {
      localStorage.setItem(PREFIX + key, value);
    } else {
      localStorage.removeItem(PREFIX + key);
    }
    MEMORY.delete(key);
  } catch {
    MEMORY.set(key, value);
  }
}

function query(value: unknown, label: string): Fields {
  const item = record(value);
  const { name, mode } = item;
  if (
    item.label !== label || typeof name !== 'string' || !name.trim() || name.length > 2048 ||
    !['declarations', 'calls', 'related'].includes(String(mode)) || typeof mode !== 'string'
  ) {
    throw new Error('invalid');
  }
  return { label, mode, name, other: '' };
}

// Keep only the identity fields required by UCG to revalidate a selection against fresh results.
function locationOf(value: unknown): Fields {
  const { name, kind, origin, path, line, column, hash, configuration } = record(value);
  if (
    ![name, kind, origin, path, hash].every((item) => typeof item === 'string' && item.length <= 4096) ||
    !Number.isSafeInteger(line) || !Number.isSafeInteger(column) ||
    (configuration != null && typeof configuration !== 'string')
  ) {
    throw new Error('invalid');
  }
  return { name, kind, origin, path, line, column, hash, configuration };
}

/** Reconcile the embedded process's transient history with the latest client-side searches. */
export function historyFor(key: string, label: string) {
  function read(): { items: Fields[]; selected?: Fields } {
    try {
      const saved = record(JSON.parse(readLocal(key)));
      if (Array.isArray(saved.items)) {
        return {
          items: saved.items.slice(0, 30).map((item) => query(item, label)),
          selected: (saved.selected ? locationOf(saved.selected) : undefined),
        };
      }
    } catch {
      // Missing or outdated data must never prevent opening the tab.
    }
    return { items: [] };
  }

  return {
    recent(): Fields[] {
      return read().items;
    },
    clear(): void {
      writeLocal(key, '');
    },
    reopen(): Fields | undefined {
      const { items, selected } = read();
      if (items.length) {
        const { name, mode } = items[0];
        return { ...selected, label, lookup: { name, mode } };
      }
    },
    select(reference: Fields): void {
      const { items } = read();
      const lookup = record(reference.lookup);
      if (items.length && lookup.name === items[0].name && lookup.mode === items[0].mode) {
        writeLocal(key, JSON.stringify({ items, selected: locationOf(reference) }));
      }
    },
    response(command: Fields, data: Fields): Fields {
      if (data.error) {
        return data;
      }
      if (command.op === 'clear') {
        writeLocal(key, '');
      }
      if (command.op === 'init') {
        return { ...data, history: read().items };
      }
      if (command.op === 'search' && Array.isArray(data.history) && data.history.length) {
        // Only ingest the newest row. Old process-local rows may have been cleared in another tab.
        const latest = query(data.history[0], label);
        const rest = read().items.filter((item) => item.name !== latest.name || item.mode !== latest.mode);
        const items = [latest, ...rest.slice(0, 29)];
        writeLocal(key, JSON.stringify({ items }));
        return { ...data, history: items };
      }
      return data;
    },
  };
}
