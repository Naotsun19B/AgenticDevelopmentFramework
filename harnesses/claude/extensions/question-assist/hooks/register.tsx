// question-assist: makes Claude's AskUserQuestion prompts easier to answer
// without spending tokens on every question.
//
// - Checks a question before it is shown: a real choice must say what it is
//   about and what each option leads to. One that does not is refused once
//   with the reason, so Claude rewrites it; the rewrite passes unchecked.
// - Opens a pane beside the dialog with what the question touches in
//   `.ai-work` (D-### / B-### / T-### / C-### / DEC-### / feature folders),
//   the person's latest prompt and Claude's lead-up text. No model runs unless
//   the person presses the explain button or types a question in the pane,
//   which a model answers from the same data, keeping the conversation. The
//   model is the one the user data area's config/question-assist.json names
//   (Haiku when it names none, or names another provider than Claude), read
//   again for every call.
// - Closes the pane a question opened once that question is answered.
// - Writes each question and its answer as JSON lines to the project's
//   `.agents/question-assist/log/`, which the VS Code Features panel lists in
//   its Q&A tab.

import { atom, read, update } from 'claude-code';
import type { Atom, EngineInterface, PluginOptions, Register, SessionMessage, ToolCallResult } from 'claude-code';

import type { QaEntry, QaFollowUp, QaKind, QaQuestion, QaStatus } from './vendored-modules/question-assist/types';
import {
  buildExplainPrompt,
  buildFollowUpPrompt,
  EXPLAIN_MAX_TOKENS,
  FOLLOW_UP_SYSTEM,
  MAX_FOLLOW_UP_LENGTH,
} from './vendored-modules/question-assist/explain-prompt';
import {
  claudeModelOf,
  DEFAULT_MODEL,
  modelLabel,
  modelSettingPath,
} from './vendored-modules/question-assist/model-setting';
import { logFileName, toLogRecord, upsertRecord } from './vendored-modules/question-assist/qa-log';
import {
  bareLabel,
  classifyQuestions,
  denyReason,
  isRecommended,
  lintQuestions,
  toQuestions,
} from './vendored-modules/question-assist/question-lint';
import { AI_WORK_DIR, type DocumentReader, resolveReferences } from './vendored-modules/question-assist/references';
import {
  clipText,
  oneLine,
  tailText,
  truncateCells,
  wrapLines,
} from './vendored-modules/question-assist/text-layout';

/** The pane's id, also the slash command. */
const PANE = 'question-assist';

/** The pane's tab title. */
const PANE_TITLE = '質問アシスト';

/** How many questions the session keeps. */
const HISTORY_LIMIT = 30;

/** How many of the person's prompts are kept. */
const PROMPT_LIMIT = 3;

/** The longest explanation call, in milliseconds. */
const EXPLAIN_TIMEOUT_MS = 60_000;

/** The reply's token cap for a follow-up question. */
const FOLLOW_UP_MAX_TOKENS = 1200;

/** How many follow-up questions one question takes. */
const FOLLOW_UP_LIMIT = 20;

/** Where an answer typed under "Other" is kept in `answers`. */
const FREEFORM_KEY = '(自由記述)';

/** The Q&A log folder, relative to the project root, when `logDir` is not set. */
const DEFAULT_LOG_DIR = '.agents/question-assist/log';

/** The plugin's userConfig, defaults filled in. */
interface AssistConfig {
  /** Whether questions are checked and refused once when they lack context. */
  shouldLint: boolean;

  /** Whether the pane opens by itself when Claude asks. */
  shouldOpenPane: boolean;

  /** Whether questions are written to the Q&A log. */
  shouldWriteLog: boolean;

  /** The log folder, relative to the project root. */
  logDir: string;

  /** Whether a pane a question opened closes again once that question is answered or cancelled. */
  shouldCloseAfterAnswer: boolean;
}

// The state contract cannot name the pack's type, so the value is read as it here.
const entries = atom({ plugin: 'question-assist', key: 'entries' } as const, []) as Atom<QaEntry[]>;
const cursor = atom({ plugin: 'question-assist', key: 'cursor' } as const, 0);
const showHistory = atom({ plugin: 'question-assist', key: 'showHistory' } as const, false);
const prompts = atom({ plugin: 'question-assist', key: 'prompts' } as const, [] as string[]);
const draft = atom({ plugin: 'question-assist', key: 'draft' } as const, '');

// Options as register() received them.
let config: AssistConfig = {
  shouldLint: true,
  shouldOpenPane: true,
  shouldWriteLog: true,
  logDir: DEFAULT_LOG_DIR,
  shouldCloseAfterAnswer: true,
};

