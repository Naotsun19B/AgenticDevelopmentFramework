// auto-resume: when a main-loop turn dies on a transient API error after the
// engine's own retries ran out (529 overloaded, 5xx, a stalled stream), waits
// a while and resumes the work with an explicit prompt.
//
// The error word comes from classic.StopFailure and the end of the turn from
// turn.complete; either may arrive first, so each records itself and the
// second one decides. A person's prompt, `/auto-resume cancel` or the end of
// the session drops a pending resume. Resumes in a row and per hour are
// capped, so an outage does not keep a session spinning.

import type { EngineInterface, PluginOptions, PromptOrigin, Register, Timer } from 'claude-code';

import {
  classifyFailure,
  delayForAttempt,
  type FailureVerdict,
  parseDelays,
  resumePrompt,
  resumesInLastHour,
} from './vendored-modules/auto-resume/resume-policy';
import {
  type ResumePhase,
  serializeResumeStatus,
  SESSION_STATUS_DIRECTORY,
} from './vendored-modules/auto-resume/session-status';

/** The slash command that shows and controls the resume. */
const STATUS_COMMAND = 'auto-resume';

/** The waits before the first, second and later resumes in a row, in seconds. */
const DEFAULT_DELAYS_SECONDS: readonly number[] = [60, 180, 600];

/** How far apart StopFailure and the failed turn's end may arrive and still be paired. */
const PAIRING_WINDOW_MS = 30_000;

/** How many past resumes `/auto-resume` lists. */
const HISTORY_LIMIT = 10;

/** Prompt origins that are the person's own words. */
const HUMAN_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk'];

/** The user data area below the home directory, when the variable is not set. */
const USER_DATA_DIRECTORY = '.adf';

/** The launcher that runs a script of an installed pack, relative to the user data area. */
const LAUNCHER = 'bin/adf_launch.py';

/** The pack's script that removes the status files of sessions long gone, as the launcher takes it. */
const PRUNE_SCRIPT: readonly string[] = ['auto-resume', 'scripts/prune_sessions.py'];

/** The plugin's userConfig, defaults filled in. */
interface ResumeConfig {
  /** Whether resumes are scheduled at all; `/auto-resume on|off` flips it per session. */
  isEnabled: boolean;

  /** Waits before each resume in a row, in seconds. */
  delaysSeconds: readonly number[];

  /** Most resumes in a row before giving up. */
  maxConsecutive: number;

  /** Most resumes within any hour. */
  maxPerHour: number;

  /** Whether scheduling and giving up are announced with a toast. */
  shouldToast: boolean;
}

/** One failure as StopFailure reported it. */
interface RecordedFailure {
  /** The classification of the error word and details. */
  verdict: FailureVerdict;

  /** When it arrived. */
  atMs: number;
}

/** A resume waiting for its timer. */
interface PendingResume {
  /** The timer that will submit the prompt. */
  timer: Timer;

  /** The failure it resumes from. */
  label: string;

  /** When it will fire. */
  dueAtMs: number;
}

/** One line of the `/auto-resume` history. */
interface ResumeRecord {
  /** When the resume was scheduled or refused. */
  atMs: number;

  /** The failure's label. */
  label: string;

  /** What happened: submitted, cancelled, or why nothing was scheduled. */
  outcome: string;
}

/** Reads the options, falling back to the defaults for anything unset or invalid. */
function readConfig(options: PluginOptions): ResumeConfig {
  const enabled = options.enabled;
  const delays = options.delaysSeconds;
  const maxConsecutive = options.maxConsecutive;
  const maxPerHour = options.maxPerHour;
  const toast = options.toast;

  return {
    isEnabled: (typeof enabled === 'boolean' ? enabled : true),
    delaysSeconds: (typeof delays === 'string' ? parseDelays(delays, DEFAULT_DELAYS_SECONDS) : DEFAULT_DELAYS_SECONDS),
    maxConsecutive: (typeof maxConsecutive === 'number' && maxConsecutive > 0 ? maxConsecutive : 3),
    maxPerHour: (typeof maxPerHour === 'number' && maxPerHour > 0 ? maxPerHour : 6),
    shouldToast: (typeof toast === 'boolean' ? toast : true),
  };
}

// Options as register() received them, with the session's on/off applied.
let config: ResumeConfig = {
  isEnabled: true,
  delaysSeconds: DEFAULT_DELAYS_SECONDS,
  maxConsecutive: 3,
  maxPerHour: 6,
  shouldToast: true,
};

// The last StopFailure not yet paired with a failed turn.
let lastFailure: RecordedFailure | undefined;

// When the last main-loop turn ended on an error not yet paired with a StopFailure.
let lastErrorTurnAtMs: number | undefined;

// The resume waiting for its timer, if any.
let pending: PendingResume | undefined;

// Resumes submitted since the last turn that ended with an answer.
let consecutiveCount = 0;

// When each resume was submitted, for the hourly cap.
let resumedAtMs: number[] = [];

// The last few decisions, oldest first.
let history: ResumeRecord[] = [];

// When the current run of failures began; undefined once a turn ends with an answer.
let streakStartedAtMs: number | undefined;

