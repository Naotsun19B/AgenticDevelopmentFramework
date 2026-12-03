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

/** Why a row of the attention view waits for a person. */
export type AttentionReason = 'held' | 'fail' | 'manual';

/** One row of the attention view: something waiting for a person. */
export interface AttentionRow {
  /** The feature it belongs to. */
  feature: string;

  /** Why it waits: on hold, failing, or waiting for a check by hand. */
  reason: AttentionReason;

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
            reason: 'held',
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
            reason: item.state,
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

/** Where a feature stands among the phases of its Tasks.md. */
export type PhaseProgress = (
  { kind: 'phase'; current: number; total: number } |
  { kind: 'allDone'; total: number }
);

/**
 * The phase a feature is on, worked out the way the parser writes its stage text
 * ("Phase 3 / 11"), so the panel can word it in the app's language. Null when the
 * parser writes none: a Direct feature, whose Notes.md has a single section, or a
 * feature without a parsed checklist. Measured against the items still in scope, so
 * a phase whose remainder is all out of scope does not stay the current one.
 */
export function phaseProgressOf(feature: Feature): PhaseProgress | null {
  const tasks = feature.tasks;
  if (
    feature.route === 'direct' ||
    !tasks.present ||
    tasks.kind !== 'checklist' ||
    tasks.groups.length === 0
  ) {
    return null;
  }

  const pending = tasks.groups.findIndex((group) => group.done < group.inScope);
  return (
    pending === -1 ?
    { kind: 'allDone', total: tasks.groups.length } :
    { kind: 'phase', current: pending + 1, total: tasks.groups.length }
  );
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
