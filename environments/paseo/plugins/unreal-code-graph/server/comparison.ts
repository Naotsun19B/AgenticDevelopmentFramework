import { z } from 'zod';

import { canonical, labelsOf, run, type Binding, type IndexLabel } from './targets';

const TIMEOUT = 60000;
const GROUP_LIMIT = 200;

const ITEM = z.object({
  name: z.string(),
  path: z.string().nullish(),
  line: z.number().nullish(),
  parameters: z.string().nullish(),
  qualifiers: z.string().nullish(),
  side: z.enum(['left', 'right']).optional(),
  before_path: z.string().nullish(),
  before_line: z.number().nullish(),
  path_changed: z.boolean().optional(),
});
// Report the full count, but bound what a phone has to receive and draw.
const ITEMS = z.array(ITEM).transform((items) => ({ count: items.length, items: items.slice(0, GROUP_LIMIT) }));
const GROUPS = z.object({ added: ITEMS, not_found_on_right: ITEMS, common: ITEMS, candidates: ITEMS });
const SIDE = z.object({ label: z.string(), mode: z.string(), fallback: z.boolean(), truncated: z.boolean() });
const REPORT = z.object({
  name: z.string(),
  left: SIDE,
  right: SIDE,
  mode_mismatch: z.boolean(),
  symbol: GROUPS.extend({ status: z.string(), path_changed: z.boolean() }),
  callers: GROUPS,
  callees: GROUPS,
  related: GROUPS,
});

function isSameRoot(left: string, right: string): boolean {
  try {
    return canonical(left) === canonical(right);
  } catch {
    // A label whose folder is gone cannot be shown to belong to this worktree.
    return false;
  }
}

/**
 * Labels of the same DB that index only the roots this binding already exposes, frozen ones first.
 * Another project's label in a shared DB, or an engine that was not approved, is never offered.
 */
export function comparableLabels(rows: readonly IndexLabel[], target: Binding): string[] {
  const isExposed = (row: IndexLabel): boolean => {
    if (!isSameRoot(row.root, target.root)) {
      return false;
    }

    if (row.engine === null) {
      return true;
    }
    const engine = rows.find((item) => item.label === row.engine);
    return Boolean(engine && target.engine && isSameRoot(engine.root, target.engine.root));
  };
  const current = rows.find((row) => row.label === target.label);
  if (!current || !isExposed(current)) {
    throw new Error('mismatch');
  }

  return rows
    .filter((row) => row !== current && isExposed(row))
    .sort((left, right) => Number(right.frozen ?? false) - Number(left.frozen ?? false) || left.label.localeCompare(right.label))
    .map((row) => row.label);
}

/** Read the labels again each time: a snapshot may have been frozen since the panel opened. */
export async function baselines(target: Binding, signal: AbortSignal): Promise<string[]> {
  return comparableLabels(await labelsOf(target, signal), target);
}

/** Run the read-only comparison, with the baseline on the left and this binding's label on the right. */
export async function compare(
  target: Binding,
  baseline: string,
  name: string,
  signal: AbortSignal,
): Promise<z.infer<typeof REPORT>> {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]);
  if (!(await baselines(target, limited)).includes(baseline)) {
    throw new Error('mismatch');
  }

  // Everything after "--" is a value, so a name starting with a dash cannot become an option.
  return REPORT.parse(await run(target, ['graph-diff', '--', baseline, target.label, name], limited));
}
