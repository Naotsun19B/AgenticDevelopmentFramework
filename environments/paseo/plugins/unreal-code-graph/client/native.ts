import type { Fields } from '../shared/protocol';
import { record, requestLine } from '../shared/protocol';
import { selection } from './reference';

export type MobileView = {
  rows: Fields[];
  count: number;
  graph?: Fields;
  selected?: number;
  source?: string;
  reference?: Fields;
  lookup?: Fields;
  generation?: number;
  status?: string;
  pending?: boolean;
  events?: Fields[];
};

/** Parse only in-panel references. React Native may provide a partial URL implementation. */
function parseLink(text: string, label: string): Fields {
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
  if (data.label !== label) {
    throw new Error('invalid');
  }
  if (parts[1] === 'activity') {
    if (!/^[1-9]\d*$/.test(data.id) || !/^\d+-\d+-\d+$/.test(data.batch)) {
      throw new Error('invalid');
    }
  } else if (!data.name || /[\\/]/.test(data.name) || !['declarations', 'calls', 'related'].includes(data.mode) ||
    (fields.size !== 3 && (!/^[a-f0-9]{64}$/.test(data.hash) || !/^[1-9]\d*$/.test(data.line) ||
      !/^[1-9]\d*$/.test(data.column)))) {
    throw new Error('invalid');
  }
  return data;
}

/** Use only the existing fixed-label protocol. Never evaluate the panel HTML on native. */
export function nativeBridge(
  label: string,
  engine: string | undefined,
  send: (line: string) => Promise<boolean>,
  share: (reference: Fields | null) => void,
  update: (view: MobileView) => void,
  notify: (message: 'ready' | 'offline' | 'reselect') => void,
) {
  const evidence = selection(label, engine);
  let view: MobileView = { rows: [], count: 0 };
  let preferred: Fields | undefined;
  let sequence = 0;
  let pending: Fields | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function fail(): void {
    if (!closed) {
      clearTimeout(timer);
      pending = undefined;
      evidence.clear();
      share(null);
      view = { rows: [], count: 0 };
      update(view);
      notify('reselect');
    }
  }

  function request(command: Fields): void {
    if (closed || pending) {
      return;
    }
    share(null);
    pending = command;
    update({ ...view, pending: true });
    const id = ++sequence;
    timer = setTimeout(fail, 55000);
    try {
      const line = requestLine({ type: 'request', id, command }, label);
      void send(line).then((accepted) => {
        if (!accepted && id === sequence && pending) {
          fail();
        }
      }).catch(() => {
        if (id === sequence && pending) {
          fail();
        }
      });
    } catch {
      fail();
    }
  }

  notify('ready');
  return {
    close() {
      closed = true;
      clearTimeout(timer);
      evidence.clear();
    },
    open(reference: Fields) {
      if (closed || pending) {
        return;
      }
      try {
        const input = String(reference.name ?? '').trim();
        preferred = input.startsWith('ucg:') ? parseLink(input, label) : reference;
        if (preferred.batch) {
          request({ op: 'activity', label });
          return;
        }
        const query = preferred.lookup ? record(preferred.lookup) : preferred;
        const name = String(query.name ?? '').trim();
        if (name) {
          request({ op: 'search', label, name, mode: query.mode ?? 'declarations' });
        }
      } catch {
        fail();
      }
    },
    activity() {
      if (pending) {
        return;
      }
      preferred = undefined;
      request({ op: 'activity', label });
    },
    select(id: number) {
      request({ op: 'preview', generation: view.generation, id });
    },
    review() {
      if (view.reference) {
        request({ op: 'reference', generation: view.generation, id: view.selected });
      }
    },
    receive(message: Fields) {
      if (closed || !pending || message.id !== sequence) {
        return;
      }
      const command = pending;
      pending = undefined;
      clearTimeout(timer);
      try {
        const data = record(message.data);
        evidence.response(command, data);
        if (data.error) {
          fail();
          return;
        }
        if (command.op === 'activity') {
          const events = (data.events as unknown[]).map(record);
          const visible = preferred?.batch ? events.filter((entry) =>
            entry.batch === preferred?.batch && String(entry.id) === preferred?.id) : events;
          if (preferred?.batch && visible.length !== 1) {
            fail();
            return;
          }
          view = { rows: [], count: 0, events: visible };
        } else if (command.op === 'search') {
          view = {
            rows: (data.rows as unknown[]).map(record),
            count: Number(data.count),
            graph: data.graph ? record(data.graph) : undefined,
            generation: Number(data.generation),
            lookup: { name: command.name, mode: command.mode },
            status: String(record(data.status).kind),
          };
          if (preferred?.hash) {
            const matches = view.rows.filter((row) => row.hash === preferred?.hash && !row.stale &&
              row.line === Number(preferred?.line) && row.column === Number(preferred?.column) &&
              (!preferred?.path || (row.origin === preferred.origin && row.kind === preferred.kind &&
                row.name === preferred.name && String(row.path).endsWith('/' + preferred.path) &&
                (!preferred.configuration || (row.clang as Fields)?.configuration === preferred.configuration))));
            if (matches.length !== 1) {
              fail();
              return;
            }
            request({ op: 'preview', generation: view.generation, id: view.rows.indexOf(matches[0]) });
            return;
          }
        } else if (command.op === 'preview') {
          const reference = data.reference ? { ...record(data.reference), lookup: view.lookup } : undefined;
          if (reference) {
            evidence.accept({ type: 'selected', reference });
          }
          view = { ...view, selected: Number(command.id), source: String(data.source), reference };
        } else if (command.op === 'reference') {
          share(evidence.accept({ type: 'share', reference: view.reference }));
        }
        update({ ...view });
        notify('ready');
      } catch {
        fail();
      }
    },
  };
}
