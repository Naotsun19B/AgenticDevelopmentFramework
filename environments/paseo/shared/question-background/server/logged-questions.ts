// The question-assist log as this view reads and annotates it. Reading goes
// through the workflow pack's parser (vendored beside this folder as
// ai-work-parser.js), the same reader the Features panel uses. The log belongs
// to the question-assist pack, so this view has no write procedure of its own:
// the pack's qa-log module (vendored beside this folder) says what a viewer may
// add to a line and how, and this file only carries the text to and from disk.

import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import * as vendoredParser from '../ai-work-parser.js';
import { annotateRecord, type QaLogAnnotation } from '../question-assist/qa-log';

/** The folders, relative to the workspace, that a log file may be rewritten in: the current one and two older ones. */
const LOG_DIRECTORIES = [
  ['.agents', 'question-assist', 'log'],
  ['.claude', 'question-assist', 'log'],
  ['.ai-work', 'QaLog'],
] as const;

/** One option of a logged question. */
export interface LoggedOption {
  /** The option's label. */
  label: string;

  /** What choosing it means. */
  description: string;
}

/** One question of a logged call, with its answer once given. */
export interface LoggedQuestion {
  /** The short chip shown above the question. */
  header: string;

  /** The question text. */
  question: string;

  /** Whether several options may be chosen. */
  multiSelect: boolean;

  /** The options in dialog order. */
  options: readonly LoggedOption[];

  /** The chosen label(s), once answered. */
  answer?: string;
}

/** One reference of a logged call, as the parser returns it. */
export interface LoggedReference {
  /** The ID, or the feature name for a feature. */
  id: string;

  /** 'feature', 'tbd', 'backlog' and so on. */
  kind: string;

  /** The referenced item's title. */
  title: string;

  /** Absolute path of the document that holds it; empty when unknown. */
  file: string;

  /** Zero-based line in that document, or -1. */
  line: number;
}

/** One logged follow-up question. */
export interface LoggedFollowUp {
  /** What the person asked. */
  question: string;

  /** What the model answered. */
  reply: string;

  /** When it was asked, ISO 8601; empty in older logs. */
  askedAt: string;

  /** The model that answered, as the setting named it; absent in older logs. */
  model?: string;
}

/** One AskUserQuestion call as the parser returns it. */
export interface LoggedCall {
  /** The tool call's ID. */
  id: string;

  /** Where the question stands; 'stale' is an open one left unanswered for hours. */
  status: 'open' | 'answered' | 'cancelled' | 'stale';

  /** Whether it asked for an approval or a decision. */
  kind: 'approval' | 'decision';

  /** The feature it belongs to; empty when unknown. */
  feature: string;

  /** When it was asked, in epoch milliseconds. */
  askedMs: number;

  /** The person's latest prompt before it. */
  lastPrompt: string;

  /** The tail of what Claude wrote before asking; empty in older logs. */
  lead: string;

  /** The questions of the call. */
  questions: readonly LoggedQuestion[];

  /** The answer typed under "Other", when there is one. */
  freeform?: string;

  /** The stored explanation; empty when none. */
  explanation: string;

  /** The stored follow-ups, oldest first. */
  followUps: readonly LoggedFollowUp[];

  /** What the question was about. */
  references: readonly LoggedReference[];

  /** Absolute path of the log file holding the call. */
  file: string;
}

/** The part of the parser this view calls. */
interface QaLogReader {
  // Reads every log file of the workspace, newest call first.
  readQaLog(workspaceRoot: string): { present: boolean; records: readonly LoggedCall[] };
}

/** The vendored parser, seen through the types this view reads. */
const PARSER: QaLogReader = vendoredParser as unknown as QaLogReader;

/** The questions of a call joined in order, to match a call whose ID is not known. */
function questionKey(questionTexts: readonly string[]): string {
  return questionTexts.map((text) => text.trim()).join('\n');
}

/**
 * The logged call with `recordId`, or, when the ID matches nothing, the newest
 * still-open call asking exactly `questionTexts`. The fallback covers a pending
 * question whose provider did not pass its tool call ID along.
 */
export function findLoggedCall(
  directory: string,
  recordId: string,
  questionTexts: readonly string[],
): LoggedCall | undefined {
  const records = PARSER.readQaLog(directory).records;
  const byId = (recordId === '' ? undefined : records.find((record) => record.id === recordId));
  if (byId !== undefined || questionTexts.length === 0) {
    return byId;
  }

  const wanted = questionKey(questionTexts);
  return records.find((record) => (
    record.status === 'open' &&
    questionKey(record.questions.map((question) => question.question)) === wanted
  ));
}

/** True when `file` lies in one of the workspace's log folders, so a client cannot steer a write elsewhere. */
function isLogFile(directory: string, file: string): boolean {
  return LOG_DIRECTORIES.some((segments) => {
    const fromRoot = relative(resolve(directory, ...segments), resolve(file));
    return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot);
  });
}

/**
 * Adds `annotation` to the log line of `call`, through the question-assist
 * pack's write procedure. The line is found again by ID rather than by the
 * parsed line number, because the session that asked may have appended or
 * rewritten lines since the call was read.
 */
export function annotateLoggedCall(directory: string, call: LoggedCall, annotation: QaLogAnnotation): void {
  if (!isLogFile(directory, call.file)) {
    throw new Error('Cannot write to a file outside the Q&A log.');
  }

  const annotated = annotateRecord(readFileSync(call.file, 'utf8'), call.id, annotation);
  if (annotated === undefined) {
    throw new Error('The line of this question was not found in the Q&A log.');
  }

  writeFileSync(call.file, annotated, 'utf8');
}