// The phase last published, so idle is written only to replace a waiting or given-up file.
let publishedPhase: ResumePhase | undefined;

// The status writes, queued behind each other so an older one never lands last.
let publishQueue: Promise<unknown> = Promise.resolve();

// Whether this session already had the old status files removed.
let hasPruned = false;

/** Finds the framework's user data area, forward slashes, or undefined when the home is unknown. */
async function findUserDataDirectory($: EngineInterface): Promise<string | undefined> {
  // The variable that moves the user data area; the engine wants its name spelled at the call.
  const configured = await $.env.get('ADF_HOME');
  if (configured !== undefined && configured !== '') {
    return configured.replace(/\\/g, '/');
  }

  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'));

  return (home === undefined ? undefined : `${home.replace(/\\/g, '/')}/${USER_DATA_DIRECTORY}`);
}

/**
 * Has the pack remove the status files of sessions long gone, once per session
 * and only in a session that writes one itself: the folder grows by nothing else.
 * A file cannot be removed from here, so the pack's script does it.
 */
async function pruneOnce($: EngineInterface, userDataDirectory: string): Promise<void> {
  if (hasPruned) {
    return;
  }

  hasPruned = true;
  await $.process.run(['python', `${userDataDirectory}/${LAUNCHER}`, ...PRUNE_SCRIPT]).catch(() => undefined);
}

/**
 * Publishes this session's resume status to its file in the user data area,
 * for hosts such as Paseo that draw no toast. Never throws and never waits: a
 * failed write only leaves the file older. Idle is written only over a file that
 * said otherwise, so sessions that never failed leave no file.
 */
function publishStatus($: EngineInterface, phase: ResumePhase, label: string | null, dueAtMs: number | null): void {
  if (phase === 'idle' && (publishedPhase === undefined || publishedPhase === 'idle')) {
    return;
  }

  publishedPhase = phase;
  const attempt = consecutiveCount + 1;
  const startedAtMs = streakStartedAtMs;
  const write = async (): Promise<void> => {
    const userDataDirectory = await findUserDataDirectory($);
    if (userDataDirectory === undefined) {
      return;
    }

    const sessionId = await $.session.id();
    const text = serializeResumeStatus({
      session_id: sessionId,
      updated_at: new Date(await $.clock.now()).toISOString(),
      phase,
      label: (phase === 'idle' ? null : label),
      due_at: (dueAtMs === null ? null : new Date(dueAtMs).toISOString()),
      attempt,
      max_consecutive: config.maxConsecutive,
      streak_started_at: (phase === 'idle' || startedAtMs === undefined ? null : new Date(startedAtMs).toISOString()),
    });
    await $.fs.write(`${userDataDirectory}/${SESSION_STATUS_DIRECTORY}/${sessionId}.json`, text);
    await pruneOnce($, userDataDirectory);
  };

  publishQueue = publishQueue.then(write, write).catch(() => undefined);
}

/** Keeps the last few decisions for `/auto-resume`. */
function remember(record: ResumeRecord): void {
  history = [...history, record].slice(-HISTORY_LIMIT);
}

/** Shows a toast when the user wants them. */
function announce($: EngineInterface, text: string): void {
  if (config.shouldToast) {
    $.ui.toast(text, { timeoutMs: 8000 });
  }
}

/** Drops the pending resume, recording why. */
function cancelPending($: EngineInterface, reason: string, nowMs: number): void {
  if (pending === undefined) {
    return;
  }

  pending.timer.cancel();
  remember({ atMs: nowMs, label: pending.label, outcome: `cancelled (${reason})` });
  pending = undefined;
  announce($, `auto-resume: 予約していた再開を取り消しました（${reason}）`);
  publishStatus($, 'idle', null, null);
}

/** Submits the resume prompt once its wait is over. */
async function submitResume($: EngineInterface, label: string): Promise<void> {
  const nowMs = await $.clock.now();
  pending = undefined;
  consecutiveCount += 1;
  resumedAtMs = [...resumedAtMs, nowMs].filter((at) => nowMs - at < 60 * 60 * 1000);
  remember({ atMs: nowMs, label, outcome: 'submitted' });
  publishStatus($, 'idle', null, null);
  await $.prompt.submit({ text: resumePrompt(label) });
}

