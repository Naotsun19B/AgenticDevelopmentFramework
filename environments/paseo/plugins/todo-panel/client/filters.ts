import type { Board, ProjectTag, Todo } from '../shared/vendored-modules/todo/model';

/** Empty values allow every task in the current tab. */
export const EMPTY_FILTERS = { text: '', project: '', category: '', due: '' };

/** Keep legacy labels distinct from live project IDs. */
function projectKey(tag: ProjectTag | string): string {
  return (typeof tag === 'string' ? 'legacy:' + tag : 'id:' + tag.id);
}

/** Match the calendar day shown on the card, including near local midnight. */
function dueDay(timestamp: number | null): string {
  if (timestamp === null) {
    return 'No due date';
  }

  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Derive options from both tabs so changing a task's status keeps its filters available. */
export function filterBoard(
  board: Readonly<Board>,
  names: ReadonlyMap<string, string>,
  filters: Readonly<typeof EMPTY_FILTERS>,
  isDone: boolean,
): {
  items: Todo[];
  projects: Map<string, string>;
  categories: Map<string, string>;
  dates: Map<string, string>;
} {
  const projects = new Map<string, string>();
  const categories = new Map(board.categories.map(({ id, name }) => [id, '#' + name]));
  const days = new Set<string>();
  const needle = filters.text.trim().toLowerCase();
  const items = board.items.filter((item) => {
    const day = dueDay(item.due);
    days.add(day);
    const projectNames = item.projects.map((tag) => {
      const key = projectKey(tag);
      const name = (typeof tag === 'string' ? tag : names.get(tag.id) ?? tag.name);
      if (!projects.has(key)) {
        projects.set(key, name);
      }
      return name;
    });

    if (
      item.isDone !== isDone ||
      (filters.project && !item.projects.some((tag) => projectKey(tag) === filters.project)) ||
      (filters.category && !item.categories.includes(filters.category)) ||
      (filters.due && day !== filters.due)
    ) {
      return false;
    }

    const labels = board.categories.filter(({ id }) => item.categories.includes(id));
    const searchable = [
      item.text,
      ...projectNames,
      ...labels.map(({ id }) => categories.get(id)),
    ];
    return searchable.join(' ').toLowerCase().includes(needle);
  });

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of projects.values()) {
    if (seen.has(name)) {
      duplicates.add(name);
    }
    seen.add(name);
  }

  for (const [key, name] of projects) {
    if (duplicates.has(name)) {
      projects.set(key, name + ' · ' + key);
    }
  }

  const dates = new Map([...days].sort().map((day) => [day, day]));
  return { items, projects, categories, dates };
}
