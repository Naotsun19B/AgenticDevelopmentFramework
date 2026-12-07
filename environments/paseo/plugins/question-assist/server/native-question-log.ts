import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { classifyQuestions, toQuestions } from './vendored-modules/question-assist/question-lint';
import { logFileName, QA_LOG_VERSION, type QaLogRecord, upsertRecord } from './vendored-modules/question-assist/qa-log';
import { resolveReferences } from './vendored-modules/question-assist/references';

/** A log row and its file, retained until the matching permission resolves. */
export interface NativeQuestionLog {
  file: string;
  record: QaLogRecord;
  keys: string[][];
}

/** Write with the same merge procedure as the Claude writer and the Q&A panel. */
function save(file: string, record: QaLogRecord): void {
  let existing = '';
  try {
    existing = readFileSync(file, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  writeFileSync(file, upsertRecord(existing, record), 'utf8');
}

/** Record a native Paseo question, including references found in its text. */
export async function openNativeQuestion(
  directory: string,
  sessionId: string,
  id: string,
  input: unknown,
  description: string,
): Promise<NativeQuestionLog> {
  const rawQuestions = (input as { questions?: unknown } | undefined)?.questions;
  const questions = toQuestions(rawQuestions);
  const now = Date.now();
  const files = await resolveReferences({
    readText: (file) => readFile(path.join(directory, file), 'utf8').catch(() => undefined),
    listDirectories: (folder) => readdir(path.join(directory, folder), { withFileTypes: true })
      .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name), () => []),
    modifiedMs: (file) => stat(path.join(directory, file)).then((metadata) => metadata.mtimeMs, () => 0),
  }, questions.map((question) => question.question).join('\n'), description);
  const record: QaLogRecord = {
    version: QA_LOG_VERSION,
    id,
    sessionId,
    askedAt: new Date(now).toISOString(),
    status: 'open',
    kind: classifyQuestions(questions),
    questions,
    answers: {},
    references: files.references.map(({ id: referenceId, kind, title, file, line }) => ({
      id: referenceId, kind, title, file, line,
    })),
    feature: files.feature,
    lead: description.slice(-1500),
    lastPrompt: '',
  };
  const keys = questions.map((question, index) => {
    const raw = (Array.isArray(rawQuestions) ? rawQuestions[index] as { id?: unknown } : undefined);
    return [raw?.id, question.question, question.header].filter((key): key is string => typeof key === 'string' && key !== '');
  });
  const folder = path.join(directory, '.agents', 'question-assist', 'log');
  await mkdir(folder, { recursive: true });
  try {
    writeFileSync(path.join(folder, '.gitignore'), '*\n', { flag: 'wx', encoding: 'utf8' });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }

  const file = path.join(folder, logFileName(now, sessionId));
  save(file, record);
  return { file, record, keys };
}

/** Close the question, accepting both single-selection and multi-selection answers. */
export function closeNativeQuestion(log: NativeQuestionLog, wasAllowed: boolean, updatedInput?: unknown): void {
  const raw = (updatedInput as { answers?: Record<string, unknown> } | undefined)?.answers;
  const answers: Record<string, string> = {};
  for (const [index, question] of log.record.questions.entries()) {
    const value = log.keys[index].map((key) => raw?.[key]).find((answer) => answer !== undefined);
    const choices = (Array.isArray(value) ? value : (value as { answers?: unknown } | undefined)?.answers);
    const answer = (typeof value === 'string' ? value : (
      Array.isArray(choices) ? choices.filter((choice) => typeof choice === 'string').join(', ') : ''
    ));
    if (answer !== '') {
      answers[question.question] = answer;
    }
  }

  save(log.file, {
    ...log.record,
    status: (wasAllowed ? 'answered' : 'cancelled'),
    answers,
    closedAt: new Date().toISOString(),
  });
}
