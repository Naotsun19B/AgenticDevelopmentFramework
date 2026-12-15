import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';

import type { Action, Attachment, Board, Draft, Todo } from './model';

/** Never resolve input against a plugin's working directory. */
function absolute(value: string): string {
  const path = value.trim();
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|\\\\)/i.test(path))) {
    throw new Error('Use an absolute path on the daemon.');
  }
  return normalize(path);
}

/** Browse the host's folders without transferring file contents. */
export function folders(path: string): string[] {
  const root = absolute(path.trim() || homedir());
  const children = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .sort();
  return [root, dirname(root), ...children];
}

/** Reject stale selections from other windows. */
function findRow<TRow extends Pick<Todo, 'id'>>(rows: readonly TRow[], id: string): TRow {
  const row = rows.find((entry) => entry.id === id);
  if (!row) {
    throw new Error('This entry no longer exists.');
  }
  return row;
}

/** Keep arbitrary style values out of stored tags. */
function checkedColor(value?: string): string | undefined {
  if (value !== undefined && !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error('Expected a six-digit RGB color.');
  }
  return value;
}

/** Only successful exclusive writes are eligible for rollback. */
function buildItem(state: Board, input: Draft, copies: string[], original?: Todo): Todo {
  const { due, reminder } = input;
  const text = input.text.trim();
  if (!text || (due !== null && !Number.isFinite(new Date(due).getTime()))) {
    throw new Error('Check the task and deadline.');
  }
  if (reminder !== null && (due === null || !Number.isSafeInteger(reminder) || reminder > due)) {
    throw new Error('A reminder needs a deadline.');
  }

  const categories = [...new Set(input.categories)];
  categories.forEach((id) => findRow(state.categories, id));
  const uniqueProjects = new Map<string, Draft['projects'][number]>();
  for (const tag of input.projects) {
    if (typeof tag === 'string') {
      if (tag.trim()) {
        uniqueProjects.set('label:' + tag.trim(), tag.trim());
      }
    } else {
      if (!tag.id.trim() || !tag.name.trim()) {
        throw new Error('Missing project ID or name.');
      }
      const color = checkedColor(tag.color);
      uniqueProjects.set('id:' + tag.id, { id: tag.id, name: tag.name, ...(color && { color }) });
    }
  }
  const projects = [...uniqueProjects.values()];
  const files: Attachment[] = input.links.map((value) => {
    const path = absolute(value);
    const isExisting = original?.files.some((file) => !file.isCopy && file.path === path);
    if (!isExisting && !statSync(path).isFile()) {
      throw new Error('Link to a file on the daemon.');
    }
    return { path, name: basename(path), isCopy: false };
  });

  for (const { name, data } of input.uploads) {
    if (!name || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) || !/^[\da-z+/]*={0,2}$/i.test(data) || data.length % 4) {
      throw new Error('Invalid attachment name or content.');
    }
    mkdirSync(state.folder, { recursive: true });
    const path = join(state.folder, randomUUID() + '-' + name);
    writeFileSync(path, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 });
    copies.push(path);
    files.push({ path, name, isCopy: true });
  }

  return {
    id: original?.id ?? randomUUID(), text, categories, projects, files, due, reminder,
    isDone: original?.isDone ?? false,
    isNotified: (original?.reminder === reminder && original.due === due ? original.isNotified : false),
    claimedUntil: (original?.reminder === reminder && original.due === due ? original.claimedUntil : 0),
  };
}

