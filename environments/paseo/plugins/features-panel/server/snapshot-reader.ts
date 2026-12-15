import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { FeaturesSnapshot, QaFeatureCount, QaSummary, WorkOrder } from '../shared/feature-model';
import { AI_WORK_PARSER, type QaLog } from './ai-work-parser';

/** The question-assist Mod's log folders, relative to the workspace directory: the current one and the legacy one. */
export const QA_LOG_FOLDERS = AI_WORK_PARSER.QA_LOG_DIRS;

/** What a workspace without a WorkOrder.md reports. */
const MISSING_WORK_ORDER: WorkOrder = { present: false };

/** The message of anything thrown, for the panel's error lines. */
function describeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/**
 * A short fingerprint of the log that changes when a question is added, answered,
 * explained or followed up, so the Q&A view searches again only then.
 */
function qaRevision(qaLog: QaLog): string {
  // FNV-1a over the fields a record changes in place.
  let hash = 0x811c9dc5;
  for (const record of qaLog.records) {
    const answered = record.questions.map((question) => question.answer ?? '').join('\u0001');
    const key = `${record.id}|${record.status}|${answered}|${record.freeform ?? ''}|` +
      `${record.explanation.length}|${record.followUps.length}\n`;
    for (let index = 0; index < key.length; index += 1) {
      hash ^= key.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `${qaLog.records.length}-${hash.toString(16)}`;
}

/** The log's counts, with features in the order of their newest question. */
function summarizeQa(qaLog: QaLog): QaSummary {
  const counts = new Map<string, number>();
  for (const record of qaLog.records) {
    counts.set(record.feature, (counts.get(record.feature) ?? 0) + 1);
  }
  const features: QaFeatureCount[] = Array.from(counts, ([feature, count]) => ({ feature, count }));
  return {
    present: qaLog.present,
    total: qaLog.records.length,
    open: qaLog.open,
    features,
    revision: qaRevision(qaLog),
  };
}

/** The Q&A log's counts for the Q&A panel, which works without an .ai-work folder. */
export function readQaSummary(directory: string): QaSummary {
  try {
    return summarizeQa(AI_WORK_PARSER.readQaLog(directory));
  } catch (error) {
    const summary = summarizeQa({ present: false, records: [], open: 0 });
    return { ...summary, error: `Could not read the Q&A log: ${describeError(error)}` };
  }
}

/**
 * Reads everything the panel draws for one workspace directory. Each part is read
 * on its own, so one broken document leaves the rest of the panel working and is
 * reported as an error line instead.
 */
export function readSnapshot(directory: string): FeaturesSnapshot {
  const errors: string[] = [];
  const hasAiWork = AI_WORK_PARSER.WORKFLOW_ROOTS.some((root) => existsSync(join(directory, root)));

  let features: FeaturesSnapshot['features'] = [];
  try {
    if (AI_WORK_PARSER.hasFeaturesDir(directory)) {
      features = AI_WORK_PARSER.readFeatures(directory);
      for (const feature of features) {
        for (const section of [feature.tasks, feature.checks, feature.decisions]) {
          if (!section.present && section.error) {
            errors.push(`${feature.name}/${section.source}: ${section.error}`);
          }
        }
      }
    }
  } catch (error) {
    errors.push(`Could not read Features: ${describeError(error)}`);
  }

  let knowledge: FeaturesSnapshot['knowledge'] = null;
  try {
    knowledge = AI_WORK_PARSER.readKnowledge(directory);
  } catch (error) {
    errors.push(`Could not read Knowledge: ${describeError(error)}`);
  }

  let workOrder = MISSING_WORK_ORDER;
  try {
    workOrder = AI_WORK_PARSER.readWorkOrder(directory);
  } catch (error) {
    errors.push(`Could not read WorkOrder.md: ${describeError(error)}`);
  }

  let qaLog: QaLog = { present: false, records: [], open: 0 };
  try {
    qaLog = AI_WORK_PARSER.readQaLog(directory);
  } catch (error) {
    errors.push(`Could not read the Q&A log: ${describeError(error)}`);
  }

  return {
    directory,
    hasAiWork,
    features,
    knowledge,
    workOrder,
    qa: summarizeQa(qaLog),
    errors,
    generatedAt: Date.now(),
  };
}
