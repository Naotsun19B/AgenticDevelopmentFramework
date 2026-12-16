// The turn-ending guard and the check of the next-command form, as a stop hook for
// harnesses whose stop hooks are plain commands. The Claude Code extension does the
// same with an engine at hand; this script decides from the stop's input alone.
//
// A stop is sent back once, for the first reason that applies:
//   - the turn still has an unanswered asynchronous question
//   - the reply breaks the next-command form (when the settings say to block)
//   - the reply ends in a question put to the person in prose
//   - the reply ends in a declaration of what the agent will do next, with nothing
//     in flight that would wake the session to do it
//
// A harness that reports whether background work is still running (the stop's
// `stop_is_idle`) lets running work count as something that wakes the session. A
// harness that does not report it has nothing that starts a new turn on its own
// when work ends, so nothing counts; if that is ever wrong, the cost is one stop
// sent back, because the stop after a send-back is always let through.
//
// The closing sentence goes to the local classifier when the settings select it,
// and to the regexes otherwise or when the classifier cannot answer.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { classifyClosing, type TransportReply, type TransportRequest } from '../core/closing-classifier.ts';
import { checkRecommendation, findRecommendation } from '../core/command-lines.ts';
import { parseGuardSettings, type GuardSettings } from '../core/guard-settings.ts';
import { createLocalClassifier, LOCAL_CLASSIFIER_ID } from '../core/local-classifier.ts';
import { serializeSessionStatus, SESSION_STATUS_DIRECTORY } from '../core/session-status.ts';
import {
  closingInput,
  type ClosingDecision,
  decideTurnEnding,
  endsWithQuestionMark,
  type GuardBlock,
  type GuardVerdict,
} from '../core/turn-ending.ts';

/** The fields the guard reads from a stop, as the harness or its hook adapter gives them. */
interface StopPayload {
  /** The session the stop belongs to. */
  session_id?: string;

  /** The active Codex turn, used to isolate unanswered questions. */
  turn_id?: string;

  /** The final message of the turn, when the harness passes it. */
  last_assistant_message?: string;

  /** The session's record, read when the final message is not passed. */
  transcript_path?: string;

  /** Whether a stop hook already sent this turn back once. */
  stop_hook_active?: boolean;

  /** Whether every background task has finished; absent when the harness does not tell. */
  stop_is_idle?: boolean;

  /** Why the loop stopped, for a harness that tells; only a normal end is judged. */
  stop_reason?: string;
}

/** The pack's settings, as far as this guard reads them. */
interface RouterSettings {
  /** Whether the turn-ending guard is on. */
  guard?: boolean;

  /** The classifier the settings select. */
  provider?: string;

  /** The guard's tunable values. */
  guardOptions?: unknown;
}

/** What a stop was sent back for, as the status file names it. */
type StopBlock = GuardBlock | typeof NEXT_COMMAND_BLOCK;

/** What the guard decided about one stop. */
interface StopDecision {
  /** The message that sends the stop back, or null when the turn may end. */
  reason: string | null;

  /** What the stop was sent back for, or null when the turn may end. */
  block: StopBlock | null;

  /** The status line shown in the development environment. */
  line: string;

  /** Who decided: the classifier, or the regexes. */
  source: GuardVerdict['source'];
}

/** The status file's name for a stop sent back because the next-command form was broken. */
const NEXT_COMMAND_BLOCK = 'next-command';

// Said with every turn-ending message: a rewrite must not lose the buttons the reply offered.
const KEEP_RECOMMENDATION_NOTE = (
  '返答に【次の推奨コマンド】のブロックがあった場合は、同じ行と引数のまま、書き直した返答の最後に残してください。' +
  '勧めたコマンドを自分で実行しないでください（押すのは利用者です）。'
);

const ASK_MESSAGE = (
  'LR ガード: 最後の文で、利用者の判断を文章で尋ねています。\n' +
  '  「{sentence}」\n' +
  '{questionAdvice}推奨の選択肢を先頭に置いて「(推奨)」を付け、' +
  'ほかに決めてほしいこともまとめてください。質問でなかったなら、文末を言い切りの形に直してください。' +
  '次のコマンドを実行するかを尋ねているなら、尋ねずに【次の推奨コマンド】のブロックで終えてください。\n' +
  KEEP_RECOMMENDATION_NOTE
);

const ASK_BEFORE_RECOMMENDATION_MESSAGE = (
  'LR ガード: 返答は【次の推奨コマンド】のブロックで終わっていますが、その前の文で利用者の判断を尋ねています。\n' +
  '  「{sentence}」\n' +
  'ブロックそのものが選択肢です。質問の文を消し、ブロックは同じ行と引数のまま最後に残してください。' +
  '勧めたコマンドを自分で実行しないでください。'
);