/** Category removal unassigns the tag and preserves tasks. */
function applyAction(state: Board, command: Action, copies: string[]): void {
  switch (command.kind) {
    case 'read':
      return;
    case 'folder':
      state.folder = absolute(command.folder);
      mkdirSync(state.folder, { recursive: true });
      return;
    case 'category': {
      const name = command.name.trim();
      const isDuplicate = state.categories.some((row) => (
        row.id !== command.id && row.name.toLowerCase() === name.toLowerCase()
      ));
      if (!name || isDuplicate) {
        throw new Error('Choose a non-empty, unique category name.');
      }
      const color = checkedColor(command.color);
      if (command.id === undefined) {
        state.categories.push({ id: randomUUID(), name, ...(color && { color }) });
      } else {
        const row = findRow(state.categories, command.id);
        row.name = name;
        if (color) {
          row.color = color;
        }
      }
      return;
    }
    case 'removeCategory':
      state.categories = state.categories.filter((row) => row.id !== command.id);
      for (const item of state.items) {
        item.categories = item.categories.filter((id) => id !== command.id);
      }
      return;
    case 'done':
      findRow(state.items, command.id).isDone = command.isDone;
      return;
    case 'delete':
      state.items = state.items.filter((row) => row.id !== command.id);
      return;
    case 'add':
      state.items.unshift(buildItem(state, command, copies));
      return;
    case 'edit': {
      const original = findRow(state.items, command.id);
      const updated = buildItem(state, command, copies, original);
      const retained = original.files.filter((file) => file.isCopy && command.retainedCopies.includes(file.path));
      updated.files.splice(command.links.length, 0, ...retained);
      Object.assign(original, updated);
      return;
    }
  }
}

/** API consumed by each frontend and its notification adapter. */
export interface TodoStore {
  /** Read or modify the board. */
  dispatch(command: Action): Board;

  /** Deliver outstanding reminders, including those missed during downtime. */
  remind(send: (item: Todo) => Promise<boolean>, now?: number): Promise<void>;
}

/** Use an isolated data root for each account or test. */
export function createStore(home = process.env.ADF_HOME || join(homedir(), '.adf')): TodoStore {
  const directory = join(home, 'state', 'todo');
  const file = join(directory, 'board.json');
  const config = join(home, 'config', 'todo.json');
  const lock = file + '.lock';

  function settings(): Record<string, unknown> {
    return (existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {});
  }

  function read(): Board {
    const destination = settings().folder;
    const folder = (typeof destination === 'string' ? absolute(destination) : join(directory, 'attachments'));
    if (!existsSync(file)) {
      return { folder, categories: [], items: [] };
    }
    const state: Omit<Board, 'folder'> = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(state.items) || !Array.isArray(state.categories)) {
      throw new Error('Invalid TODO board.');
    }
    return { ...state, folder };
  }

  // Hosts run independently. Publish complete snapshots by rename.
  function change(update: (state: Board, copies: string[]) => void, target = file): Board {
    mkdirSync(directory, { recursive: true });
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    const copies: string[] = [];
    const temporary = target + '.' + randomUUID();
    try {
      const state = read();
      update(state, copies);
      const { folder, ...records } = state;
      const content = (target === config ? { ...settings(), folder } : records);
      writeFileSync(temporary, JSON.stringify(content), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, target);
      return state;
    } catch (error) {
      for (const path of copies) {
        unlinkSync(path);
      }
      throw error;
    } finally {
      unlinkSync(lock);
      if (existsSync(temporary)) {
        unlinkSync(temporary);
      }
    }
  }

  function dispatch(command: Action): Board {
    if (command.kind === 'read') {
      return read();
    }
    const target = (command.kind === 'folder' ? config : file);
    return change((state, copies) => applyAction(state, command, copies), target);
  }

  // Claim before asynchronous delivery. An interrupted delivery becomes eligible again.
  async function remind(send: (item: Todo) => Promise<boolean>, now = Date.now()): Promise<void> {
    const isDue = (item: Todo): boolean => (
      !item.isDone && !item.isNotified && item.reminder !== null && item.reminder <= now && item.claimedUntil <= now
    );
    for (const candidate of read().items.filter(isDue)) {
      let claimed: Todo | undefined;
      change((state) => {
        claimed = state.items.find((item) => item.id === candidate.id && isDue(item));
        if (claimed) {
          claimed.claimedUntil = now + 60000;
        }
      });
      if (!claimed) {
        continue;
      }

      const isSent = await send(claimed);
      change((state) => {
        const item = state.items.find((row) => row.id === candidate.id);
        if (item && item.claimedUntil === now + 60000) {
          item.isNotified = isSent;
          item.claimedUntil = 0;
        }
      });
      if (!isSent) {
        break;
      }
    }
  }

  return { dispatch, remind };
}
