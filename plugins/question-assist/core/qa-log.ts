// The Q&A log: one JSON line per question, one file per session and day, so
// two sessions never write the same file. A question is written when asked
// (status "open") and rewritten in place when answered, so a view can show what
// is waiting for an answer.
//
// A line has two kinds of writers, and this module is the write procedure of
// both. The session that asked owns the line and writes it with `upsertRecord`.
// A viewer outside the session may only add an explanation and follow-up
// questions, with `annotateRecord`; `upsertRecord` keeps those when the session
// writes the line again. Both take and return the file's text: who reads and
// writes the file is left to the caller.

import type { QaEntry, QaKind, QaQuestion, QaReference, QaStatus } from './types';

import { clipText } from './text-layout';

/** The schema version every line carries. */
export const QA_LOG_VERSION = 1;

/** The most characters of the agent's lead-in text a line keeps. */
const LEAD_LOG_LIMIT = 1500;

/** The most characters of the person's latest prompt a line keeps. */
const LAST_PROMPT_LOG_LIMIT = 300;

/** One question as the log stores it. */
export interface QaLogRecord {
  /** Schema version of this line. */
  version: number;

  /** The ID of the call that asked; unique within the file. */
  id: string;

  /** The session that asked. */
  sessionId: string;

  /** When it was asked, ISO 8601. */
  askedAt: string;

  /** When it was answered or cancelled, ISO 8601. */
  closedAt?: string;

  /** Open, answered or cancelled. */
  status: QaStatus;

  /** Approval-only or a real decision. */
  kind: QaKind;

  /** The feature folder it belongs to, when one could be told. */
  feature?: string;

  /** The questions with their options. */
  questions: QaQuestion[];

  /** The answers keyed by question text. */
  answers: Record<string, string>;

  /** The `.ai-work` entries it named, without their detail lines. */
  references: Pick<QaReference, 'id' | 'kind' | 'title' | 'file' | 'line'>[];

  /** The person's latest prompt before it, shortened. */
  lastPrompt: string;

  /** The tail of the agent's text since that prompt, shortened; absent when the agent wrote none. */
  lead?: string;

  /** The AI explanation, when one was made. */
  explanation?: string;

  /** The follow-up questions the small model answered, oldest first. */
  followUps?: QaLogFollowUp[];
}

/** One answered follow-up question as the log stores it. */
export interface QaLogFollowUp {
  /** What the person asked. */
  question: string;

  /** The small model's reply. */
  reply: string;

  /** When it was asked, ISO 8601. */
  askedAt: string;

  /** The model that answered, as the setting named it; absent in lines older than the field. */
  model?: string;
}

/** What a viewer outside the session may add to a line. */
export interface QaLogAnnotation {
  /** The explanation to store, replacing an earlier one. */
  explanation?: string;

  /** One more answered follow-up question. */
  followUp?: QaLogFollowUp;
}

/** Two digits, zero-padded. */
function padded(value: number): string {
  return String(value).padStart(2, '0');
}

/** The log file name for a session on the local day of `atMs`. */
export function logFileName(atMs: number, sessionId: string): string {
  const date = new Date(atMs);
  const day = `${date.getFullYear()}-${padded(date.getMonth() + 1)}-${padded(date.getDate())}`;
  const session = (sessionId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'session');

  return `${day}-${session}.jsonl`;
}