// Set after a refusal: the rewritten question passes without a second check,
// so a check that misjudges a question can never loop.
let shouldPassNextQuestion = false;

// Whether the "pane did not fit" toast was shown this session.
let hasToastedUnplaced = false;

// Whether the pane is open because a question opened it, so only that pane is
// closed after the answer; one the person opened stays.
let isPaneOpenedForQuestion = false;

// The latest explanation run per entry, so a stale run's reply is dropped.
const explainRuns = new Map<string, number>();

/** Reads the options, falling back to the defaults for anything unset or invalid. */
function readConfig(options: PluginOptions): AssistConfig {
  const isOn = (key: string): boolean => options[key] !== 'off';
  const logDir = options.logDir;

  return {
    shouldLint: isOn('lint'),
    shouldOpenPane: isOn('autoOpen'),
    shouldWriteLog: isOn('log'),
    logDir: (typeof logDir === 'string' && logDir.trim() !== '' ? logDir.trim().replace(/\\/g, '/') : DEFAULT_LOG_DIR),
    shouldCloseAfterAnswer: isOn('autoClose'),
  };
}

/**
 * The model the explanation and follow-up questions go to, read from the
 * setting file on every call so a change applies at once. Any failure to find
 * or read the file gives the default, as a missing file does. Only Claude's
 * models can be called here, so a setting that names another provider (which
 * Paseo runs through its own agents) gives the default too.
 */
async function configuredModel($: EngineInterface): Promise<string> {
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'));
    const path = modelSettingPath(await $.env.get('ADF_HOME'), home);
    if (path === undefined || !(await $.fs.exists(path))) {
      return DEFAULT_MODEL;
    }

    return claudeModelOf(await $.fs.read(path));
  } catch {
    return DEFAULT_MODEL;
  }
}

/** The session's project root, forward slashes, no trailing slash. */
async function projectRoot($: EngineInterface): Promise<string> {
  return (await $.session.root()).replace(/\\/g, '/').replace(/\/$/, '');
}

/** File access under the project root for the reference resolver. */
function documentReader($: EngineInterface, root: string): DocumentReader {
  return {
    readText: async (relativePath) => {
      try {
        return await $.fs.read(`${root}/${relativePath}`);
      } catch {
        return undefined;
      }
    },
    listDirectories: async (relativePath) => {
      try {
        const listed = await $.fs.list(`${root}/${relativePath}`);

        // A symbolic link lists as `other`; feature folders may be links in a split-repository setup.
        return listed.filter((entry) => entry.kind === 'dir' || entry.isLink).map((entry) => entry.name);
      } catch {
        return [];
      }
    },
    modifiedMs: async (relativePath) => {
      try {
        return (await $.fs.stat(`${root}/${relativePath}`)).mtimeMs;
      } catch {
        return 0;
      }
    },
  };
}

/** Claude's text since the last real user message, and that message as a fallback prompt. */
async function readLeadUp($: EngineInterface, agentId: string | undefined): Promise<{ lead: string; userText: string }> {
  try {
    const found = (agentId === undefined ? await $.session.messages() : await $.session.messages({ agentId }));
    const messages: readonly SessionMessage[] = (Array.isArray(found) ? found : []);
    let start = 0;
    let userText = '';
    messages.forEach((message, index) => {
      const isRealUserMessage = (
        message.role === 'user' &&
        message.text.trim() !== '' &&
        (message.toolResults?.length ?? 0) === 0
      );
      if (isRealUserMessage) {
        start = index + 1;
        userText = message.text.trim();
      }
    });

    const lead = messages
      .slice(start)
      .filter((message) => message.role === 'assistant' && message.text.trim() !== '')
      .map((message) => message.text.trim())
      .join('\n\n');

    return { lead, userText };
  } catch {
    return { lead: '', userText: '' };
  }
}

/** All the text of the questions, for finding what they mention. */
function questionText(questions: readonly QaQuestion[]): string {
  return questions
    .flatMap((question) => [
      question.header,
      question.question,
      ...question.options.flatMap((option) => [option.label, option.description, option.preview ?? '']),
    ])
    .join('\n');
}

/** Builds the entry for a question that is about to be shown. */
async function buildEntry(
  $: EngineInterface,
  id: string,
  agentId: string | undefined,
  questions: QaQuestion[],
  kind: QaKind,
): Promise<QaEntry> {
  const { lead, userText } = await readLeadUp($, agentId);
  const recentPrompts = await read($, prompts);
  const lastPrompt = recentPrompts[recentPrompts.length - 1] ?? clipText(userText, 600);

  let resolved: Awaited<ReturnType<typeof resolveReferences>> = { references: [] };
  try {
    const root = await projectRoot($);
    if (await $.fs.exists(`${root}/${AI_WORK_DIR}`)) {
      resolved = await resolveReferences(documentReader($, root), questionText(questions), lead);
    }
  } catch {
    // The pane still shows the question without references.
  }

  return {
    id,
    askedAtMs: await $.clock.now(),
    kind,
    status: 'open',
    questions,
    answers: {},
    references: resolved.references,
    ...(resolved.feature === undefined ? {} : { feature: resolved.feature }),
    lastPrompt,
    lead: tailText(lead, 2000),
    explainState: 'none',
    explanation: '',
    followUps: [],
  };
}