const DECLARE_MESSAGE = (
  'LR ガード: 最後の文で次の作業を宣言していますが、このあとセッションを起こすもの（動いている背景の処理）がありません。\n' +
  '  「{sentence}」\n' +
  'このままターンを終えると、作業はここで止まります。宣言した作業をいま実行し、終えてから過去形で報告してください。' +
  '自分の次の行動の宣言ではなく説明の文なら、宣言に読めない形に書き直してください。' +
  '次の手が利用者に勧めるコマンドなら、自分で実行せず【次の推奨コマンド】のブロックで終えてください。\n' +
  KEEP_RECOMMENDATION_NOTE
);

/** Find the reply of the current turn in a record of steps, without using a previous turn's text. */
function recordedReply(transcriptPath: string): string {
  const resolvedPath = transcriptPath.replace(/^~[/\\]/, homedir() + path.sep);
  for (const line of readFileSync(resolvedPath, 'utf8').trimEnd().split('\n').reverse()) {
    let step: Record<string, unknown>;
    try {
      step = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (step?.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT') {
      break;
    }

    if (
      step?.source === 'MODEL' && step.type === 'PLANNER_RESPONSE' && step.status === 'DONE' &&
      typeof step.content === 'string' && (!Array.isArray(step.tool_calls) || step.tool_calls.length === 0)
    ) {
      return step.content;
    }
  }

  return '';
}

/** Check a recommendation with an explicit heading; null when the form is kept or the check is off. */
function recommendationReason(reply: string, settings: Readonly<GuardSettings>): string | null {
  if (settings.nextCommands === 'off') {
    return null;
  }

  const recommendation = checkRecommendation(reply, { isSkillTurn: false, commandNames: new Set() });
  if (recommendation?.kind === 'broken-block') {
    return `LR ガード: 推奨コマンドのブロックを規定の書式に直してください (${recommendation.detail})。`;
  }

  return null;
}

/** Send one request over HTTP within a time limit; a failure is reported, never thrown. */
async function sendOverHttp(request: TransportRequest, timeoutMs: number): Promise<TransportReply> {
  if (request.kind !== 'http') {
    return { kind: 'failed', failure: 'unavailable' };
  }

  try {
    const httpResponse = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { kind: 'http', status: httpResponse.status, ok: httpResponse.ok, text: await httpResponse.text() };
  } catch (error: unknown) {
    const isTimeout = (error instanceof Error && error.name === 'TimeoutError');
    return { kind: 'failed', failure: (isTimeout ? 'timeout' : 'unavailable') };
  }
}

/** The local classifier's label for a sentence, or null when it is not selected or cannot answer. */
async function classifiedLocally(
  provider: string | undefined,
  settings: Readonly<GuardSettings>,
  input: ReturnType<typeof closingInput>,
): Promise<{ decision: ClosingDecision; confidenceMin: number } | null> {
  if (provider !== LOCAL_CLASSIFIER_ID) {
    return null;
  }

  const classifier = createLocalClassifier(settings.local);
  const outcome = await classifyClosing(classifier, input, sendOverHttp, { timeoutMs: settings.timeoutMs });
  return (outcome.ok ? { decision: outcome.decision, confidenceMin: settings.local.labelProbabilityMin } : null);
}

/** The message that sends a stop back for a turn-ending verdict. */
function turnEndingReason(
  block: GuardBlock,
  sentence: string,
  endsWithRecommendation: boolean,
  questionAdvice: string,
): string {
  const template = (
    block === 'ask' ?
    (endsWithRecommendation ? ASK_BEFORE_RECOMMENDATION_MESSAGE : ASK_MESSAGE) :
    DECLARE_MESSAGE
  );

  return template.replace('{questionAdvice}', questionAdvice).replace('{sentence}', () => sentence);
}

/**
 * The one-line status for the development environment, in the shape the Claude guard writes.
 *
 * The view shows this line as it is and explains the verdict from `block` on its own, so the
 * message that sends the stop back stays out of it.
 */
function statusLine(block: StopBlock | null, decidedBy: string): string {
  return `LR guard | ${decidedBy} → ${block ?? 'pass'}`;
}

/** Only the runtime copy includes the turn transcript adapter. Other hosts keep their existing checks. */
async function hasPendingQuestion(payload: Readonly<StopPayload>): Promise<boolean> {
  if (!payload.turn_id || !payload.transcript_path || payload.stop_is_idle !== undefined) {
    return false;
  }

  const adapter = await import('../core/pending-question.ts');
  return adapter.hasPendingQuestion(payload.transcript_path, payload.turn_id);
}

/** Judge one stop: the next-command form first, then the closing sentence. */
async function judgeStop(payload: Readonly<StopPayload>, reply: string, config: RouterSettings | null): Promise<StopDecision> {
  if (config?.guard !== false && await hasPendingQuestion(payload)) {
    return {
      reason: '非同期の質問は送信済みで、まだ回答が記録されていません。回答が必要なら質問を再送せず、' +
        'clock.sleep などで待機を繰り返してください。待機の時間切れだけでターンを終了しないでください。' +
        'すでに回答済み、回答不要、中止の場合はその判断に従ってください。',
      block: 'ask',
      line: statusLine('ask', 'pending question'),
      source: 'regex',
    };
  }

  const settings = parseGuardSettings(config?.guardOptions);
  const recommendation = recommendationReason(reply, settings);
  if (recommendation !== null && settings.nextCommands === 'block') {
    return {
      reason: recommendation,
      block: NEXT_COMMAND_BLOCK,
      line: statusLine(NEXT_COMMAND_BLOCK, 'form'),
      source: 'regex',
    };
  }

  // A broken form that is only recorded still shows in the line, though the stop goes through.
  const allowedLine = (
    recommendation !== null ?
    statusLine(null, 'form (recorded)') :
    statusLine(null, 'regex')
  );
  if (config?.guard === false) {
    return { reason: null, block: null, line: allowedLine, source: 'regex' };
  }

  // A reply that ends with the next-command block is judged by the sentence before it.
  const found = findRecommendation(reply);
  const endsWithRecommendation = (found !== null && found.isAtEnd);
  const input = closingInput((found !== null && endsWithRecommendation ? found.textBefore : reply));
  if (input.closing_sentence === '') {
    return { reason: null, block: null, line: allowedLine, source: 'regex' };
  }

  const hasWakeSource = (payload.stop_is_idle === false);
  const classified = await classifiedLocally(config?.provider, settings, input);
  const decided = decideTurnEnding(
    input.closing_sentence,
    classified?.decision ?? null,
    hasWakeSource,
    classified?.confidenceMin ?? settings.confidenceMin,
  );
  let block = decided.block;
  if (block === 'ask' && hasWakeSource) {
    block = null;
  }

  if (block === null && !hasWakeSource && !endsWithRecommendation && endsWithQuestionMark(reply)) {
    block = 'ask';
  }

  if (block === 'declare' && endsWithRecommendation) {
    block = null;
  }

  const decidedBy = (decided.source === 'model' ? 'local' : 'regex');
  if (block === null) {
    const line = (recommendation !== null ? allowedLine : statusLine(null, decidedBy));
    return { reason: null, block: null, line, source: decided.source };
  }

  // The native stop carries no tool list. A client without a question tool can still ask on the retry.
  const questionAdvice = (
    payload.stop_is_idle === true ?
    '利用者の判断が必要な質問は ask_question を使ってください。' :
    'このセッションの質問ツールを使ってください。利用できない場合だけ本文で質問してください。'
  );
  const reason = turnEndingReason(block, input.closing_sentence, endsWithRecommendation, questionAdvice);
  return { reason, block, line: statusLine(block, decidedBy), source: decided.source };
}

/** Publish a complete status file for the same development-environment view the Claude guard uses. */
function publish(root: string, sessionId: string, decision: Readonly<StopDecision>): void {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId)) {
    return;
  }

  const directory = path.join(root, SESSION_STATUS_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, `${sessionId}.json`);
  const temporary = `${target}.${process.pid}.tmp`;
  const now = new Date().toISOString();
  writeFileSync(temporary, serializeSessionStatus({
    session_id: sessionId,
    updated_at: now,
    guard: { line: decision.line, at: now, block: decision.block, source: decision.source },
  }), 'utf8');
  renameSync(temporary, target);
}

