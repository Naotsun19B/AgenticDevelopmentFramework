// Finding the `.ai-work` entries a question talks about. The workflow pack
// writes them in fixed shapes:
//   .ai-work/Knowledge/DecisionsTbd.md   "## D-140 <title>（P2）"
//   .ai-work/Knowledge/Backlog.md        "## B-001 <title>（P1）"
//   .ai-work/Features/<name>/Tasks.md    "- [ ] T-101: <text>"
//   .ai-work/Features/<name>/Checks.md   "- [x] C-405: <text>"
//   .ai-work/Features/<name>/Decisions.md "### DEC-012: <title>" + "- ステータス: 決定"
// File access goes through a DocumentReader, so this module reads no file itself
// and runs wherever its caller can read the project.

import type { QaReference, QaReferenceKind } from './types';

import { clipText } from './text-layout';

/** The project-relative folder every document lives under. */
export const AI_WORK_DIR = '.ai-work';

/** The undecided-items ledger. */
export const TBD_FILE = `${AI_WORK_DIR}/Knowledge/DecisionsTbd.md`;

/** The backlog ledger. */
export const BACKLOG_FILE = `${AI_WORK_DIR}/Knowledge/Backlog.md`;

/** The folder holding one folder per feature. */
export const FEATURES_DIR = `${AI_WORK_DIR}/Features`;

/** Candidate file names per feature document, current name first. */
const TASK_FILES = ['Tasks.md', 'tasks.md', 'ImplPlan.md', 'impl-plan.md', 'notes.md', 'Notes.md'] as const;
const CHECK_FILES = ['Checks.md', 'checks.md', 'TestPlan.md', 'test-plan.md', 'notes.md', 'Notes.md'] as const;
const DECISION_FILES = ['Decisions.md', 'decisions.md', 'notes.md', 'Notes.md'] as const;

/** At most this many references are kept per question. */
export const MAX_REFERENCES = 6;

/** At most this many detail lines are kept per reference. */
const MAX_DETAIL_LINES = 3;

/** An id: D-140, B-001, T-101, C-405 or DEC-012, not part of a longer token. */
const REFERENCE_ID = /(?<![A-Za-z0-9-])(DEC|D|B|T|C)-(\d{1,4})(?![0-9])/g;

/** What resolving needs from the file system, paths relative to the project root. */
export interface DocumentReader {
  /** The file's text, or undefined when it is missing or unreadable. */
  readText: (relativePath: string) => Promise<string | undefined>;

  /** The names of the directories directly under the folder; empty when missing. */
  listDirectories: (relativePath: string) => Promise<string[]>;

  /** The file's modification time in ms, 0 when missing. */
  modifiedMs: (relativePath: string) => Promise<number>;
}

/** One entry found inside a document. */
export interface FoundEntry {
  /** The title line, markdown stripped. */
  title: string;

  /** A few lines under it. */
  detail: string[];

  /** 1-based line of the entry. */
  line: number;
}

/** What resolving found. */
export interface ResolvedReferences {
  /** The entries, question mentions first. */
  references: QaReference[];

  /** The feature the question most likely belongs to. */
  feature?: string;
}

/** Removes inline markdown so a title reads as plain text. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\*([^*]*)\*/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim();
}

/** The ids `text` mentions, in order of first appearance. */
export function extractReferenceIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(REFERENCE_ID)) {
    const id = `${match[1]}-${match[2]}`;
    if (!ids.includes(id)) {
      ids.push(id);
    }
  }

  return ids;
}

/** Which document an id lives in. */
export function referenceKindOf(id: string): QaReferenceKind {
  if (id.startsWith('DEC-')) {
    return 'decision';
  }

  switch (id[0]) {
    case 'D':
      return 'tbd';
    case 'B':
      return 'backlog';
    case 'T':
      return 'task';
    default:
      return 'check';
  }
}

/** Escapes a string for use inside a regular expression. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The non-empty body lines after `startIndex`, until `isEnd` says the entry ended. */
function detailLines(lines: readonly string[], startIndex: number, isEnd: (line: string) => boolean): string[] {
  const detail: string[] = [];
  for (let index = startIndex; index < lines.length && detail.length < MAX_DETAIL_LINES; index++) {
    const line = lines[index] ?? '';
    if (isEnd(line)) {
      break;
    }

    const text = stripMarkdown(line.replace(/^\s*(?:[-*>]\s*)+/, ''));
    if (text !== '') {
      detail.push(clipText(text, 160));
    }
  }

  return detail;
}