/** Replaces fields of one entry. */
async function patchEntry($: EngineInterface, id: string, patch: Partial<QaEntry>): Promise<void> {
  await update($, entries, (list) => list.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
}

/** Replaces fields of one follow-up of one entry. */
async function patchFollowUp($: EngineInterface, id: string, index: number, patch: Partial<QaFollowUp>): Promise<void> {
  await update($, entries, (list) => list.map((entry) => (
    entry.id === id ?
    { ...entry, followUps: entry.followUps.map((followUp, at) => (at === index ? { ...followUp, ...patch } : followUp)) } :
    entry
  )));
}

/**
 * Writes the entry to the session's log file, in the log folder under the
 * project root (`.agents/question-assist/log` unless configured otherwise).
 * Every project gets one, `.ai-work` or not.
 */
async function writeLog($: EngineInterface, id: string): Promise<void> {
  if (!config.shouldWriteLog) {
    return;
  }

  try {
    const entry = (await read($, entries)).find((candidate) => candidate.id === id);
    if (entry === undefined) {
      return;
    }

    const directory = `${await projectRoot($)}/${config.logDir}`;
    const sessionId = await $.session.id();
    const file = `${directory}/${logFileName(entry.askedAtMs, sessionId)}`;
    const ignoreFile = `${directory}/.gitignore`;
    if (!(await $.fs.exists(ignoreFile))) {
      // Kept out of commits by default; delete this file to commit the log.
      await $.fs.write(ignoreFile, '*\n');
    }

    const existing = ((await $.fs.exists(file)) ? await $.fs.read(file) : '');
    await $.fs.write(file, upsertRecord(existing, toLogRecord(entry, sessionId)));
  } catch (error) {
    $.ui.log(`question-assist: Q&A log write failed: ${String(error)}`, { to: 'debug' });
  }
}

/** The answers in a finished call's result, keyed by question text. */
function answersOf(ran: ToolCallResult): Record<string, string> | undefined {
  if (ran.deny !== undefined || ran.isError === true) {
    return undefined;
  }

  const result: unknown = ran.result;
  if (result === null || typeof result !== 'object') {
    return undefined;
  }

  const answers: Record<string, string> = {};
  const record = result as Record<string, unknown>;
  if (record.answers !== null && typeof record.answers === 'object') {
    for (const [question, answer] of Object.entries(record.answers as Record<string, unknown>)) {
      answers[question] = String(answer);
    }
  }

  if (typeof record.response === 'string' && record.response !== '') {
    answers[FREEFORM_KEY] = record.response;
  }

  return answers;
}

/**
 * Closes the pane once no question of this session is waiting, if a question
 * opened it. A pane the person opened, or one closed by hand, is left as it is.
 */
async function closePaneAfterAnswer($: EngineInterface): Promise<void> {
  if (!config.shouldCloseAfterAnswer || !isPaneOpenedForQuestion) {
    return;
  }

  // Another question (a subagent's) may still be waiting in a dialog.
  if ((await read($, entries)).some((entry) => entry.status === 'open')) {
    return;
  }

  isPaneOpenedForQuestion = false;
  try {
    await $.ui.close({ id: PANE });
  } catch {
    // The pane stays; the person can close it.
  }
}

/** Opens the pane for a new question, telling the person once when it did not fit. */
async function showPane($: EngineInterface): Promise<void> {
  try {
    // A pane already up was opened by the person or by an earlier question; the flag keeps whose it is.
    const isAlreadyOpen = (await $.ui.panes()).some((pane) => pane.id === PANE);
    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE });
    if (!isAlreadyOpen) {
      isPaneOpenedForQuestion = true;
    }

    if (!opened.isPlaced && !hasToastedUnplaced) {
      hasToastedUnplaced = true;
      $.ui.toast('質問アシスト: /question-assist で質問の背景と関連資料を表示できます');
    }

    if (opened.isPlaced) {
      await $.ui.scroll({ in: PANE, to: 'start' });
    }
  } catch {
    // The pane is a convenience; the question goes on without it.
  }
}

