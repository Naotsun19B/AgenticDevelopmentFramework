import { record, type Fields } from './protocol';

/** Only searchable operations for this registration can be replayed. */
export function query(value: unknown, label: string): Fields {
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

/** Only store identity fields used to revalidate a selection. */
export function locationOf(value: unknown): Fields {
  const { name, kind, origin, path, line, column, hash, configuration } = record(value);
  if (
    ![name, kind, origin, path, hash].every((item) => typeof item === 'string' && item.length <= 4096) ||
    !Number.isSafeInteger(line) || !Number.isSafeInteger(column) ||
    (configuration != null && typeof configuration !== 'string')
  ) {
    throw new Error('invalid');
  }
  const link = record(value).link;
  const position = { name, kind, origin, path, line, column, hash, configuration };
  return (
    typeof link === 'string' && link.startsWith('ucg://v1/symbol?') && link.length <= 8192 ?
    { ...position, link } :
    position
  );
}

/** Normalize a host snapshot without carrying any raw process response. */
export function snapshot(input: unknown, label: string) {
  const data = record(input);
  if (!Array.isArray(data.items)) {
    throw new Error('invalid');
  }

  const items = data.items.slice(0, 30).map((item) => query(item, label));
  const position = (data.position ? record(data.position) : undefined);
  const last: Fields | undefined = (position ? { ...locationOf(position), lookup: query(position.lookup, label), label } : undefined);
  return { items, position: last };
}

/** Reduce a member expression to the symbol indexed by UCG. */
export function symbolName(name: string): string {
  return name.trim().split(/::|->|\./).pop() || name;
}
