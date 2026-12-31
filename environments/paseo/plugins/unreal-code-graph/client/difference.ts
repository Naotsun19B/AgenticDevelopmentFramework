import type { Fields } from '../shared/protocol';

/** How one row of the comparison was classified. */
export type DifferenceKind = 'added' | 'not_found_on_right' | 'candidates' | 'common';

/** One shared row. A missing side leaves a gap in that graph. */
export type DifferenceRow = { kind: DifferenceKind; left?: Fields; right?: Fields };

/** Rows of each column, from callers to callees. */
export type DifferenceColumns = Record<'incoming' | 'focus' | 'outgoing', DifferenceRow[]>;

/** Bound the number of native views that one column creates. */
const ROW_LIMIT = 60;

function itemsOf(section: Fields, kind: DifferenceKind): Fields[] {
  return (section[kind] as Fields).items as Fields[];
}

/** Candidates of one spelling share rows by position only, which is not a match. */
function candidateRows(items: readonly Fields[]): DifferenceRow[] {
  const names = new Map<unknown, { left: Fields[]; right: Fields[] }>();
  for (const item of items) {
    const sides = names.get(item.name) ?? { left: [], right: [] };
    sides[(item.side === 'left' ? 'left' : 'right')].push(item);
    names.set(item.name, sides);
  }
  const rows = [...names.values()].flatMap(({ left, right }) =>
    Array.from({ length: Math.max(left.length, right.length) }, (_, index): DifferenceRow =>
      ({ kind: 'candidates', left: left[index], right: right[index] })));
  return [...rows.filter((row) => !row.left || !row.right), ...rows.filter((row) => row.left && row.right)];
}

/** Put changes first so that they stay next to the symbol in a long list. */
function rowsOf(section: Fields, prefix = ''): DifferenceRow[] {
  const items = (kind: DifferenceKind) => itemsOf(section, kind).filter((item) => String(item.name).startsWith(prefix));
  return [
    ...items('not_found_on_right').map((left): DifferenceRow => ({ kind: 'not_found_on_right', left })),
    ...items('added').map((right): DifferenceRow => ({ kind: 'added', right })),
    ...candidateRows(items('candidates')),
    // Older UCG versions omit before_line. Leave it out instead of showing the line of the other side.
    ...items('common').map((right): DifferenceRow =>
      ({ kind: 'common', left: { ...right, path: right.before_path ?? right.path, line: right.before_line }, right })),
  ];
}

/** Lay out both graphs on one row order. Bases lead into a type and derived types lead out. */
export function differenceColumns(report: Fields, showsCommon: boolean): { columns: DifferenceColumns; omitted: number } {
  const related = report.related as Fields;
  const all: DifferenceColumns = {
    incoming: [...rowsOf(report.callers as Fields), ...rowsOf(related, 'base: ')],
    focus: rowsOf(report.symbol as Fields),
    outgoing: [...rowsOf(report.callees as Fields), ...rowsOf(related, 'derived: ')],
  };
  // The daemon already shortened long groups, but it always reports their full size.
  let omitted = ['symbol', 'callers', 'callees', 'related'].flatMap((name) =>
    Object.entries(report[name] as Fields).filter(([kind]) => showsCommon || name === 'symbol' || kind !== 'common')
      .map(([, group]) => group as Fields)
  ).reduce((total, group) => (Array.isArray(group?.items) ? total + Number(group.count) - group.items.length : total), 0);
  const limit = (rows: DifferenceRow[], isFocus = false): DifferenceRow[] => {
    const visible = rows.filter((row) => showsCommon || isFocus || row.kind !== 'common');
    omitted += Math.max(0, visible.length - ROW_LIMIT);
    return visible.slice(0, ROW_LIMIT);
  };
  const columns = { incoming: limit(all.incoming), focus: limit(all.focus, true), outgoing: limit(all.outgoing) };
  return { columns, omitted };
}

/** Name to compare next when a neighbor is chosen. */
export function neighborName(name: string): string {
  return name.replace(/^(?:base|derived): /, '');
}