/** Runs the on-demand explanation of one entry on the configured model. */
async function explainEntry($: EngineInterface, id: string): Promise<void> {
  const runId = (explainRuns.get(id) ?? 0) + 1;
  explainRuns.set(id, runId);

  const entry = (await read($, entries)).find((candidate) => candidate.id === id);
  if (entry === undefined) {
    return;
  }

  const model = await configuredModel($);
  await patchEntry($, id, { explainState: 'pending', explanation: '', explainModel: model });

  try {
    // An alias or a full ID; one the engine refuses to send rejects and is shown as the failure.
    const reply = await $.model.complete({
      model,
      prompt: buildExplainPrompt(entry),
      maxTokens: EXPLAIN_MAX_TOKENS,
      timeoutMs: EXPLAIN_TIMEOUT_MS,
    });
    if (explainRuns.get(id) !== runId) {
      return;
    }

    const explainTokens = totalTokens(reply.usage);
    await patchEntry($, id, (
      reply.isAnswered ?
      { explainState: 'done', explanation: clipText(reply.text, 6000), explainTokens } :
      { explainState: 'error', explanation: reply.reason, explainTokens }
    ));
    if (reply.isAnswered) {
      // The log keeps the explanation, so the Features panel shows it after the session.
      await writeLog($, id);
    }
  } catch (error) {
    if (explainRuns.get(id) === runId) {
      await patchEntry($, id, { explainState: 'error', explanation: String(error) });
    }
  }
}

/** All the tokens one model call spent, cache included. */
function totalTokens(usage: {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}): number {
  return (
    usage.input_tokens +
    usage.output_tokens +
    usage.cache_read_input_tokens +
    usage.cache_creation_input_tokens
  );
}

/**
 * Sends a question the person typed about one entry to the configured model and
 * keeps the reply in that entry's thread. One runs at a time per entry, so
 * each question sees the replies before it; a refused one keeps the typed text.
 */
async function askFollowUp($: EngineInterface, id: string, typed: string): Promise<void> {
  const question = clipText(typed.trim(), MAX_FOLLOW_UP_LENGTH);
  if (question === '') {
    return;
  }

  const entry = (await read($, entries)).find((candidate) => candidate.id === id);
  if (entry === undefined) {
    return;
  }

  if (entry.followUps.some((followUp) => followUp.state === 'pending')) {
    $.ui.toast('質問アシスト: 前の質問への回答を待っています');
    return;
  }

  if (entry.followUps.length >= FOLLOW_UP_LIMIT) {
    $.ui.toast(`質問アシスト: 1 つの質問への追加の質問は ${FOLLOW_UP_LIMIT} 件までです`);
    return;
  }

  // Built before the new turn joins the thread; only answered turns are sent again anyway.
  const prompt = buildFollowUpPrompt(entry, question);
  const index = entry.followUps.length;
  const model = await configuredModel($);
  const asked: QaFollowUp = { question, reply: '', state: 'pending', askedAtMs: await $.clock.now(), model };
  await patchEntry($, id, { followUps: [...entry.followUps, asked] });
  await update($, draft, () => '');

  try {
    const reply = await $.model.complete({
      model,
      system: FOLLOW_UP_SYSTEM,
      // The question's data opens every follow-up on it unchanged, so later ones can read it from the cache.
      prompt: [{ text: prompt.context, cache: true }, { text: prompt.conversation }],
      maxTokens: FOLLOW_UP_MAX_TOKENS,
      timeoutMs: EXPLAIN_TIMEOUT_MS,
    });
    const tokens = totalTokens(reply.usage);
    await patchFollowUp($, id, index, (
      reply.isAnswered ?
      { state: 'done', reply: clipText(reply.text, 6000), tokens } :
      { state: 'error', reply: reply.reason, tokens }
    ));
    if (reply.isAnswered) {
      await writeLog($, id);
    }
  } catch (error) {
    await patchFollowUp($, id, index, { state: 'error', reply: String(error) });
  }
}

/** Keeps a cursor inside the history. */
function clampCursor(value: number, length: number): number {
  return Math.min(Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0)), Math.max(0, length - 1));
}

