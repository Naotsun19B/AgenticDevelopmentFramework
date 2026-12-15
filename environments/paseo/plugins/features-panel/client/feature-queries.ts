import type {
  AttentionItem,
  Feature,
  FeaturesSnapshot,
  ItemState,
  WorkOrderId,
  WorkOrderEntry,
  WorkOrderStep,
} from '../shared/feature-model';
import type { Tone } from './panel-styles';

/** The review reason determines presentation only. */
export type AttentionReason = AttentionItem['reason'];

/** A review item with its presentation tone. */
export type AttentionRow = AttentionItem & { tone: Tone };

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

/** Apply the local theme to the core's review queue. */
export function attentionRows(features: readonly Feature[]): AttentionRow[] {
  return features.flatMap((feature) => feature.attention.map((item): AttentionRow => ({
    ...item,
    tone: (item.reason === 'fail' ? 'danger' : 'warning'),
  })));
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
