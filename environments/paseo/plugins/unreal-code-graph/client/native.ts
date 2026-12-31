import type { Fields } from '../shared/protocol';
import { record, requestLine } from '../shared/protocol';
import { parseLink } from './links';
import type { historyFor } from './history';
import { selection } from './reference';

export type MobileView = {
  rows: Fields[];
  count: number;
  graph?: Fields;
  selected?: number;
  focus?: number;
  source?: string;
  reference?: Fields;
  lookup?: Fields;
  generation?: number;
  status?: string;
  pending?: boolean;
  events?: Fields[];
};

/** Use only the existing fixed-label protocol. Never evaluate the panel HTML on native. */
export function nativeBridge(
  label: string,
  engine: string | undefined,
  send: (line: string) => Promise<boolean>,
  share: (reference: Fields | null) => void,
  update: (view: MobileView) => void,
  notify: (message: 'ready' | 'offline' | 'reselect') => void,
  history?: ReturnType<typeof historyFor>,
) {
  const evidence = selection(label, engine);
  let view: MobileView = { rows: [], count: 0 };
  let preferred: Fields | undefined;
  let sequence = 0;
  let pending: Fields | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let shouldShare = false;
  let restoring = false;

  function fail(): void {
    if (!closed) {
      clearTimeout(timer);
      pending = undefined;
      evidence.clear();
      shouldShare = false;
      restoring = false;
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
      const wire = (restoring ? JSON.stringify({ ...JSON.parse(line), replay: true }) : line);
      void send(wire).then((accepted) => {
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
    open(reference: Fields, replay = false) {
      if (closed || pending) {
        return;
      }
      try {
        restoring = replay;
        const input = String(reference.link ?? reference.name ?? '').trim();
        preferred = input.startsWith('ucg:') ? parseLink(input, label) : reference;
        if (preferred.batch) {
          request({ op: 'activity', label });
          return;
        }
        const query = preferred.lookup ? record(preferred.lookup) : preferred;
        const name = String(query.name ?? '').trim();
        if (name) {
          const link = (preferred.identity && input.startsWith('ucg:') ? input : undefined);
          request({ op: 'search', label, name, mode: query.mode ?? 'declarations', link });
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
    review(id = view.selected) {
      if (pending || id === undefined) {
        return;
      }
      if (id !== view.selected) {
        shouldShare = true;
        request({ op: 'preview', generation: view.generation, id });
      } else if (view.reference) {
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
          view = { ...view, events: visible };
        } else if (command.op === 'search') {
          history?.response(command, data);
          view = {
            events: view.events,
            rows: (data.rows as unknown[]).map(record),
            count: Number(data.count),
            graph: data.graph ? record(data.graph) : undefined,
            generation: Number(data.generation),
            lookup: { name: command.name, mode: command.mode },
            status: String(record(data.status).kind),
          };
          const resolution = record(data.status).reference;
          if (command.link && (resolution || preferred?.identity)) {
            // Only the engine can validate a role or follow a move. Keep ambiguous rows selectable.
            const result = record(resolution ?? {});
            const index = result.linked_match;
            view.status = String(result.resolution ?? 'not_found');
            if (
              (result.resolution === 'exact' || result.resolution === 'moved') &&
              typeof index === 'number' &&
              Number.isSafeInteger(index) &&
              index >= 0 &&
              index < view.count &&
              view.rows[index] &&
              !view.rows[index].stale
            ) {
              request({ op: 'preview', generation: view.generation, id: index });
              return;
            }
          } else if (preferred?.hash) {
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
          } else if (history && view.count) {
            request({ op: 'preview', generation: view.generation, id: Number(view.graph?.focus ?? 0) });
            return;
          }
        } else if (command.op === 'preview') {
          const id = Number(command.id);
          const link = view.rows[id]?.link;
          const reference = (data.reference ? {
            ...record(data.reference),
            lookup: view.lookup,
            ...(typeof link === 'string' ? { link } : {}),
          } : undefined);
          if (reference) {
            evidence.accept({ type: 'selected', reference });
            history?.select(reference);
          }
          view = { ...view, selected: id, focus: id < view.count ? id : view.focus, source: String(data.source), reference };
          if (shouldShare) {
            shouldShare = false;
            if (!reference) {
              fail();
              return;
            }
            request({ op: 'reference', generation: view.generation, id });
            return;
          }
        } else if (command.op === 'reference') {
          share(evidence.accept({ type: 'share', reference: view.reference }));
        }
        restoring = false;
        update({ ...view });
        notify('ready');
      } catch {
        fail();
      }
    },
  };
}