/** Schedules a resume for a paired failure, or says why it will not. */
function scheduleResume($: EngineInterface, verdict: FailureVerdict, nowMs: number): void {
  if (!verdict.shouldResume) {
    remember({ atMs: nowMs, label: verdict.label, outcome: 'not resumable' });

    return;
  }

  if (!config.isEnabled) {
    remember({ atMs: nowMs, label: verdict.label, outcome: 'skipped (off)' });

    return;
  }

  if (consecutiveCount >= config.maxConsecutive || resumesInLastHour(resumedAtMs, nowMs) >= config.maxPerHour) {
    remember({ atMs: nowMs, label: verdict.label, outcome: 'gave up (limit)' });
    announce($, 'auto-resume: API エラーが続いています。手動で再開してください');
    streakStartedAtMs ??= nowMs;
    publishStatus($, 'gave_up', verdict.label, null);

    return;
  }

  // A newer failure supersedes an older pending resume without announcing it.
  pending?.timer.cancel();
  streakStartedAtMs ??= nowMs;

  const delayMs = delayForAttempt(consecutiveCount, config.delaysSeconds);
  const attempt = consecutiveCount + 1;
  const timer = $.clock.after(delayMs, () => {
    submitResume($, verdict.label).catch(() => undefined);
  });
  pending = { timer, label: verdict.label, dueAtMs: nowMs + delayMs };
  remember({ atMs: nowMs, label: verdict.label, outcome: `scheduled in ${delayMs / 1000} s` });
  publishStatus($, 'waiting', verdict.label, nowMs + delayMs);
  announce(
    $,
    `auto-resume: API エラー（${verdict.label}）で停止しました。${delayMs / 1000} 秒後に自動で再開します` +
    `（${attempt}/${config.maxConsecutive}）。/auto-resume cancel で取り消し`,
  );
}

/** Pairs a StopFailure with a failed turn when both have arrived close together. */
function pairFailure($: EngineInterface, nowMs: number): void {
  if (lastFailure === undefined || lastErrorTurnAtMs === undefined) {
    return;
  }

  const isPaired = Math.abs(lastFailure.atMs - lastErrorTurnAtMs) <= PAIRING_WINDOW_MS;
  const verdict = lastFailure.verdict;
  lastFailure = undefined;
  lastErrorTurnAtMs = undefined;
  if (isPaired) {
    scheduleResume($, verdict, nowMs);
  }
}

/** Returns whether a prompt origin is the person typing. */
function isHumanOrigin(origin: PromptOrigin): boolean {
  return HUMAN_ORIGINS.includes(origin.kind);
}

/** Renders the `/auto-resume` report. */
function statusText(nowMs: number): string {
  const enabledState = (config.isEnabled ? 'on' : 'off');
  const pendingState = (
    pending === undefined ?
    'none' :
    `${pending.label}, in ${Math.max(0, Math.round((pending.dueAtMs - nowMs) / 1000))} s`
  );
  const lines = [
    `Auto-resume: ${enabledState}`,
    `Pending: ${pendingState}`,
    `In a row: ${consecutiveCount}/${config.maxConsecutive}, last hour: ` +
    `${resumesInLastHour(resumedAtMs, nowMs)}/${config.maxPerHour}`,
    (history.length === 0 ? 'History: none' : 'History:'),
  ];

  for (const record of history) {
    lines.push(`- ${new Date(record.atMs).toISOString()} ${record.label}: ${record.outcome}`);
  }

  return lines.join('\n');
}

export const register: Register = (on, options) => {
  config = readConfig(options);

  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        name: STATUS_COMMAND,
        description: 'Auto-resume: show the pending resume and history, or cancel / turn it on or off',
        argumentHint: 'cancel|on|off',
      });
    } catch {
      // The command is a convenience; resumes work without it.
    }

    return next(event);
  });

  on('session.end', async ($, event, next) => {
    try {
      cancelPending($, 'session ended', await $.clock.now());
    } catch {
      // Nothing left to cancel.
    }

    return next(event);
  });

  on('classic.StopFailure', async ($, event, next) => {
    try {
      const nowMs = await $.clock.now();
      lastFailure = { verdict: classifyFailure(event.error, event.error_details), atMs: nowMs };
      pairFailure($, nowMs);
    } catch {
      // Observation only.
    }

    return next(event);
  });

  on('turn.complete', async ($, event, next) => {
    try {
      if (event.agentId === undefined) {
        const nowMs = await $.clock.now();
        if (event.reason === 'error') {
          lastErrorTurnAtMs = nowMs;
          pairFailure($, nowMs);
        } else if (event.reason === 'answer') {
          consecutiveCount = 0;
          streakStartedAtMs = undefined;
          publishStatus($, 'idle', null, null);
        }
      }
    } catch {
      // Observation only.
    }

    return next(event);
  });

  // The person taking over drops a pending resume.
  on('prompt.submit', async ($, event, next) => {
    try {
      if (pending !== undefined && isHumanOrigin(event.origin)) {
        cancelPending($, 'new prompt', await $.clock.now());
      }
    } catch {
      // The prompt goes on regardless.
    }

    return next(event);
  });

  on('command.run', { command: STATUS_COMMAND }, async ($, event) => {
    const nowMs = await $.clock.now();
    const wanted = event.args.trim();

    if (wanted === 'cancel') {
      if (pending === undefined) {
        return { text: 'Auto-resume: nothing is pending.' };
      }

      cancelPending($, 'cancelled by command', nowMs);

      return { text: 'Auto-resume: the pending resume was cancelled.' };
    }

    if (wanted === 'on' || wanted === 'off') {
      config = { ...config, isEnabled: wanted === 'on' };
      if (!config.isEnabled) {
        cancelPending($, 'turned off', nowMs);
      }

      return { text: `Auto-resume: ${wanted} for this session.` };
    }

    return { text: statusText(nowMs) };
  });
};
