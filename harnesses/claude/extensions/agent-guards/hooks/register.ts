// The language lock of agent-guards: keeps the main loop answering in the language
// the person last wrote in, after a subagent or background task reports in English.
//
// The rule itself lives in the user's instructions: the response language follows
// the person's latest message, and reports, task notifications and reminders do
// not count. This module enforces the parts that were only instructions:
// - the language is decided from prompts the person typed, never from others
// - a subagent prompt gets a one-line request for a Japanese report
// - an English report gets a note the model reads (never the person) saying
//   the answer stays in Japanese, whether it comes back as the Agent result,
//   as a hand-back message from the subagent, or as a task notification
//
// Invariants: nothing is denied or translated, the prompt is only appended to,
// and every failure falls through to the untouched call.

import type {
  EngineInterface,
  PluginOptions,
  PromptSubmitInput,
  PromptSubmitResult,
  Register,
  ToolCallInput,
  ToolCallResult,
} from 'claude-code';

import { ENGLISH_REPORT_NOTE, isHandbackStub, parseAgentList, reportBodyOf } from './helpers/reports';
import {
  detectPromptLanguage,
  hasLanguageRequest,
  isEnglishReport,
  type ResponseLanguage,
  withLanguageRequest,
} from './vendored-modules/agent-guards/language';

/** The slash command that shows the current language and what was added. */
const STATUS_COMMAND = 'lang-lock';

/** Prompt origins that are the person's own words. */
const HUMAN_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk'];

/**
 * Prompt origins that carry another agent's report: a background task's
 * notification, and a subagent's hand-back or a session's message.
 */
const REPORT_ORIGINS: readonly string[] = ['task-notification', 'peer', 'peer-send-message'];

/** The plugin's userConfig, defaults filled in. */
interface LockConfig {
  /** Whether the lock does anything at all. */
  isEnabled: boolean;

  /** Agent types whose prompts are left as written. */
  excludedAgents: readonly string[];

  /** Below this share of Japanese characters a report counts as English. */
  japaneseRatioThreshold: number;
}

/** Counts shown by `/lang-lock`. */
interface LockCounters {
  /** Subagent prompts that got the language request. */
  requestsAdded: number;

  /** English reports that got the note. */
  notesAdded: number;
}

// The response language, from the person's latest prompt; Japanese until one says otherwise.
let language: ResponseLanguage = 'ja';

// What the lock has done this session.
let counters: LockCounters = { requestsAdded: 0, notesAdded: 0 };

// Options as register() received them.
let config: LockConfig = {
  isEnabled: true,
  excludedAgents: [],
  japaneseRatioThreshold: 0.05,
};

/** Reads the options, falling back to the defaults for anything unset or invalid. */
function readConfig(options: PluginOptions): LockConfig {
  const enabled = options.languageLock;
  const excluded = options.languageLockExcludeAgents;
  const threshold = options.languageLockJaRatioThreshold;

  return {
    isEnabled: (typeof enabled === 'boolean' ? enabled : true),
    excludedAgents: (typeof excluded === 'string' ? parseAgentList(excluded) : []),
    japaneseRatioThreshold: (typeof threshold === 'number' && threshold > 0 ? threshold : 0.05),
  };
}

/** The prompt.submit hook: tracks the person's language and notes English reports delivered as messages. */
async function onPromptSubmit(
  _$: EngineInterface,
  event: PromptSubmitInput,
  next: (input: PromptSubmitInput) => Promise<PromptSubmitResult>,
): Promise<PromptSubmitResult> {
  if (!config.isEnabled) {
    return next(event);
  }

  let note: string | undefined;
  try {
    if (HUMAN_ORIGINS.includes(event.origin.kind)) {
      language = detectPromptLanguage(event.text) ?? language;
    } else if (
      REPORT_ORIGINS.includes(event.origin.kind) &&
      language === 'ja' &&
      isEnglishReport(reportBodyOf(event.text), config.japaneseRatioThreshold)
    ) {
      note = ENGLISH_REPORT_NOTE;
      counters = { ...counters, notesAdded: counters.notesAdded + 1 };
    }
  } catch {
    // Keep the last known language; the prompt goes on untouched.
  }

  if (note === undefined) {
    return next(event);
  }

  return next({ ...event, context: [...(event.context ?? []), note] });
}

/** Returns the Agent prompt to send: the original, or it with the language request. */
function agentPromptFor(prompt: string, agentType: string | undefined): string {
  const isExcluded = (agentType !== undefined && config.excludedAgents.includes(agentType));
  if (language !== 'ja' || isExcluded || hasLanguageRequest(prompt)) {
    return prompt;
  }

  counters = { ...counters, requestsAdded: counters.requestsAdded + 1 };

  return withLanguageRequest(prompt);
}

/** Returns whether a finished Agent call came back with an English report. */
function isEnglishAgentReport(ran: ToolCallResult): boolean {
  if (ran.deny !== undefined || ran.isError === true || typeof ran.text !== 'string') {
    return false;
  }

  // A background launch only says it started; its report arrives as a task notification.
  const status = (ran.result as { status?: unknown } | undefined)?.status;
  if (status !== 'completed') {
    return false;
  }

  // The report itself follows as a hand-back message, judged in prompt.submit.
  if (isHandbackStub(ran.text)) {
    return false;
  }

  return isEnglishReport(ran.text, config.japaneseRatioThreshold);
}

/** The tool.call hook on Agent: asks for a Japanese report and notes an English one. */
async function onToolCall(
  _$: EngineInterface,
  event: ToolCallInput,
  next: (input: ToolCallInput) => Promise<ToolCallResult>,
): Promise<ToolCallResult> {
  if (!config.isEnabled || event.tool !== 'Agent') {
    return next(event);
  }

  let input: ToolCallInput = event;
  try {
    const prompt = agentPromptFor(event.prompt, event.subagent_type);
    if (prompt !== event.prompt) {
      input = { ...event, prompt };
    }
  } catch {
    // Launch the agent as asked.
  }

  const ran = await next(input);

  try {
    if (language === 'ja' && isEnglishAgentReport(ran)) {
      counters = { ...counters, notesAdded: counters.notesAdded + 1 };

      return { ...ran, context: [...(ran.context ?? []), ENGLISH_REPORT_NOTE] } as ToolCallResult;
    }
  } catch {
    // The report goes back as it came.
  }

  return ran;
}

/** Renders the `/lang-lock` report. */
function statusText(): string {
  const excluded = (config.excludedAgents.length === 0 ? '-' : config.excludedAgents.join(', '));
  const enabledState = (config.isEnabled ? 'yes' : 'no');

  return [
    `Enabled: ${enabledState}`,
    `Response language: ${language}`,
    `Excluded agents: ${excluded}`,
    `Language requests added: ${counters.requestsAdded}`,
    `English report notes added: ${counters.notesAdded}`,
  ].join('\n');
}

export const register: Register = (on, options) => {
  config = readConfig(options);

  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        name: STATUS_COMMAND,
        description: 'Language lock: show the response language and what was added',
      });
    } catch {
      // The command is a convenience; the lock works without it.
    }

    return next(event);
  });

  on('session.end', async (_$, event, next) => {
    if (event.reason === 'clear') {
      language = 'ja';
      counters = { requestsAdded: 0, notesAdded: 0 };
    }

    return next(event);
  });

  on('prompt.submit', onPromptSubmit);

  on('tool.call', onToolCall);

  on('command.run', { command: STATUS_COMMAND }, async () => ({ text: statusText() }));
};