/** The record for one entry. */
export function toLogRecord(entry: QaEntry, sessionId: string): QaLogRecord {
  const record: QaLogRecord = {
    version: QA_LOG_VERSION,
    id: entry.id,
    sessionId,
    askedAt: new Date(entry.askedAtMs).toISOString(),
    status: entry.status,
    kind: entry.kind,
    questions: entry.questions.map((question) => ({
      ...question,
      options: question.options.map((option) => ({ label: option.label, description: option.description })),
    })),
    answers: entry.answers,
    references: entry.references.map((reference) => ({
      id: reference.id,
      kind: reference.kind,
      title: reference.title,
      file: reference.file,
      line: reference.line,
    })),
    lastPrompt: clipText(entry.lastPrompt, LAST_PROMPT_LOG_LIMIT),
  };

  // Kept so a viewer outside the session can show what the agent said just
  // before asking, as the session's own view does.
  if (entry.lead !== '') {
    record.lead = clipText(entry.lead, LEAD_LOG_LIMIT);
  }

  if (entry.closedAtMs !== undefined) {
    record.closedAt = new Date(entry.closedAtMs).toISOString();
  }

  if (entry.feature !== undefined) {
    record.feature = entry.feature;
  }

  if (entry.explainState === 'done' && entry.explanation !== '') {
    record.explanation = entry.explanation;
  }

  // Only answered ones: a pending or failed reply says nothing worth reading later.
  const followUps = entry.followUps
    .filter((followUp) => followUp.state === 'done')
    .map((followUp) => ({
      question: followUp.question,
      reply: followUp.reply,
      askedAt: new Date(followUp.askedAtMs).toISOString(),
      ...(followUp.model === undefined ? {} : { model: followUp.model }),
    }));
  if (followUps.length > 0) {
    record.followUps = followUps;
  }

  return record;
}

/**
 * `record` with the explanation and follow-ups another writer already put on
 * the line kept. A viewer outside the session adds both to a line the session
 * wrote, and the session knows nothing of them, so a plain replace on the
 * next answer would drop them. Follow-ups are merged by when they were asked.
 */
export function mergeForeignFields(record: QaLogRecord, existing: Partial<QaLogRecord>): QaLogRecord {
  const merged: QaLogRecord = { ...record };
  if (merged.explanation === undefined && typeof existing.explanation === 'string' && existing.explanation !== '') {
    merged.explanation = existing.explanation;
  }

  const byKey = new Map<string, QaLogFollowUp>();
  for (const followUp of [...(existing.followUps ?? []), ...(record.followUps ?? [])]) {
    if (followUp && typeof followUp.question === 'string') {
      byKey.set(`${followUp.askedAt}|${followUp.question}`, followUp);
    }
  }
  if (byKey.size > 0) {
    merged.followUps = Array.from(byKey.values()).sort((left, right) => left.askedAt.localeCompare(right.askedAt));
  }

  return merged;
}

/**
 * The file's text with `rewrite` applied to the line of `recordId`, and whether
 * such a line was there. Every other line, and a line that does not parse, is
 * kept as it was; empty lines are dropped.
 */
function rewriteLine(
  fileText: string,
  recordId: string,
  rewrite: (existing: Partial<QaLogRecord>) => unknown,
): { text: string; isFound: boolean } {
  let isFound = false;
  const lines = fileText.split(/\r?\n/).filter((existing) => existing.trim() !== '').map((existing) => {
    try {
      const parsed = JSON.parse(existing) as Partial<QaLogRecord> & { id?: unknown };
      if (parsed.id === recordId) {
        isFound = true;

        return JSON.stringify(rewrite(parsed));
      }
    } catch {
      // A line that does not parse is kept as it was.
    }

    return existing;
  });

  return { text: (lines.length > 0 ? `${lines.join('\n')}\n` : ''), isFound };
}

/** The file's text with `record` replacing the line of the same ID, or appended. */
export function upsertRecord(fileText: string, record: QaLogRecord): string {
  const rewritten = rewriteLine(fileText, record.id, (existing) => mergeForeignFields(record, existing));
  if (rewritten.isFound) {
    return rewritten.text;
  }

  return `${rewritten.text}${JSON.stringify(record)}\n`;
}

/**
 * The file's text with `annotation` added to the line of `recordId`, or
 * undefined when the file has no such line. Only the explanation and the
 * follow-ups change; everything the session wrote on the line stays as it was.
 */
export function annotateRecord(fileText: string, recordId: string, annotation: QaLogAnnotation): string | undefined {
  const rewritten = rewriteLine(fileText, recordId, (existing) => {
    const annotated: Partial<QaLogRecord> = { ...existing };
    if (annotation.explanation !== undefined) {
      annotated.explanation = annotation.explanation;
    }

    if (annotation.followUp !== undefined) {
      const earlier = (Array.isArray(existing.followUps) ? existing.followUps : []);
      annotated.followUps = [...earlier, annotation.followUp];
    }

    return annotated;
  });

  return (rewritten.isFound ? rewritten.text : undefined);
}
