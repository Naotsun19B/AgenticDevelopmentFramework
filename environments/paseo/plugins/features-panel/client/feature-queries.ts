import type {
  ChecklistSection,
  Feature,
  FeaturesSnapshot,
  ItemState,
  SkillBadge,
  WorkOrderId,
  WorkOrderEntry,
  WorkOrderStep,
} from '../shared/feature-model';
import type { Tone } from './panel-styles';

/** One row of the attention view: something waiting for a person. */
export interface AttentionRow {
  /** The feature it belongs to. */
  feature: string;

  /** Why it waits, such as "✗ Fail". */
  reason: string;

  /** The tone of the reason. */
  tone: Tone;

  /** The item's ID. */
  identifier: string | null;

  /** The item's text. */
  text: string;

  /** The item's body as Markdown. */
  detail: string;

  /** The document that holds it. */
  file: string;

  /** The zero-based line of the item in that document. */
  line: number;

  /** A folding key unique across the panel. */
  key: string;
}

/** The mark drawn before a checklist item. */
export const ITEM_MARKS: Readonly<Record<ItemState, string>> = {
  todo: '☐',
  done: '✔',
  held: '⏸',
  skipped: '⊘',
  fail: '✗',
  manual: '👤',
  unknown: '·',
};

/**
 * Progress in percent, measured against the items still in scope: an item ruled
 * out of scope is a settled decision, not outstanding work, and its checkbox stays
 * unticked because it was never done. Counted, it would hold the ratio one short
 * of full for good.
 */
export function progressPercent(section: Pick<ChecklistSection, 'done' | 'inScope' | 'total'>): number {
  if (section.inScope > 0) {
    return Math.round((section.done / section.inScope) * 100);
  }
  return (section.total > 0 ? 100 : 0);
}

/** The slash command a skill badge stands for, with the argument the skill expects. */
export function commandForBadge(badge: SkillBadge, feature: Feature, directory: string): string {
  const argument = (badge.target === 'dir' ? `"${feature.dir}"` : `"${directory}" ${feature.name}`);
  return `/workflow:${badge.skill} ${argument}`;
}

/**
 * Everything waiting for a person: held decisions, and failing, manual or held
 * checklist items. Out-of-scope items are left out on purpose: that is a call the
 * person already made, and listing it again would keep asking about settled work.
 */
export function attentionRows(features: readonly Feature[]): AttentionRow[] {
  const rows: AttentionRow[] = [];
  for (const feature of features) {
    if (feature.decisions.present) {
      for (const entry of feature.decisions.entries) {
        if (entry.held) {
          rows.push({
            feature: feature.name,
            reason: '⏸ On hold',
            tone: 'warning',
            identifier: entry.id,
            text: entry.title,
            detail: entry.detail ?? '',
            file: feature.decisions.file,
            line: entry.line,
            key: `${feature.dir}|decisions|${entry.line}`,
          });
        }
      }
    }

    for (const sectionKey of ['tasks', 'checks'] as const) {
      const section = feature[sectionKey];
      if (!section.present || section.kind !== 'checklist') {
        continue;
      }
      for (const group of section.groups) {
        for (const item of group.items) {
          if (item.state !== 'fail' && item.state !== 'manual' && item.state !== 'held') {
            continue;
          }
          rows.push({
            feature: feature.name,
            reason: (item.state === 'fail' ? '✗ Fail' : (item.state === 'manual' ? '👤 Manual check' : '⏸ On hold')),
            tone: (item.state === 'fail' ? 'danger' : 'warning'),
            identifier: item.id ?? null,
            text: item.text,
            detail: item.detail ?? '',
            file: section.file,
            line: item.line,
            key: `${feature.dir}|${sectionKey}|${item.line}`,
          });
        }
      }
    }
  }
  return rows;
}

/** How many open IDs the work order has not placed yet. */
export function unplacedCount(snapshot: FeaturesSnapshot): number {
  return (snapshot.workOrder.present ? (snapshot.workOrder.unplaced ?? []).length : 0);
}

/** A work order line's text; a line written as bare IDs borrows an open ID's registry title. */
export function workOrderText(entry: WorkOrderStep | WorkOrderEntry): string {
  if (entry.text) {
    return entry.text;
  }
  const titled = entry.ids.find((workOrderId: WorkOrderId) => workOrderId.title);
  return titled?.title ?? '';
}

/** Two digits, for dates written by hand: Intl is not on every client. */
function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** "MM/DD" of an epoch time. */
export function formatMonthDay(epochMs: number): string {
  const date = new Date(epochMs);
  return `${twoDigits(date.getMonth() + 1)}/${twoDigits(date.getDate())}`;
}

/** "YYYY/MM/DD HH:mm" of an epoch time. */
export function formatDateTime(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getFullYear()}/${formatMonthDay(epochMs)} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}
