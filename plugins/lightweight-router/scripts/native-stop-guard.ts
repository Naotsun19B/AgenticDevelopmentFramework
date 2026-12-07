import { readFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { checkRecommendation } from '../core/command-lines.ts';
import { parseGuardSettings, type NextCommandCheck } from '../core/guard-settings.ts';
import { closingInput, endsWithQuestionMark, regexVerdict } from '../core/turn-ending.ts';
import { serializeSessionStatus, SESSION_STATUS_DIRECTORY } from '../core/session-status.ts';

/** The fields used by the guard from Codex or the Antigravity hook adapter. */
interface StopPayload {
  session_id?: string;
  last_assistant_message?: string;
  transcript_path?: string;
  stop_hook_active?: boolean;
  stop_is_idle?: boolean;
  stop_reason?: string;
}

/** Find the reply for the current Antigravity turn, without using a previous turn's text. */
function antigravityReply(transcriptPath: string): string {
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

/** Check a recommendation with an explicit heading. */
function recommendationReason(reply: string, nextCommands: NextCommandCheck): string | null {
  if (nextCommands === 'off') {
    return null;
  }

  const recommendation = checkRecommendation(reply, { isSkillTurn: false, commandNames: new Set() });
  if (recommendation?.kind === 'broken-block') {
    return `LR ガード: 推奨コマンドのブロックを規定の書式に直してください (${recommendation.detail})。`;
  }

  return null;
}

/** Ask for an interactive question only where the provider offers that tool. */
function questionReason(reply: string, canAskWithTool: boolean): string | null {
  if (canAskWithTool && (endsWithQuestionMark(reply) || regexVerdict(closingInput(reply).closing_sentence) === 'ask')) {
    return 'LR ガード: 利用者の判断が必要な質問は ask_question を使ってください。';
  }

  return null;
}

/** Publish a complete status file for the same Paseo view the Claude guard uses. */
function publish(root: string, sessionId: string, reason: string | null, shouldBlock: boolean): void {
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
    guard: { line: reason ?? 'LR guard: allowed', at: now, block: (shouldBlock ? reason : null), source: 'regex' },
  }), 'utf8');
  renameSync(temporary, target);
}

function main(): void {
  const payload = JSON.parse(readFileSync(0, 'utf8')) as StopPayload;
  if (payload.stop_hook_active || (payload.stop_reason !== undefined && payload.stop_reason !== 'NO_TOOL_CALL')) {
    return;
  }

  const launcher = process.env.ADF_LAUNCHER;
  const root = (launcher ? path.dirname(path.dirname(launcher)) : process.env.ADF_HOME ?? path.join(homedir(), '.adf'));
  let config: { guard?: boolean; guardOptions?: unknown } | null = null;
  try {
    config = JSON.parse(readFileSync(path.join(root, 'config', 'lightweight-router.json'), 'utf8'));
  } catch {
    // Keeping the defaults matches the Claude adapter for absent or malformed settings.
  }

  const reply = payload.last_assistant_message ?? (
    payload.stop_is_idle === true && payload.transcript_path ? antigravityReply(payload.transcript_path) : ''
  );
  if (reply.trim() === '') {
    return;
  }

  const nextCommands = parseGuardSettings(config?.guardOptions).nextCommands;
  const recommendation = recommendationReason(reply, nextCommands);
  const question = questionReason(reply, config?.guard !== false && payload.stop_is_idle === true);
  const reason = (nextCommands === 'block' ? recommendation ?? question : question);
  if (reason !== null) {
    console.log(JSON.stringify({ decision: 'block', reason }));
  }

  if (payload.session_id) {
    try {
      publish(root, payload.session_id, reason ?? recommendation, reason !== null);
    } catch (error: unknown) {
      console.error('LR guard could not publish its status:', error);
    }
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error: unknown) {
    console.error('LR guard could not read its stop event:', error);
  }
}
