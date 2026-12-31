import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { locationOf, query, snapshot } from '../shared/history';
import { record, type Fields } from '../shared/protocol';

/** One writer per plugin host. Never persist source excerpts, process ids or client-supplied snapshots. */
export function sharedHistory() {
  const root = join(process.env.ADF_HOME || join(homedir(), '.adf'), 'state', 'unreal-code-graph');
  const listeners = new Map<string, Set<(state: Fields, sender: string) => void>>();

  return function subscribe(id: string, label: string, owner: string, notify: (state: Fields) => void) {
    if (!/^[a-f0-9]{64}$/.test(id)) {
      throw new Error('invalid');
    }

    const path = join(root, id + '.json');
    const members = listeners.get(id) ?? new Set();
    let lookup: Fields | undefined;
    let rows: Fields[] = [];
    let closed = false;
    function receive(state: Fields, sender: string): void {
      notify({ type: 'history', ...state, remote: sender !== owner });
    }

    function read() {
      return snapshot(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { items: [] }, label);
    }

    function save(state: Fields, moved: boolean): void {
      mkdirSync(root, { recursive: true });
      const temp = path + '.' + randomUUID();
      try {
        writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
        renameSync(temp, path);
      } finally {
        if (existsSync(temp)) {
          unlinkSync(temp);
        }
      }

      for (const member of members) {
        member({ ...state, moved }, owner);
      }
    }

    members.add(receive);
    listeners.set(id, members);
    try {
      receive({ ...read(), initial: true, saved: existsSync(path) }, owner);
    } catch {
      notify({ type: 'history', unavailable: true });
    }

    return {
      close(): void {
        closed = true;
        members.delete(receive);
        if (!members.size && listeners.get(id) === members) {
          listeners.delete(id);
        }
      },
      clear(): boolean {
        if (closed) {
          return false;
        }

        try {
          save({ items: [], cleared: true }, false);
          return true;
        } catch {
          notify({ type: 'history', unavailable: true });
          return false;
        }
      },
      observe(command: Fields, result: Fields, replay: boolean): void {
        if (closed || result.error) {
          return;
        }

        try {
          if (command.op === 'search') {
            rows = (Array.isArray(result.rows) ? result.rows.map(record) : []);
            lookup = query({ ...command, label }, label);
          }

          if (replay || !lookup || (command.op !== 'search' && command.op !== 'preview')) {
            return;
          }

          const state = read();
          const moved = command.op === 'preview';
          if (moved && !result.reference) {
            return;
          }

          const current = lookup;
          const rest = state.items.filter((item) => item.name !== current.name || item.mode !== current.mode);
          const link = rows[Number(command.id)]?.link;
          const position = (
            moved ?
            { ...locationOf({ ...record(result.reference), link }), lookup, label } :
            state.position
          );
          save({ items: [lookup, ...rest.slice(0, 29)], position }, moved);
        } catch {
          notify({ type: 'history', unavailable: true });
        }
      },
    };
  };
}