/** The time of day, HH:MM, local. */
function clockText(atMs: number): string {
  const date = new Date(atMs);

  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** One-word label of a status. */
function statusLabel(status: QaStatus): string {
  switch (status) {
    case 'open':
      return ' 回答待ち ';
    case 'answered':
      return ' 回答済み ';
    default:
      return ' キャンセル ';
  }
}

/** Badge colour of a status. */
function statusColor(status: QaStatus): string {
  switch (status) {
    case 'open':
      return 'yellow';
    case 'answered':
      return 'green';
    default:
      return 'gray';
  }
}

/** The answer chosen for one question, or undefined while unanswered. */
function answerFor(entry: QaEntry, question: QaQuestion): string | undefined {
  return entry.answers[question.question];
}

/** Whether `label` is among the chosen answer(s); multi-select answers are comma-joined. */
function isChosen(answer: string | undefined, label: string): boolean {
  if (answer === undefined) {
    return false;
  }

  return (answer === label || answer.split(', ').includes(label));
}

/** One reference as a single line: id, title and where it lives. */
function referenceLine(reference: QaEntry['references'][number]): string {
  return `${reference.id}  ${reference.title}`;
}

/** Where a reference lives, as `path:line`. */
function referenceLocation(reference: QaEntry['references'][number]): string {
  if (reference.file === '') {
    return '';
  }

  return (reference.line > 0 ? `${reference.file}:${reference.line}` : reference.file);
}

/** One row of the pane's fitted view of an open question. */
interface FittedRow {
  // React key of the row.
  key: string;

  // The row's text, already cut to the width.
  text: string;

  // Whether the row is drawn dim.
  isDim?: boolean;

  // Whether the row is drawn bold.
  isBold?: boolean;
}

/** The name of the model a follow-up went to, or of the configured one when it predates the field. */
function followUpModelLabel(followUp: QaFollowUp, configuredLabel: string): string {
  return (followUp.model === undefined ? configuredLabel : modelLabel(followUp.model));
}

/**
 * The latest follow-up as at most `budget` rows: a title, the question, then
 * the reply or its status. `configuredLabel` names the model a new question goes to.
 */
function followUpRows(followUp: QaFollowUp, columns: number, budget: number, configuredLabel: string): FittedRow[] {
  const fit = (text: string): string => truncateCells(text, columns);
  const answerer = followUpModelLabel(followUp, configuredLabel);
  const rows: FittedRow[] = [
    { key: 'ask-title', text: fit(`▍${configuredLabel} への質問`), isBold: true },
    { key: 'ask-question', text: fit(`Q. ${oneLine(followUp.question)}`), isDim: true },
  ];
  switch (followUp.state) {
    case 'pending':
      rows.push({ key: 'ask-status', text: fit(`${answerer} が回答中…（回答はそのまま進められます）`), isDim: true });
      break;
    case 'error':
      rows.push({ key: 'ask-status', text: fit(`${answerer} が回答できませんでした: ${followUp.reply}`), isDim: true });
      break;
    default:
      rows.push(...wrapLines(followUp.reply.replace(/^#+\s*/gm, '▸ '), columns)
        .filter((line) => line.trim() !== '')
        .map((line, index) => ({ key: `ask-reply-${index}`, text: line })));
      break;
  }

  return rows.slice(0, Math.max(0, budget));
}

/** The explanation's status as one line, or undefined when it is done. */
function explainStatusLine(entry: QaEntry): string | undefined {
  switch (entry.explainState) {
    case 'pending':
      return 'AI 解説を生成中…（回答はそのまま進められます）';
    case 'error':
      return `AI 解説を生成できませんでした: ${entry.explanation}`;
    default:
      return undefined;
  }
}

export const register: Register = (on, options) => {
  config = readConfig(options);
  isPaneOpenedForQuestion = false;

  on('prompt.submit', async ($, event, next) => {
    try {
      const isPersonsPrompt = (
        event.origin.kind === 'composer' ||
        event.origin.kind === 'bridge' ||
        event.origin.kind === 'sdk'
      );
      if (isPersonsPrompt && event.text.trim() !== '') {
        // A new prompt from the person starts over: the next question is checked again.
        shouldPassNextQuestion = false;
        await update($, prompts, (list) => [...list, clipText(event.text.trim(), 600)].slice(-PROMPT_LIMIT));
      }
    } catch {
      // Recording is a convenience; the prompt goes through as it was.
    }

    return next(event);
  });

  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        name: PANE,
        description: '質問アシストのペインを開く（Claude の質問に関係する .ai-work の資料と履歴）',
      });
    } catch {
      // The command is a convenience; the session goes on without it.
    }

    return next(event);
  });

  on('command.run', { command: PANE }, async ($) => {
    // Opened by the person: an answer does not close it.
    isPaneOpenedForQuestion = false;
    await $.ui.open({ id: PANE, title: PANE_TITLE });

    return { text: '質問アシストを開きました。' };
  });

  on('tool.call', { tool: 'AskUserQuestion' }, async ($, event, next) => {
    const questions = toQuestions(event.questions);
    const kind = classifyQuestions(questions);

    if (config.shouldLint) {
      if (shouldPassNextQuestion) {
        shouldPassNextQuestion = false;
      } else {
        const issues = lintQuestions(questions, kind);
        if (issues.length > 0) {
          shouldPassNextQuestion = true;

          return { deny: denyReason(issues) };
        }
      }
    }

    const id = event.tool_use_id ?? `question-${await $.clock.now()}`;
    try {
      const entry = await buildEntry($, id, event.agentId, questions, kind);
      await update($, entries, (list) => [...list.filter((existing) => existing.id !== id), entry].slice(-HISTORY_LIMIT));
      await update($, cursor, () => 0);
      await update($, showHistory, () => false);
      if (config.shouldOpenPane) {
        await showPane($);
      }

      await writeLog($, id);
    } catch {
      // Whatever failed here, the question itself is still shown.
    }

    let ran: ToolCallResult;
    try {
      ran = await next(event);
    } catch (error) {
      await patchEntry($, id, { status: 'cancelled', closedAtMs: await $.clock.now() }).catch(() => undefined);
      await writeLog($, id);
      await closePaneAfterAnswer($).catch(() => undefined);
      throw error;
    }

    try {
      const answers = answersOf(ran);
      await patchEntry($, id, {
        status: (answers === undefined ? 'cancelled' : 'answered'),
        answers: answers ?? {},
        closedAtMs: await $.clock.now(),
      });
      await writeLog($, id);
      await closePaneAfterAnswer($);
    } catch {
      // The answer reaches Claude whether or not it was recorded.
    }

    return ran;
  });

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, event) => {
    // Every surface's table has Input; an app that draws no field is sent an
    // empty Box in its place by the engine, so the pane need not tell them apart.
    const { Box, Text, Button, Markdown, Input } = $.ui.resolve(event);
    const draftText = await read($, draft);
    const list = await read($, entries);
    const isHistoryShown = await read($, showHistory);
    const selectedCursor = clampCursor(await read($, cursor), list.length);
    const newest = list[list.length - 1];
    const columns = Math.max(20, Math.floor(event.props.bodyColumns));
    // The model a new explanation or question goes to; what already ran shows the model it ran on.
    const configuredLabel = modelLabel(await configuredModel($));

    const select = async (pick: (value: number) => number): Promise<void> => {
      await update($, cursor, (value) => clampCursor(pick(clampCursor(value, list.length)), list.length));
      await update($, showHistory, () => false);
      await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined);
    };

    /** The field that sends a question about `target` to the configured model. */
    const askField = (target: QaEntry): JSX.Element => (
      <Input
        key="ask"
        placeholder={`この質問や AI 解説について ${configuredLabel} に聞く（Enter で送信）`}
        submitLabel="送信"
        value={draftText}
        onInput={(value) => {
          void update($, draft, () => value);
        }}
        onSubmit={(value) => {
          void askFollowUp($, target.id, value);
        }}
      />
    );

    if (newest === undefined) {
      return (
        <Box flexDirection="column">
          <Text dimColor>まだ質問はありません。Claude が質問すると、関係する資料と直前の文脈がここに出ます。</Text>
        </Box>
      );
    }

    // While a question is open the dialog holds the keyboard and the pane cannot
    // scroll, so the open question is drawn to fit the visible rows.
    if (newest.status === 'open' && selectedCursor === 0 && !isHistoryShown) {
      const bodyRows = Math.max(4, Math.floor(event.props.scroll?.bodyRows ?? event.viewport?.rows ?? 24));
      const fit = (text: string): string => truncateCells(text, columns);
      const rows: FittedRow[] = [];
      // The header row, the explain button's row and the field's row.
      let remaining = bodyRows - 1 - (newest.explainState === 'none' ? 1 : 0) - 1;

      const references = newest.references.flatMap((reference) => [
        { key: `ref-${reference.id}`, text: fit(`▸ ${referenceLine(reference)}`) },
        ...reference.detail.slice(0, 1).map((line, index) => ({
          key: `ref-${reference.id}-${index}`,
          text: fit(`   ${line}`),
          isDim: true,
        })),
      ]);
      // The title row counts against the share too.
      const referenceRows = Math.min(references.length + 1, Math.max(0, Math.floor(bodyRows * 0.5)));
      if (referenceRows >= 2) {
        rows.push({ key: 'ref-title', text: '▍関連資料', isBold: true });
        rows.push(...references.slice(0, referenceRows - 1));
        remaining -= referenceRows;
      }

      // The person's latest follow-up is what they are reading now, so it comes before the explanation.
      const latestFollowUp = newest.followUps[newest.followUps.length - 1];
      if (latestFollowUp !== undefined && remaining > 2) {
        const askBudget = Math.max(3, Math.floor(remaining * 0.6));
        const askRows = followUpRows(latestFollowUp, columns, askBudget, configuredLabel);
        rows.push(...askRows);
        remaining -= askRows.length;
      }

      const explainLine = explainStatusLine(newest);
      if (explainLine !== undefined && remaining > 1) {
        rows.push({ key: 'ai-status', text: fit(explainLine), isDim: true });
        remaining -= 1;
      } else if (newest.explainState === 'done' && remaining > 2) {
        const aiLines = wrapLines(newest.explanation.replace(/^#+\s*/gm, '▸ '), columns).filter((line) => line.trim() !== '');
        const aiRows = Math.min(aiLines.length, Math.max(1, Math.floor(remaining * 0.6)));
        rows.push({ key: 'ai-title', text: '▍AI 解説', isBold: true });
        rows.push(...aiLines.slice(0, aiRows).map((line, index) => ({ key: `ai-${index}`, text: line })));
        remaining -= aiRows + 1;
      }

      const promptLines = (newest.lastPrompt === '' ? [] : wrapLines(`• ${oneLine(newest.lastPrompt)}`, columns));
      if (promptLines.length > 0 && remaining > 2) {
        const promptRows = Math.min(promptLines.length, 2, remaining - 1);
        rows.push({ key: 'prompt-title', text: '▍あなたの直近の指示', isBold: true });
        rows.push(...promptLines.slice(0, promptRows).map((line, index) => ({
          key: `prompt-${index}`,
          text: (index === promptRows - 1 && promptLines.length > promptRows ? fit(`${line}…`) : line),
        })));
        remaining -= promptRows + 1;
      }

      const leadLines = (newest.lead === '' ? [] : wrapLines(newest.lead, columns).filter((line) => line.trim() !== ''));
      if (leadLines.length > 0 && remaining > 1) {
        rows.push({ key: 'lead-title', text: '▍直前の Claude の説明（末尾）', isBold: true });
        rows.push(...leadLines.slice(-(remaining - 1)).map((line, index) => ({ key: `lead-${index}`, text: line, isDim: true })));
      }

      return (
        <Box flexDirection="column" width={columns}>
          <Box flexDirection="row" gap={1}>
            <Text backgroundColor={statusColor(newest.status)} color="black" bold>{statusLabel(newest.status)}</Text>
            <Text dimColor wrap="truncate-end">
              {newest.kind === 'approval' ? '承認' : '判断'}{newest.feature === undefined ? '' : ` · ${newest.feature}`}
            </Text>
          </Box>
          {rows.map((row) => (
            <Text key={row.key} dimColor={row.isDim === true} bold={row.isBold === true} wrap="truncate-end">
              {row.text}
            </Text>
          ))}
          {newest.explainState === 'none' && (
            <Button
              key="explain"
              hotkey="x"
              plain
              label={`AI で解説（${configuredLabel}）`}
              onPress={() => explainEntry($, newest.id)}
            />
          )}
          {askField(newest)}
        </Box>
      );
    }

    const toolbar = (
      <Box flexDirection="row" gap={1}>
        <Text dimColor>{`${selectedCursor + 1}/${list.length}`}</Text>
        {selectedCursor < list.length - 1 && (
          <Button key="previous" hotkey="p" plain label="◀ 前" onPress={() => select((value) => value + 1)} />
        )}
        {selectedCursor > 0 && (
          <Button key="next" hotkey="n" plain label="次 ▶" onPress={() => select((value) => value - 1)} />
        )}
        {selectedCursor > 0 && (
          <Button key="latest" hotkey="l" plain label="最新" onPress={() => select(() => 0)} />
        )}
        <Button
          key="history"
          hotkey="h"
          plain
          label={isHistoryShown ? '履歴を隠す' : `履歴 (${list.length})`}
          onPress={() => update($, showHistory, (value) => !value)}
        />
        <Button key="close" role="dismiss" plain label="閉じる" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    );

    if (isHistoryShown) {
      return (
        <Box flexDirection="column">
          {toolbar}
          {[...list].reverse().map((entry, index) => {
            const first = entry.questions[0];
            const answer = (first === undefined ? undefined : answerFor(entry, first));
            const summary = oneLine(`${clockText(entry.askedAtMs)} [${first?.header ?? ''}] ${first?.question ?? ''}`);
            const tail = (entry.status === 'open' ? ' → 回答待ち' : (answer === undefined ? '' : ` → ${answer}`));

            return (
              <Button
                key={`row-${entry.id}`}
                plain
                dimColor={index !== selectedCursor}
                label={truncateCells(`${index === selectedCursor ? '▶' : ' '} ${summary}${tail}`, columns)}
                onPress={() => select(() => index)}
              />
            );
          })}
        </Box>
      );
    }

    const current = list[list.length - 1 - selectedCursor] ?? newest;
    const explainLine = explainStatusLine(current);
    const explainedBy = (current.explainModel === undefined ? configuredLabel : modelLabel(current.explainModel));

    return (
      <Box flexDirection="column">
        {toolbar}
        <Box flexDirection="row" gap={1}>
          <Text backgroundColor={statusColor(current.status)} color="black" bold>{statusLabel(current.status)}</Text>
          <Text dimColor wrap="truncate-end">
            {clockText(current.askedAtMs)} · {current.kind === 'approval' ? '承認' : '判断'}
            {current.feature === undefined ? '' : ` · ${current.feature}`}
          </Text>
        </Box>
        {current.questions.map((question, questionIndex) => {
          const answer = answerFor(current, question);

          return (
            <Box key={`question-${questionIndex}`} flexDirection="column" marginTop={1}>
              <Text bold>{`Q${questionIndex + 1}. [${question.header}] ${question.question}`}</Text>
              {question.multiSelect && <Text dimColor>（複数選択可）</Text>}
              {question.options.map((option, optionIndex) => {
                const isPicked = isChosen(answer, option.label);

                return (
                  <Box key={`option-${questionIndex}-${optionIndex}`} flexDirection="column">
                    <Text color={isPicked ? 'green' : undefined} bold={isPicked}>
                      {`${isPicked ? '✔' : ' '} ${optionIndex + 1}. ${bareLabel(option.label)}${isRecommended(option.label) ? '（推奨）' : ''}`}
                    </Text>
                    <Text dimColor>{`     ${option.description}`}</Text>
                    {option.preview !== undefined && <Text dimColor>{option.preview}</Text>}
                  </Box>
                );
              })}
              {answer !== undefined && !question.options.some((option) => isChosen(answer, option.label)) && (
                <Text color="green">{`  → 回答: ${answer}`}</Text>
              )}
            </Box>
          );
        })}
        {current.answers[FREEFORM_KEY] !== undefined && (
          <Text color="green">{`  → 自由記述: ${current.answers[FREEFORM_KEY]}`}</Text>
        )}
        {current.references.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>▍関連資料</Text>
            {current.references.map((reference) => (
              <Box key={`reference-${reference.id}`} flexDirection="column">
                <Text>{`▸ ${referenceLine(reference)}`}</Text>
                {reference.detail.map((line, index) => (
                  <Text key={`reference-${reference.id}-${index}`} dimColor>{`   ${line}`}</Text>
                ))}
                {referenceLocation(reference) !== '' && <Text dimColor>{`   ${referenceLocation(reference)}`}</Text>}
              </Box>
            ))}
          </Box>
        )}
        <Box flexDirection="column" marginTop={1}>
          <Text bold>▍AI 解説</Text>
          {current.explainState === 'done' && <Markdown text={current.explanation} />}
          {explainLine !== undefined && <Text dimColor>{explainLine}</Text>}
          {current.explainTokens !== undefined && (
            <Text dimColor>
              {`使用トークン: ${current.explainTokens.toLocaleString('en-US')}（${explainedBy}）`}
            </Text>
          )}
          {current.explainState !== 'pending' && (
            <Button
              key="explain"
              hotkey="x"
              plain
              label={current.explainState === 'done' ? 'AI 解説を作り直す' : `AI で解説（${configuredLabel}）`}
              onPress={() => explainEntry($, current.id)}
            />
          )}
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Text bold>{`▍${configuredLabel} への質問`}</Text>
          {current.followUps.map((followUp, index) => {
            const answerer = followUpModelLabel(followUp, configuredLabel);

            return (
              <Box key={`follow-up-${index}`} flexDirection="column">
                <Text color="cyan">{`Q. ${followUp.question}`}</Text>
                {followUp.state === 'done' && <Markdown text={followUp.reply} />}
                {followUp.state === 'pending' && <Text dimColor>{`${answerer} が回答中…`}</Text>}
                {followUp.state === 'error' && <Text dimColor>{`${answerer} が回答できませんでした: ${followUp.reply}`}</Text>}
                {followUp.tokens !== undefined && (
                  <Text dimColor>{`使用トークン: ${followUp.tokens.toLocaleString('en-US')}（${answerer}）`}</Text>
                )}
              </Box>
            );
          })}
          {askField(current)}
        </Box>
        {current.lastPrompt !== '' && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>▍あなたの直近の指示</Text>
            <Text dimColor>{current.lastPrompt}</Text>
          </Box>
        )}
        {current.lead !== '' && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>▍直前の Claude の説明（末尾）</Text>
            <Text dimColor>{current.lead}</Text>
          </Box>
        )}
      </Box>
    );
  });
};
