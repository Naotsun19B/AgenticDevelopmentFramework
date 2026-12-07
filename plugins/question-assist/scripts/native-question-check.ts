// The question check of question-assist, as a hook that runs before a harness's
// question tool. The Claude Code extension does the same with an engine at hand;
// this script decides from the hook's input and one small state file.
//
// A real choice must say what is being decided and what each option leads to,
// so the person can answer without scrolling back. A question that does not is
// refused once with what to fix; the next question of the same session passes
// without a check, so a check that misjudges a question can never loop.
//
// Input: the hook's JSON on standard input, with the session at `session_id` and
// the questions at `tool_input.questions` (each with `question`, `header`,
// `multiSelect` and `options`; an option has a `label` and, where the tool has
// one, a `description`). Output: nothing to let the question through, or one
// JSON object that denies the call with the reason. Every failure lets it through.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { classifyQuestions, denyReason, lintQuestions, toQuestions } from '../core/question-lint.ts';

/** The fields of the hook's input this check reads. */
interface QuestionPayload {
  /** The session the question belongs to. */
  session_id?: string;

  /** The harness's name for the event, returned in the output. */
  hook_event_name?: string;

  /** The question tool's input. */
  tool_input?: { questions?: unknown };
}

/** The settings file of question-assist, relative to the framework's user data area. */
const SETTINGS_FILE = 'config/question-assist.json';

/** The key that turns the check off when it holds false. */
const CHECK_SETTING_KEY = 'checkQuestions';

/** Where a session's refusal is remembered, relative to the framework's user data area. */
const REFUSED_DIRECTORY = 'state/question-assist/refused';

/** The framework's user data area. */
function userDataRoot(): string {
  const launcher = process.env.ADF_LAUNCHER;
  return (launcher ? path.dirname(path.dirname(launcher)) : process.env.ADF_HOME ?? path.join(homedir(), '.adf'));
}

/** Whether the settings leave the check on; an absent or unreadable file leaves it on. */
function isCheckEnabled(root: string): boolean {
  try {
    const settings = JSON.parse(readFileSync(path.join(root, SETTINGS_FILE), 'utf8')) as Record<string, unknown>;
    return settings[CHECK_SETTING_KEY] !== false;
  } catch {
    return true;
  }
}

/**
 * Whether the session's previous question was refused, forgetting it either way:
 * the rewritten question passes, and the one after it is checked again.
 */
function takeRefusal(root: string, sessionId: string): boolean {
  const marker = path.join(root, REFUSED_DIRECTORY, `${sessionId}.json`);
  try {
    readFileSync(marker);
  } catch {
    return false;
  }

  rmSync(marker, { force: true });
  return true;
}

/** Remember that the session's question was refused. */
function rememberRefusal(root: string, sessionId: string): void {
  const directory = path.join(root, REFUSED_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, `${sessionId}.json`), JSON.stringify({ refusedAt: new Date().toISOString() }));
}

/** The reason to refuse the questions, or null when they may be asked. */
export function refusalOf(rawQuestions: unknown): string | null {
  const questions = toQuestions(rawQuestions);
  if (questions.length === 0) {
    return null;
  }

  // A tool that gives no option a description leaves every option's description empty.
  const hasOptionDescriptions = (
    Array.isArray(rawQuestions) &&
    rawQuestions.some((item) => (
      typeof item === 'object' && item !== null && Array.isArray((item as { options?: unknown }).options) &&
      ((item as { options: unknown[] }).options).some((option) => (
        typeof option === 'object' && option !== null && 'description' in option
      ))
    ))
  );
  const issues = lintQuestions(questions, classifyQuestions(questions), { hasOptionDescriptions });
  return (issues.length === 0 ? null : denyReason(issues));
}

function main(): void {
  const payload = JSON.parse(readFileSync(0, 'utf8')) as QuestionPayload;
  const sessionId = payload.session_id;
  const root = userDataRoot();
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9-]+$/.test(sessionId) || !isCheckEnabled(root)) {
    return;
  }

  if (takeRefusal(root, sessionId)) {
    return;
  }

  const reason = refusalOf(payload.tool_input?.questions);
  if (reason === null) {
    return;
  }

  rememberRefusal(root, sessionId);
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: payload.hook_event_name ?? 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }));
}

if (import.meta.main) {
  try {
    main();
  } catch (error: unknown) {
    console.error('question-assist could not check the question:', error);
  }
}
