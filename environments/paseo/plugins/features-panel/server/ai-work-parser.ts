// The workflow plugin's .ai-work reader, typed for this plugin. The deploy script
// copies workflow/core/ai-work-parser.js into vendored-modules/ before it
// typechecks or installs, so the VS Code panel and this one read the documents
// with the same code. The folder is git-ignored: edit the workflow copy instead.
// A namespace import, because how a default import of a CommonJS module resolves
// depends on the bundler's interop; the named exports are the same under all of them.
import * as vendoredParser from './vendored-modules/ai-work-parser.js';
import * as qaReader from './vendored-modules/question-assist/qa-reader.js';
import { behaviorForPaseo } from './behavior-document';

import type { Feature, Knowledge, QaRecord, WorkOrder } from '../shared/feature-model';

/** The Q&A log as the parser returns it, newest question first. */
export interface QaLog {
  /** True when a log folder exists. */
  present: boolean;

  /** Every question kept, newest first. */
  records: readonly QaRecord[];

  /** How many still wait for an answer. */
  open: number;
}

/** The parser functions this plugin calls. */
export interface AiWorkParser {
  /** Log folders owned by question-assist, including legacy locations. */
  readonly QA_LOG_DIRS: readonly string[];

  /** Supported root directories relative to a workspace. */
  readonly WORKFLOW_ROOTS: readonly string[];

  /** Resolve a single tree and report competing roots. */
  workflowRoot(workspaceRoot: string): string;

  /** Check the requested path against the selected root. */
  containsDocument(directory: string, file: string): boolean;

  /** Last zero-based line in a Markdown item. */
  itemEndOf(lines: readonly string[], start: number): number;

  /** Inclusive one-based editor selection. */
  itemRangeOf(lines: readonly string[], line: number): { lineStart: number; lineEnd: number };

  /** True when the workspace has .ai-work/Features. */
  hasFeaturesDir(workspaceRoot: string): boolean;

  /** Every feature under .ai-work/Features. */
  readFeatures(workspaceRoot: string): Feature[];

  /** The registries under .ai-work/Knowledge. */
  readKnowledge(workspaceRoot: string): Knowledge | null;

  /** .ai-work/Knowledge/WorkOrder.md. */
  readWorkOrder(workspaceRoot: string): WorkOrder;

  /** Approve the next stage or restore normal ordering. */
  setStageApproval(directory: string, revision: string, shouldAdvance: boolean): void;

  /** The question-assist log; `nowMs` decides which open questions count as abandoned. */
  readQaLog(workspaceRoot: string, nowMs?: number): QaLog;
}

/** The vendored parser, seen through the types the panel reads. */
const VENDORED_PARSER = vendoredParser as unknown as AiWorkParser;

/** The parser this plugin reads .ai-work through, with Behavior documents chosen for Paseo. */
export const AI_WORK_PARSER: AiWorkParser = {
  ...VENDORED_PARSER,
  QA_LOG_DIRS: qaReader.QA_LOG_DIRS,
  readQaLog: qaReader.readQaLog as unknown as AiWorkParser['readQaLog'],
  readFeatures(workspaceRoot: string): Feature[] {
    return VENDORED_PARSER.readFeatures(workspaceRoot).map((feature) => ({
      ...feature,
      behavior: behaviorForPaseo(feature.behavior),
    }));
  },
};
