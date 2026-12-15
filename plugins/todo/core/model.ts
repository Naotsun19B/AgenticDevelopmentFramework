/** Renaming a category preserves its identity. */
export type Category = {
  /** Optional RGB value. Uncolored categories follow the frontend theme. */
  color?: string;

  /** Stable identifier. */
  id: string;

  /** Display name. */
  name: string;
};

/** Only newly attached files transfer content. */
export type Upload = {
  /** Display name. */
  name: string;

  /** Base64 file bytes. */
  data: string;
};

/** Absolute paths survive a destination change. */
export type Attachment = {
  /** Display name. */
  name: string;

  /** Absolute host path. */
  path: string;

  /** Whether the host owns a copy. */
  isCopy: boolean;
};

/** Keep the original label when a project is removed from its host. */
export type ProjectTag = {
  /** Fallback color for a disconnected project. */
  color?: string;

  /** Stable project identity within this board's host. */
  id: string;

  /** Display name at the time of assignment. */
  name: string;
};

/** Legacy free-text labels have no identity and must never bind to a same-named project. */
export function resolveProject(
  tag: ProjectTag | string,
  names: ReadonlyMap<string, string>,
): { name: string; isDisconnected: boolean } {
  if (typeof tag === 'string') {
    return { name: tag, isDisconnected: true };
  }
  return { name: names.get(tag.id) ?? tag.name, isDisconnected: !names.has(tag.id) };
}

/** Client input. */
export type Draft = {
  /** Task description. */
  text: string;

  /** Project labels. */
  projects: (ProjectTag | string)[];

  /** Category list or selected IDs. */
  categories: string[];

  /** Deadline in epoch milliseconds. */
  due: number | null;

  /** Notification time in epoch milliseconds. */
  reminder: number | null;

  /** Existing daemon paths. */
  links: string[];

  /** Client files. */
  uploads: Upload[];
};

/** Stored task. */
export type Todo = Omit<Draft, 'links' | 'uploads'> & {
  /** Stable identifier. */
  id: string;

  /** Copies and references. */
  files: Attachment[];

  /** Completion state. */
  isDone: boolean;

  /** Delivery acknowledged. */
  isNotified: boolean;

  /** Delivery lease expiry. */
  claimedUntil: number;
};

/** One shared list per host. */
export type Board = {
  /** Destination for new uploads. */
  folder: string;

  /** Category list or selected IDs. */
  categories: Category[];

  /** Tasks in creation order, newest first. */
  items: Todo[];
};

/** Operations are applied to the latest snapshot. */
type Command<TKind extends string> = {
  /** Requested operation. */
  kind: TKind;
};

/** Host-independent commands. */
export type Action =
  | Command<'read'>
  | (Command<'add'> & Draft)
  | (Command<'edit'> & Draft & Pick<Todo, 'id'> & {
      /** Paths of existing copies to keep on this task. */
      retainedCopies: string[];
    })
  | (Command<'folder'> & Pick<Board, 'folder'>)
  | (Command<'done'> & Pick<Todo, 'id' | 'isDone'>)
  | (Command<'category'> & Partial<Pick<Category, 'id'>> & Pick<Category, 'name' | 'color'>)
  | (Command<'removeCategory' | 'delete'> & Pick<Category, 'id'>);

/** Reject invalid dates and nonexistent wall times on the user's device. */
export function localDeadline(value: string): number | null {
  if (!value.trim()) {
    return null;
  }

  const parts = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)$/.exec(value.trim());
  if (parts) {
    const [year, month, day, hour, minute] = parts.slice(1).map(Number);
    const date = new Date(year, month - 1, day, hour, minute);
    if (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day &&
      date.getHours() === hour &&
      date.getMinutes() === minute
    ) {
      return date.getTime();
    }
  }
  throw new Error('Use a valid local deadline (YYYY-MM-DD HH:mm).');
}