/** Finds "## <id> <title>" in a ledger (DecisionsTbd.md, Backlog.md). */
export function findLedgerEntry(text: string, id: string): FoundEntry | undefined {
  const lines = text.split(/\r?\n/);
  const heading = new RegExp(`^##\\s+${escapeRegExp(id)}\\b\\s*(.*)$`);
  const index = lines.findIndex((line) => heading.test(line));
  if (index < 0) {
    return undefined;
  }

  const title = stripMarkdown((heading.exec(lines[index] ?? '')?.[1]) ?? '');

  return {
    title: clipText(title, 200),
    detail: detailLines(lines, index + 1, (line) => /^#{1,2}\s/.test(line)),
    line: index + 1,
  };
}

/** Finds "- [ ] <id>: <text>" in a checklist (Tasks.md, Checks.md). */
export function findChecklistItem(text: string, id: string): FoundEntry | undefined {
  const lines = text.split(/\r?\n/);
  const item = new RegExp(`^(\\s*)- \\[([ xX])\\]\\s*(?:\\*\\*)?${escapeRegExp(id)}(?:\\*\\*)?\\s*[:：]\\s*(.*)$`);
  const index = lines.findIndex((line) => item.test(line));
  if (index < 0) {
    return undefined;
  }

  const match = item.exec(lines[index] ?? '');
  const indent = (match?.[1] ?? '').length;
  const isDone = (match?.[2] ?? ' ').toLowerCase() === 'x';
  // The item's own notes are the lines indented deeper than its checkbox.
  const notes = detailLines(lines, index + 1, (line) => (
    line.trim() !== '' &&
    (line.length - line.trimStart().length) <= indent
  ));

  return {
    title: clipText(stripMarkdown(match?.[3] ?? ''), 200),
    detail: [(isDone ? '状態: 完了' : '状態: 未完了'), ...notes].slice(0, MAX_DETAIL_LINES),
    line: index + 1,
  };
}

/** Finds "### <id>: <title>" in a feature's Decisions.md. */
export function findDecisionEntry(text: string, id: string): FoundEntry | undefined {
  const lines = text.split(/\r?\n/);
  const heading = new RegExp(`^#{2,3}\\s+${escapeRegExp(id)}\\s*[:：]?\\s*(.*)$`);
  const index = lines.findIndex((line) => heading.test(line));
  if (index < 0) {
    return undefined;
  }

  return {
    title: clipText(stripMarkdown(heading.exec(lines[index] ?? '')?.[1] ?? ''), 200),
    detail: detailLines(lines, index + 1, (line) => /^#{1,3}\s/.test(line)),
    line: index + 1,
  };
}

/**
 * The feature folders `text` names: the whole folder name, or the part after
 * an id prefix ("AIPerceptionObservation" for "B-008-AIPerceptionObservation")
 * when that part is long enough not to match by chance.
 */
export function matchFeatures(text: string, featureNames: readonly string[]): string[] {
  return featureNames.filter((name) => {
    if (text.includes(name)) {
      return true;
    }

    const tail = name.replace(/^[A-Za-z]+-\d+-/, '');

    return (tail !== name && tail.length >= 6 && text.includes(tail));
  });
}

/** Reads the first of `names` that exists in the feature folder. */
async function readFeatureFile(
  reader: DocumentReader,
  featureDirectory: string,
  feature: string,
  names: readonly string[],
): Promise<{ file: string; text: string } | undefined> {
  for (const name of names) {
    const file = `${featureDirectory}/${feature}/${name}`;
    const text = await reader.readText(file);
    if (text !== undefined) {
      return { file, text };
    }
  }

  return undefined;
}

/** Feature folders in the order to search an id: named ones, then the most recently worked on. */
async function searchOrder(
  reader: DocumentReader,
  featureDirectory: string,
  featureNames: readonly string[],
  matched: readonly string[],
): Promise<string[]> {
  const rest = featureNames.filter((name) => !matched.includes(name));
  const withTimes = await Promise.all(rest.map(async (name) => ({
    name,
    modifiedMs: Math.max(
      await reader.modifiedMs(`${featureDirectory}/${name}/tasks.md`),
      await reader.modifiedMs(`${featureDirectory}/${name}/checks.md`),
      await reader.modifiedMs(`${featureDirectory}/${name}/${TASK_FILES[0]}`),
      await reader.modifiedMs(`${featureDirectory}/${name}/${CHECK_FILES[0]}`),
    ),
  })));
  withTimes.sort((left, right) => right.modifiedMs - left.modifiedMs);

  return [...matched, ...withTimes.map((entry) => entry.name)];
}

/** Looks one id up in the ledgers or the feature documents. */
async function resolveId(
  reader: DocumentReader,
  featureDirectory: string,
  id: string,
  order: readonly string[],
  readLedger: (file: string) => Promise<string | undefined>,
): Promise<QaReference | undefined> {
  const kind = referenceKindOf(id);

  if (kind === 'tbd' || kind === 'backlog') {
    const legacy = (kind === 'tbd' ? TBD_FILE : BACKLOG_FILE);
    const modern = (kind === 'tbd' ? 'decisions-tbd.md' : 'backlog.md');
    const folders = ['.agents/workflow/knowledge', '.agents/workflow/Knowledge', '.ai-work/Knowledge', '.ai-work/knowledge'];
    const files = folders.flatMap((folder) => [`${folder}/${modern}`, `${folder}/${legacy.split('/').pop()}`]);
    let file = legacy;
    let text: string | undefined;
    for (const candidate of files) {
      text = await readLedger(candidate);
      if (text !== undefined) {
        file = candidate;
        break;
      }
    }
    const found = (text === undefined ? undefined : findLedgerEntry(text, id));
    if (found === undefined) {
      const ledgerName = (kind === 'tbd' ? 'DecisionsTbd.md' : 'Backlog.md');

      return {
        id,
        kind,
        title: `${ledgerName} に見当たりません（決着済みなら ADR を確認）`,
        detail: [],
        file: '',
        line: 0,
      };
    }

    return { id, kind, title: found.title, detail: found.detail, file, line: found.line };
  }

  const names = (kind === 'task' ? TASK_FILES : (kind === 'check' ? CHECK_FILES : DECISION_FILES));
  const find = (kind === 'decision' ? findDecisionEntry : findChecklistItem);
  for (const feature of order) {
    const document = await readFeatureFile(reader, featureDirectory, feature, names);
    const found = (document === undefined ? undefined : find(document.text, id));
    if (document !== undefined && found !== undefined) {
      return { id, kind, title: found.title, detail: found.detail, file: document.file, line: found.line, feature };
    }
  }

  return undefined;
}

/**
 * Resolves what a question talks about. `primaryText` (the questions) is
 * searched first; `secondaryText` (the agent's lead-up) fills the rest.
 */
export async function resolveReferences(
  reader: DocumentReader,
  primaryText: string,
  secondaryText: string,
): Promise<ResolvedReferences> {
  let featureDirectory = FEATURES_DIR;
  let featureNames: string[] = [];
  for (const folder of ['.agents/workflow/features', '.agents/workflow/Features', FEATURES_DIR, '.ai-work/features']) {
    const children = await reader.listDirectories(folder);
    if (children.length > 0) {
      featureDirectory = folder;
      featureNames = children;
      break;
    }
  }

  const matched = matchFeatures(primaryText, featureNames);
  const matchedInLead = matchFeatures(secondaryText, featureNames).filter((name) => !matched.includes(name));
  const order = await searchOrder(reader, featureDirectory, featureNames, [...matched, ...matchedInLead]);

  const ledgers = new Map<string, Promise<string | undefined>>();
  const readLedger = (file: string): Promise<string | undefined> => {
    const cached = ledgers.get(file) ?? reader.readText(file);
    ledgers.set(file, cached);

    return cached;
  };

  const ids = [...extractReferenceIds(primaryText)];
  for (const id of extractReferenceIds(secondaryText)) {
    if (!ids.includes(id)) {
      ids.push(id);
    }
  }

  const references: QaReference[] = [];
  for (const id of ids) {
    if (references.length >= MAX_REFERENCES) {
      break;
    }

    const reference = await resolveId(reader, featureDirectory, id, order, readLedger);
    if (reference !== undefined) {
      references.push(reference);
    }
  }

  // A feature the question names, or one a B-### id names as its folder prefix.
  const byBacklog = ids
    .filter((id) => id.startsWith('B-'))
    .flatMap((id) => featureNames.filter((name) => name.toUpperCase().startsWith(`${id}-`)));
  const namedFeatures = [...new Set([...matched, ...byBacklog, ...matchedInLead])];
  for (const name of namedFeatures) {
    if (references.length >= MAX_REFERENCES) {
      break;
    }

    references.push({
      id: name,
      kind: 'feature',
      title: '機能フォルダ',
      detail: [],
      file: `${featureDirectory}/${name}`,
      line: 0,
      feature: name,
    });
  }

  const feature = namedFeatures[0] ?? references.find((reference) => reference.feature !== undefined)?.feature;

  return (feature === undefined ? { references } : { references, feature });
}
