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
// - a Japanese report, and a prompt that is only a command, get a shorter
//   reminder: the frame around a report and a command are English, and a
//   session driven by command buttons has no Japanese from the person at all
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

import {
  ENGLISH_REPORT_NOTE,
  isHandbackStub,
  LANGUAGE_REMINDER_NOTE,
  parseAgentList,
  reportBodyOf,
} from './helpers/reports';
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

  /** Japanese reports, notifications and command-only prompts that got the reminder. */
  remindersAdded: number;
}

/** The counters at the start of a session. */
const NO_COUNTS: LockCounters = { requestsAdded: 0, notesAdded: 0, remindersAdded: 0 };

// The response language, from the person's latest prompt; Japanese until one says otherwise.
let language: ResponseLanguage = 'ja';

// What the lock has done this session.
let counters: LockCounters = NO_COUNTS;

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

/** Returns the note for a report in a Japanese session, counting it: the long one for English, else the reminder. */
function noteForReport(report: string): string {
  if (isEnglishReport(report, config.japaneseRatioThreshold)) {
    counters = { ...counters, notesAdded: counters.notesAdded + 1 };

    return ENGLISH_REPORT_NOTE;
  }

  counters = { ...counters, remindersAdded: counters.remindersAdded + 1 };

  return LANGUAGE_REMINDER_NOTE;
}

/** The prompt.submit hook: tracks the person's language and notes reports and commands in a Japanese session. */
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
      const promptLanguage = detectPromptLanguage(event.text);
      language = promptLanguage ?? language;

      // A prompt with nothing to judge (a command, a path) carries no Japanese of its own.
      if (promptLanguage === undefined && language === 'ja') {
        note = LANGUAGE_REMINDER_NOTE;
        counters = { ...counters, remindersAdded: counters.remindersAdded + 1 };
      }
    } else if (REPORT_ORIGINS.includes(event.origin.kind) && language === 'ja') {
      note = noteForReport(reportBodyOf(event.text));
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

/** Returns the report a finished Agent call came back with, or undefined when it carries none. */
function agentReportOf(ran: ToolCallResult): string | undefined {
  if (ran.deny !== undefined || ran.isError === true || typeof ran.text !== 'string') {
    return undefined;
  }

  // A background launch only says it started; its report arrives as a task notification.
  const status = (ran.result as { status?: unknown } | undefined)?.status;
  if (status !== 'completed') {
    return undefined;
  }

  // The report itself follows as a hand-back message, judged in prompt.submit.
  if (isHandbackStub(ran.text)) {
    return undefined;
  }

  return ran.text;
}

/** The tool.call hook on Agent: asks for a Japanese report and notes the report that comes back. */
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
    const report = agentReportOf(ran);
    if (language === 'ja' && report !== undefined) {
      return { ...ran, context: [...(ran.context ?? []), noteForReport(report)] } as ToolCallResult;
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
    `Language reminders added: ${counters.remindersAdded}`,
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
      counters = NO_COUNTS;
    }

    return next(event);
  });

  on('prompt.submit', onPromptSubmit);

  on('tool.call', onToolCall);

  on('command.run', { command: STATUS_COMMAND }, async () => ({ text: statusText() }));
};