async function main(): Promise<void> {
  const payload = JSON.parse(readFileSync(0, 'utf8')) as StopPayload;
  if (payload.stop_hook_active || (payload.stop_reason !== undefined && payload.stop_reason !== 'NO_TOOL_CALL')) {
    return;
  }

  const launcher = process.env.ADF_LAUNCHER;
  const root = (launcher ? path.dirname(path.dirname(launcher)) : process.env.ADF_HOME ?? path.join(homedir(), '.adf'));
  let config: RouterSettings | null = null;
  try {
    config = JSON.parse(readFileSync(path.join(root, 'config', 'lightweight-router.json'), 'utf8')) as RouterSettings;
  } catch {
    // Keeping the defaults matches the Claude adapter for absent or malformed settings.
  }

  const reply = payload.last_assistant_message ?? (
    payload.stop_is_idle !== undefined && payload.transcript_path ? recordedReply(payload.transcript_path) : ''
  );
  if (reply.trim() === '') {
    return;
  }

  const decision = await judgeStop(payload, reply, config);
  if (decision.reason !== null) {
    console.log(JSON.stringify({ decision: 'block', reason: decision.reason }));
  }

  if (payload.session_id) {
    try {
      publish(root, payload.session_id, decision);
    } catch (error: unknown) {
      console.error('LR guard could not publish its status:', error);
    }
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('LR guard could not read its stop event:', error);
  });
}
