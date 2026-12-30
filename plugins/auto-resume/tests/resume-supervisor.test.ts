// Tests of running the resume and the scheduled messages for a host's agents,
// on ports that stand in for the host: a clock that only moves when told,
// timers it fires, files and usage in memory, and a record of what was sent and
// logged.
//
// Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-supervisor.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  createResumeSupervisor,
  MAX_TIMER_DELAY_MS,
  POST_RETRY_DELAY_MS,
  REPORT_WAIT_MS,
  RESTORE_DELAY_MS,
  type ResumeSupervisor,
  type ScheduledPostResult,
  type SupervisorPorts,
} from '../core/resume-supervisor.ts';
import { type ActiveTurnBehavior, MAX_SCHEDULED_POSTS_PER_AGENT, parseScheduledPosts } from '../core/scheduled-post.ts';
import { parseResumeStatus, type ResumeSessionStatus, serializeResumeStatus } from '../core/session-status.ts';
import type { UsageWindowReading } from '../core/usage-limit.ts';
import { SAMPLE_PROFILE, SAMPLE_PROVIDER_ID } from './sample-provider-profile.ts';

const AGENT = 'agent-1';

const SESSION = 'session-1';

/** The time every test starts at. */
const START_MS = Date.parse('2026-12-03T05:00:00.000Z');

/** One hour. */
const HOUR_MS = 60 * 60 * 1000;

/** One day. */
const DAY_MS = 24 * HOUR_MS;

/** A timer the supervisor asked for. */
interface Timer {
  /** When it fires. */
  dueAtMs: number;

  /** What it runs. */
  callback: () => void;

  /** Whether it was cancelled or has fired. */
  isDone: boolean;
}

/** One line the supervisor logged. */
interface LogLine {
  /** The agent it is about. */
  agent: string;

  /** The event's name. */
  event: string;

  /** The short detail. */
  detail: string;
}

/** One prompt the supervisor sent. */
interface SentPrompt {
  /** The agent it went to. */
  agent: string;

  /** The prompt. */
  prompt: string;

  /** What it was to do to a running turn. */
  activeTurnBehavior: ActiveTurnBehavior;

  /** When it was sent. */
  sentAtMs: number;
}

/** The host the supervisor runs on, and what it did to it. */
interface Host {
  /** The supervisor under test. */
  supervisor: ResumeSupervisor;

  /** The failure reports by session, as file texts. */
  reports: Map<string, string>;

  /** The status files by session, as file texts. */
  statuses: Map<string, string>;

  /** The files of scheduled messages by agent, as file texts. */
  postFiles: Map<string, string>;

  /** The settings file's text, or undefined when there is none. */
  settingsText: string | undefined;

  /** The name of the agents' provider, or undefined when the host does not know it. */
  providerId: string | undefined;

  /** The quota windows that apply to the agents, or undefined when the usage cannot be read. */
  usageWindows: UsageWindowReading[] | undefined;

  /** How many times the usage was read. */
  usageReads: number;

  /** The agents that are gone. */
  goneAgents: Set<string>;

  /** Whether the agent is in the middle of a turn. */
  isBusy: boolean;

  /** Whether sending fails. */
  isSendBroken: boolean;

  /** How many of the next sends fail. */
  sendFailuresLeft: number;

  /** The prompts sent. */
  sent: SentPrompt[];

  /** The waits the supervisor asked one timer for. */
  timerDelays: number[];

  /** The lines logged. */
  log: LogLine[];

  /** The time now. */
  nowMs(): number;

  /** Moves the clock on, firing the timers that come due and letting the supervisor's work settle. */
  advance(durationMs: number): Promise<void>;

  /** Leaves the harness's report of a failure at the given offset from now. */
  report(error: string, offsetMs?: number, message?: string): void;

  /** The phase the session's status file holds, or undefined without a file. */
  phase(): string | undefined;

  /** The names of the events logged, in order. */
  events(): string[];
}

/** Lets every promise that is ready run. */
async function settle(): Promise<void> {
  for (let round = 0; round < 40; round += 1) {
    await Promise.resolve();
  }
}

/** Builds a host with no failures, the default settings, an unreadable usage and an idle agent. */
function createHost(): Host {
  let nowMs = START_MS;
  const timers: Timer[] = [];
  const sleepers: { wakeAtMs: number; wake: () => void }[] = [];

  const host: Host = {
    supervisor: undefined as unknown as ResumeSupervisor,
    reports: new Map(),
    statuses: new Map(),
    postFiles: new Map(),
    settingsText: undefined,
    providerId: SAMPLE_PROVIDER_ID,
    usageWindows: undefined,
    usageReads: 0,
    goneAgents: new Set(),
    isBusy: false,
    isSendBroken: false,
    sendFailuresLeft: 0,
    sent: [],
    timerDelays: [],
    log: [],
    nowMs: () => nowMs,
    async advance(durationMs) {
      const endMs = nowMs + durationMs;
      await settle();
      for (;;) {
        const dueTimers = timers.filter((timer) => !timer.isDone && timer.dueAtMs <= endMs);
        const dueSleepers = sleepers.filter((sleeper) => sleeper.wakeAtMs <= endMs);
        const nextMs = Math.min(
          ...dueTimers.map((timer) => timer.dueAtMs),
          ...dueSleepers.map((sleeper) => sleeper.wakeAtMs),
        );
        if (!Number.isFinite(nextMs)) {
          break;
        }

        nowMs = nextMs;
        for (const timer of dueTimers.filter((due) => due.dueAtMs === nextMs)) {
          if (!timer.isDone) {
            timer.isDone = true;
            timer.callback();
          }
        }

        for (const sleeper of dueSleepers.filter((due) => due.wakeAtMs === nextMs)) {
          sleepers.splice(sleepers.indexOf(sleeper), 1);
          sleeper.wake();
        }

        await settle();
      }

      nowMs = endMs;
      await settle();
    },
    report(error, offsetMs = 0, message) {
      const report = {
        session_id: SESSION,
        reported_at: new Date(nowMs + offsetMs).toISOString(),
        error,
        details: null,
        message: message ?? null,
      };
      host.reports.set(SESSION, JSON.stringify(report));
    },
    phase() {
      const fileText = host.statuses.get(SESSION);

      return (fileText === undefined ? undefined : parseResumeStatus(fileText)?.phase);
    },
    events() {
      return host.log.map((line) => line.event);
    },
  };

  const ports: SupervisorPorts = {
    now: () => nowMs,
    schedule(delayMs, callback) {
      host.timerDelays.push(delayMs);
      const timer: Timer = { dueAtMs: nowMs + delayMs, callback, isDone: false };
      timers.push(timer);

      return () => {
        timer.isDone = true;
      };
    },
    wait(delayMs) {
      return new Promise<void>((resolve) => {
        sleepers.push({ wakeAtMs: nowMs + delayMs, wake: resolve });
      });
    },
    async readFailureReport(sessionId) {
      return host.reports.get(sessionId);
    },
    async readSettings() {
      return host.settingsText;
    },
    async writeStatus(sessionId, fileText) {
      host.statuses.set(sessionId, fileText);
    },
    async readStatusFiles() {
      return [...host.statuses.values()];
    },
    async providerOf() {
      return host.providerId;
    },
    async readUsageWindows() {
      host.usageReads += 1;

      return host.usageWindows;
    },
    async agentExists(agent) {
      return !host.goneAgents.has(agent);
    },
    async isBusy() {
      return host.isBusy;
    },
    async send(agent, prompt, activeTurnBehavior) {
      if (host.isSendBroken) {
        throw new Error('the host could not send');
      }

      if (host.sendFailuresLeft > 0) {
        host.sendFailuresLeft -= 1;
        throw new Error('the host lost the agent');
      }

      host.sent.push({ agent, prompt, activeTurnBehavior, sentAtMs: nowMs });
    },
    async writeScheduledPosts(agent, fileText) {
      host.postFiles.set(agent, fileText);
    },
    async removeScheduledPosts(agent) {
      host.postFiles.delete(agent);
    },
    async readScheduledPostFiles() {
      return [...host.postFiles.entries()].map(([agent, fileText]) => ({ agent, fileText }));
    },
    log(agent, event, detail) {
      host.log.push({ agent, event, detail });
    },
  };
  host.supervisor = createResumeSupervisor(ports, [SAMPLE_PROFILE]);

  return host;
}

/** Fails a turn whose report the harness has already left, and lets the decision settle. */
async function failTurn(host: Host, turnId: string, error = 'overloaded'): Promise<void> {
  host.report(error);
  await host.supervisor.turnFailed(AGENT, SESSION, turnId);
  await settle();
}

/** Fails a turn the harness leaves no report of, and waits until the supervisor stops looking for one. */
async function failTurnUnreported(host: Host, turnId: string): Promise<void> {
  const deciding = host.supervisor.turnFailed(AGENT, SESSION, turnId);
  await host.advance(REPORT_WAIT_MS + 1000);
  await deciding;
}

/** Returns a used-up window that starts over after the given wait from the host's time. */
function usedUpWindow(host: Host, resetInMs: number, id = 'five_hour'): UsageWindowReading {
  return { id, label: 'Session', usedPct: 100, resetsAt: new Date(host.nowMs() + resetInMs).toISOString() };
}

/** Returns the message a scheduling came to, failing the test when it was refused. */
function scheduledPostOf(result: ScheduledPostResult): { id: string; dueAtMs: number } {
  assert.ok(result.kind === 'scheduled', `refused: ${result.kind === 'rejected' ? result.reason : ''}`);

  return result.post;
}

describe('a completed turn that may carry a failure', () => {
  test('waits for reset when the hook reported a limit during the turn', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 3 * HOUR_MS)];
    host.report('rate_limit', -2000);

    await host.supervisor.checkCompletedTurn(AGENT, SESSION, 'turn-1', host.nowMs() - 5000);

    assert.equal(host.phase(), 'waiting');
    assert.ok(host.log[0]?.detail.startsWith('usage_limit in 10860 s'));
  });

  test('ignores an exhausted window without a report from this turn', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, HOUR_MS)];
    host.report('rate_limit', -2000);

    await host.supervisor.checkCompletedTurn(AGENT, SESSION, 'turn-2', host.nowMs() - 1000);

    assert.equal(host.usageReads, 0);
    assert.deepEqual(host.events(), []);
  });
});

describe('a failed turn the harness reported', () => {
  test('is resumed after the first wait, with a prompt that names the failure', async () => {
    const host = createHost();

    await failTurn(host, 'turn-1');

    assert.deepEqual(host.events(), ['scheduled']);
    assert.equal(host.phase(), 'waiting');
    await host.advance(59_000);
    assert.equal(host.sent.length, 0);
    await host.advance(1000);
    assert.equal(host.sent.length, 1);
    assert.equal(host.sent[0]?.agent, AGENT);
    assert.ok(host.sent[0]?.prompt.includes('overloaded'));
    assert.deepEqual(host.events(), ['scheduled', 'sent']);
    assert.equal(host.phase(), 'idle');
  });

  test('is paired with a report that arrives after the turn ended', async () => {
    const host = createHost();

    const deciding = host.supervisor.turnFailed(AGENT, SESSION, 'turn-1');
    await host.advance(1000);
    assert.deepEqual(host.events(), []);
    host.report('server_error');
    await host.advance(1000);
    await deciding;

    assert.deepEqual(host.events(), ['scheduled']);
    assert.ok(host.log[0]?.detail.startsWith('server_error in 60 s 1/3'));
  });

  test('reads the failure\'s name out of the harness\'s own error line', async () => {
    const host = createHost();
    host.report('server_error', 0, 'API Error: 529 Overloaded. This is a server-side issue.');

    await host.supervisor.turnFailed(AGENT, SESSION, 'turn-1');

    assert.ok(host.log[0]?.detail.startsWith('overloaded in 60 s'));
  });

  test('waits longer for each resume in a row and gives up at the limit', async () => {
    const host = createHost();

    await failTurn(host, 'turn-1');
    await host.advance(60_000);
    await failTurn(host, 'turn-2');
    await host.advance(179_000);
    assert.equal(host.sent.length, 1);
    await host.advance(1000);
    assert.equal(host.sent.length, 2);
    await failTurn(host, 'turn-3');
    await host.advance(600_000);
    assert.equal(host.sent.length, 3);
    await failTurn(host, 'turn-4');

    assert.deepEqual(host.events(), ['scheduled', 'sent', 'scheduled', 'sent', 'scheduled', 'sent', 'gave-up']);
    assert.equal(host.phase(), 'gave_up');
    await host.advance(3_600_000);
    assert.equal(host.sent.length, 3);
  });

  test('starts over once a turn ends with an answer', async () => {
    const host = createHost();

    await failTurn(host, 'turn-1');
    await host.advance(60_000);
    host.supervisor.turnStarted(AGENT);
    host.supervisor.turnCompleted(AGENT);
    await settle();
    await failTurn(host, 'turn-3');

    assert.ok(host.log[host.log.length - 1]?.detail.startsWith('overloaded in 60 s 1/3'));
  });

  test('is handled once when the host reports the same turn twice', async () => {
    const host = createHost();

    await failTurn(host, 'turn-1');
    await failTurn(host, 'turn-1');

    assert.deepEqual(host.events(), ['scheduled']);
  });
});

describe('a failed turn that is not resumed', () => {
  test('is left alone without a report from the harness', async () => {
    const host = createHost();

    const deciding = host.supervisor.turnFailed(AGENT, SESSION, 'turn-1');
    await host.advance(REPORT_WAIT_MS + 1000);
    await deciding;

    assert.deepEqual(host.log.map((line) => line.detail), ['no report from the harness']);
    assert.equal(host.phase(), undefined);
    await host.advance(3_600_000);
    assert.equal(host.sent.length, 0);
  });

  test('is left alone when the only report is of an earlier failure', async () => {
    const host = createHost();
    host.report('overloaded', -10 * 60 * 1000);

    const deciding = host.supervisor.turnFailed(AGENT, SESSION, 'turn-1');
    await host.advance(REPORT_WAIT_MS + 1000);
    await deciding;

    assert.deepEqual(host.log.map((line) => line.detail), ['no report from the harness']);
  });

  test('is not paired with the report of the failure before it', async () => {
    const host = createHost();
    host.settingsText = JSON.stringify({ delaysSeconds: [10] });
    await failTurn(host, 'turn-1', 'overloaded');
    await host.advance(10_000);
    assert.equal(host.sent.length, 1);

    // The resume's own turn fails ten seconds later; the session's file still holds the first report.
    const deciding = host.supervisor.turnFailed(AGENT, SESSION, 'turn-2');
    await host.advance(1000);
    assert.deepEqual(host.events(), ['scheduled', 'sent']);
    host.report('authentication_failed');
    await host.advance(1000);
    await deciding;

    assert.deepEqual(host.events(), ['scheduled', 'sent', 'not-resumable']);
  });

  test('is left alone when no report follows the one of the failure before it', async () => {
    const host = createHost();
    host.settingsText = JSON.stringify({ delaysSeconds: [10] });
    await failTurn(host, 'turn-1');
    await host.advance(10_000);

    const deciding = host.supervisor.turnFailed(AGENT, SESSION, 'turn-2');
    await host.advance(REPORT_WAIT_MS + 1000);
    await deciding;

    assert.equal(host.log[host.log.length - 1]?.detail, 'no report from the harness');
    assert.equal(host.sent.length, 1);
  });

  test('is left alone without a session to look the report up by', async () => {
    const host = createHost();

    await host.supervisor.turnFailed(AGENT, undefined, 'turn-1');

    assert.deepEqual(host.events(), ['failed']);
    assert.equal(host.sent.length, 0);
  });

  test('is left alone when a retry cannot get past the failure', async () => {
    const host = createHost();

    await failTurn(host, 'turn-1', 'authentication_failed');

    assert.deepEqual(host.events(), ['not-resumable']);
    assert.equal(host.phase(), undefined);
  });

  test('is only logged while resumes are turned off', async () => {
    const host = createHost();
    host.settingsText = JSON.stringify({ enabled: false });

    await failTurn(host, 'turn-1');
    await host.advance(3_600_000);

    assert.deepEqual(host.events(), ['off']);
    assert.equal(host.sent.length, 0);
  });

  test('is left alone when a new turn started before the report came', async () => {
    const host = createHost();

    const deciding = host.supervisor.turnFailed(AGENT, SESSION, 'turn-1');
    await host.advance(500);
    host.supervisor.turnStarted(AGENT);
    host.report('overloaded');
    await host.advance(1000);
    await deciding;

    assert.deepEqual(host.log.map((line) => line.detail), ['a new turn started before the failure was decided']);
    assert.equal(host.sent.length, 0);
  });
});

describe('a pending resume', () => {
  test('keeps one quota reset through autonomous notifications', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, HOUR_MS)];
    await failTurn(host, 'turn-1', 'rate_limit');

    await host.advance(49);
    host.supervisor.turnStarted(AGENT, true);
    host.supervisor.turnCompleted(AGENT, true);
    await settle();
    assert.equal(host.phase(), 'waiting');
    await host.advance(HOUR_MS);
    assert.equal(host.sent.length, 0);
    await host.advance(60_000);
    assert.equal(host.sent.length, 1);
    assert.deepEqual(host.events(), ['scheduled', 'sent']);
  });

  test('a foreground turn still cancels a quota reset after a notification', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, HOUR_MS)];
    await failTurn(host, 'turn-1', 'rate_limit');

    host.supervisor.turnStarted(AGENT, true);
    await settle();
    assert.equal(host.phase(), 'waiting');
    host.supervisor.turnStarted(AGENT);
    await host.advance(2 * HOUR_MS);
    assert.deepEqual(host.events(), ['scheduled', 'cancelled']);
    assert.equal(host.sent.length, 0);
  });

  test('is dropped when a new turn starts', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');

    host.supervisor.turnStarted(AGENT);
    await host.advance(3_600_000);

    assert.deepEqual(host.events(), ['scheduled', 'cancelled']);
    assert.equal(host.sent.length, 0);
    assert.equal(host.phase(), 'idle');
  });

  test('is dropped on request, and a second request finds nothing', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');

    assert.equal(host.supervisor.cancel(AGENT, 'cancelled by a person'), true);
    assert.equal(host.supervisor.cancel(AGENT, 'cancelled by a person'), false);
    assert.equal(host.supervisor.cancel('another-agent', 'cancelled by a person'), false);
    await host.advance(3_600_000);

    assert.equal(host.sent.length, 0);
    assert.equal(host.log[1]?.detail, 'cancelled by a person');
  });

  test('is dropped when the agent is gone', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');

    host.supervisor.agentGone(AGENT);
    await host.advance(3_600_000);

    assert.equal(host.sent.length, 0);
    assert.equal(host.phase(), 'idle');
  });

  test('is dropped when its time comes while a turn is running', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');
    host.isBusy = true;

    await host.advance(60_000);

    assert.deepEqual(host.events(), ['scheduled', 'cancelled']);
    assert.equal(host.log[1]?.detail, 'a turn is running');
    assert.equal(host.sent.length, 0);
  });

  test('is dropped when resumes were turned off while it waited', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');
    host.settingsText = JSON.stringify({ enabled: false });

    await host.advance(60_000);

    assert.equal(host.log[1]?.detail, 'resumes were turned off');
    assert.equal(host.sent.length, 0);
  });

  test('is replaced by a newer failure of the same agent', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');
    await host.advance(30_000);

    await failTurn(host, 'turn-2');
    await host.advance(59_000);
    assert.equal(host.sent.length, 0);
    await host.advance(1000);

    assert.equal(host.sent.length, 1);
  });

  test('counts as a resume even when the host could not send it', async () => {
    const host = createHost();
    host.isSendBroken = true;
    await failTurn(host, 'turn-1');

    await host.advance(60_000);

    assert.deepEqual(host.events(), ['scheduled', 'sent', 'not-sent']);
    assert.equal(host.phase(), 'idle');
  });

  test('is never sent after the supervisor stopped', async () => {
    const host = createHost();
    await failTurn(host, 'turn-1');

    host.supervisor.stop();
    await host.advance(3_600_000);

    assert.equal(host.sent.length, 0);
  });
});

describe('the settings', () => {
  test('set the wait and the limit of the next failure', async () => {
    const host = createHost();
    host.settingsText = JSON.stringify({ delaysSeconds: [5], maxConsecutive: 1 });

    await failTurn(host, 'turn-1');
    await host.advance(5000);
    await failTurn(host, 'turn-2');

    assert.deepEqual(host.events(), ['scheduled', 'sent', 'gave-up']);
    assert.ok(host.log[0]?.detail.startsWith('overloaded in 5 s 1/1'));
  });
});

describe('a turn stopped at a used-up quota', () => {
  test('is resumed a minute after the reset when the harness named a usage limit', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 5 * HOUR_MS)];

    await failTurn(host, 'turn-1', 'rate_limit');

    assert.deepEqual(host.events(), ['scheduled']);
    assert.ok(host.log[0]?.detail.startsWith('usage_limit in 18060 s 1/3'));
    const status = parseResumeStatus(host.statuses.get(SESSION) ?? '');
    assert.equal(status?.label, 'usage_limit');
    assert.equal(status?.agent_id, AGENT);
    assert.equal(status?.due_at, new Date(START_MS + (5 * HOUR_MS) + 60_000).toISOString());
    await host.advance((5 * HOUR_MS) + 59_000);
    assert.equal(host.sent.length, 0);
    await host.advance(1000);
    assert.equal(host.sent.length, 1);
    assert.ok(host.sent[0]?.prompt.includes('利用上限で中断'));
  });

  test('is resumed at the reset without a report from the harness', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 5 * HOUR_MS)];

    await failTurnUnreported(host, 'turn-1');

    assert.deepEqual(host.events(), ['scheduled']);
    assert.ok(host.log[0]?.detail.startsWith('usage_limit in 18055 s 1/3'));
    assert.ok(host.log[0]?.detail.endsWith('no report, usage exhausted'));
    assert.equal(host.phase(), 'waiting');
  });

  test('logs whether the usage was read and what it said', async () => {
    const unreadable = createHost();
    unreadable.usageWindows = undefined;
    await failTurn(unreadable, 'turn-1', 'rate_limit');

    const clear = createHost();
    clear.usageWindows = [{ id: 'five_hour', usedPct: 40 }];
    await failTurn(clear, 'turn-1', 'rate_limit');

    const transient = createHost();
    await failTurn(transient, 'turn-1', 'overloaded');

    assert.ok(unreadable.log[0]?.detail.endsWith('usage unreadable'));
    assert.ok(clear.log[0]?.detail.endsWith('usage clear'));
    assert.ok(transient.log[0]?.detail.endsWith('usage not read'));
  });

  test('is a short rate limit, resumed after the first wait, when no quota is used up', async () => {
    const host = createHost();
    host.usageWindows = [{ id: 'five_hour', usedPct: 40, resetsAt: new Date(START_MS + HOUR_MS).toISOString() }];

    await failTurn(host, 'turn-1', 'rate_limit');

    assert.ok(host.log[0]?.detail.startsWith('rate_limit in 60 s 1/3'));
  });

  test('is left alone when the usage cannot be read and the harness named a usage limit', async () => {
    const host = createHost();

    await failTurn(host, 'turn-1', 'rate_limit');

    assert.deepEqual(host.events(), ['not-resumable']);
    assert.equal(host.usageReads, 1);
  });

  test('is left alone when the usage limit is turned off as a whole or for the provider', async () => {
    const settingsTexts = [
      JSON.stringify({ usageLimit: { enabled: false } }),
      JSON.stringify({ providers: { [SAMPLE_PROVIDER_ID]: { usageLimit: false } } }),
    ];
    for (const settingsText of settingsTexts) {
      const host = createHost();
      host.settingsText = settingsText;
      host.usageWindows = [usedUpWindow(host, 5 * HOUR_MS)];

      await failTurn(host, 'turn-1', 'rate_limit');

      assert.deepEqual(host.events(), ['not-resumable'], settingsText);
      assert.equal(host.usageReads, 0, settingsText);
    }
  });

  test('does not read the usage for a failure the words already call transient', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 5 * HOUR_MS)];

    await failTurn(host, 'turn-1', 'overloaded');

    assert.ok(host.log[0]?.detail.startsWith('overloaded in 60 s'));
    assert.equal(host.usageReads, 0);
  });

  test('is told by the usage alone for a provider no profile names', async () => {
    const host = createHost();
    host.providerId = 'other-provider';

    await failTurn(host, 'turn-1', 'overloaded');
    assert.deepEqual(host.events(), ['not-resumable']);

    host.usageWindows = [usedUpWindow(host, HOUR_MS)];
    await host.advance(1000);
    await failTurn(host, 'turn-2', 'overloaded');
    assert.deepEqual(host.events(), ['not-resumable', 'not-resumable']);

    await failTurnUnreported(host, 'turn-3');
    assert.deepEqual(host.events(), ['not-resumable', 'not-resumable', 'scheduled']);
    assert.ok(host.log[2]?.detail.startsWith('usage_limit'));
  });

  test('waits for a reset weeks away with timers no longer than the platform allows', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 30 * DAY_MS, 'weekly')];

    await failTurn(host, 'turn-1', 'rate_limit');
    await host.advance((30 * DAY_MS) + 59_000);
    assert.equal(host.sent.length, 0);
    await host.advance(1000);

    assert.equal(host.sent.length, 1);
    assert.ok(host.timerDelays.length > 1);
    assert.ok(host.timerDelays.every((delayMs) => delayMs <= MAX_TIMER_DELAY_MS));
  });
});

describe('a scheduled message', () => {
  const TEXT = 'ビルドの結果を確認して';

  test('is sent at its time, kept in the agent\'s file until then, and never logged', async () => {
    const host = createHost();

    const post = scheduledPostOf(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' }));
    await settle();

    assert.equal(post.dueAtMs, START_MS + (30 * 60_000));
    assert.deepEqual(host.supervisor.listScheduledPosts(AGENT).map((listed) => listed.text), [TEXT]);
    assert.equal(parseScheduledPosts(host.postFiles.get(AGENT) ?? '')?.[0]?.text, TEXT);
    await host.advance((30 * 60_000) - 1);
    assert.equal(host.sent.length, 0);
    await host.advance(1);

    assert.deepEqual(host.sent, [
      { agent: AGENT, prompt: TEXT, activeTurnBehavior: 'queue', sentAtMs: START_MS + (30 * 60_000) },
    ]);
    assert.equal(host.postFiles.has(AGENT), false);
    assert.deepEqual(host.supervisor.listScheduledPosts(AGENT), []);
    assert.deepEqual(host.events(), ['post-scheduled', 'post-sent']);
    assert.ok(host.log.every((line) => !line.detail.includes(TEXT)));
  });

  test('stops a running turn when asked to, at a time of day in the person\'s time zone', async () => {
    const host = createHost();

    await host.supervisor.schedulePost(AGENT, {
      text: TEXT,
      when: '15:00',
      utcOffsetMinutes: 9 * 60,
      activeTurnBehavior: 'interrupt',
    });
    await host.advance(HOUR_MS);

    assert.equal(host.sent[0]?.activeTurnBehavior, 'interrupt');
    assert.equal(host.sent[0]?.sentAtMs, START_MS + HOUR_MS);
  });

  test('goes out in the order of the times, and of scheduling for the same time', async () => {
    const host = createHost();

    await host.supervisor.schedulePost(AGENT, { text: 'third', when: '2h' });
    await host.supervisor.schedulePost(AGENT, { text: 'first', when: '1h' });
    await host.supervisor.schedulePost(AGENT, { text: 'second', when: START_MS + HOUR_MS });
    const listedTexts = host.supervisor.listScheduledPosts(AGENT).map((listed) => listed.text);
    assert.deepEqual(listedTexts, ['first', 'second', 'third']);
    await host.advance(2 * HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => sent.prompt), ['first', 'second', 'third']);
  });

  test('at the reset is due a minute after the latest reset of the used-up quota', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 3 * HOUR_MS), usedUpWindow(host, 2 * HOUR_MS, 'other')];

    const post = scheduledPostOf(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: 'reset' }));

    assert.equal(post.dueAtMs, START_MS + (3 * HOUR_MS) + 60_000);
  });

  test('at the reset is refused when no quota is used up or the usage cannot be read', async () => {
    const host = createHost();

    assert.deepEqual(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: 'reset' }), {
      kind: 'rejected',
      reason: 'no-usage-limit',
    });
    host.usageWindows = [{ id: 'five_hour', usedPct: 99 }];
    assert.deepEqual(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: 'reset' }), {
      kind: 'rejected',
      reason: 'no-usage-limit',
    });
  });

  test('is refused without a message, without a time to come, or past the most an agent may have', async () => {
    const host = createHost();
    const reasonOf = async (text: string, when: string | number): Promise<string> => {
      const result = await host.supervisor.schedulePost(AGENT, { text, when });

      return (result.kind === 'rejected' ? result.reason : 'scheduled');
    };

    assert.equal(await reasonOf('  \n ', '30m'), 'empty-text');
    assert.equal(await reasonOf(TEXT, 'soon'), 'invalid-time');
    assert.equal(await reasonOf(TEXT, START_MS), 'invalid-time');
    assert.equal(await reasonOf(TEXT, Number.NaN), 'invalid-time');
    for (let index = 0; index < MAX_SCHEDULED_POSTS_PER_AGENT; index += 1) {
      assert.equal(await reasonOf(`${TEXT} ${index}`, '1h'), 'scheduled');
    }

    assert.equal(await reasonOf(TEXT, '1h'), 'too-many');
    assert.equal(host.supervisor.listScheduledPosts(AGENT).length, MAX_SCHEDULED_POSTS_PER_AGENT);
  });

  test('is not sent once cancelled, and a second cancel finds nothing', async () => {
    const host = createHost();
    const post = scheduledPostOf(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' }));

    assert.equal(host.supervisor.cancelScheduledPost(AGENT, post.id), true);
    assert.equal(host.supervisor.cancelScheduledPost(AGENT, post.id), false);
    assert.equal(host.supervisor.cancelScheduledPost('another-agent', post.id), false);
    await host.advance(HOUR_MS);

    assert.equal(host.sent.length, 0);
    assert.equal(host.postFiles.has(AGENT), false);
    assert.deepEqual(host.events(), ['post-scheduled', 'post-cancelled']);
  });

  test('is dropped at its time when the agent is gone', async () => {
    const host = createHost();
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' });

    host.supervisor.agentGone(AGENT);
    host.goneAgents.add(AGENT);
    await host.advance(HOUR_MS);

    assert.equal(host.sent.length, 0);
    assert.equal(host.postFiles.has(AGENT), false);
    assert.equal(host.log[1]?.event, 'post-dropped');
    assert.ok(host.log[1]?.detail.endsWith('the agent is gone'));
  });

  test('is still sent when the agent went away and came back before its time', async () => {
    const host = createHost();
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' });

    host.supervisor.agentGone(AGENT);
    await host.advance(HOUR_MS);

    assert.equal(host.sent.length, 1);
  });

  test('is tried once more a minute after it could not be sent', async () => {
    const host = createHost();
    host.sendFailuresLeft = 1;
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' });

    await host.advance(30 * 60_000);
    assert.equal(host.sent.length, 0);
    await host.advance(POST_RETRY_DELAY_MS);

    assert.equal(host.sent[0]?.sentAtMs, START_MS + (30 * 60_000) + POST_RETRY_DELAY_MS);
    assert.deepEqual(host.events(), ['post-scheduled', 'post-not-sent', 'post-sent']);
  });

  test('is dropped when it could not be sent twice', async () => {
    const host = createHost();
    host.sendFailuresLeft = 2;
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' });

    await host.advance(HOUR_MS);

    assert.equal(host.sent.length, 0);
    assert.equal(host.postFiles.has(AGENT), false);
    assert.deepEqual(host.events(), ['post-scheduled', 'post-not-sent', 'post-dropped']);
  });

  test('goes in place of a resume due at the same time that was scheduled first', async () => {
    const host = createHost();
    host.usageWindows = [usedUpWindow(host, 2 * HOUR_MS)];
    await failTurn(host, 'turn-1', 'rate_limit');

    scheduledPostOf(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: 'reset' }));
    await host.advance(3 * HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => sent.prompt), [TEXT]);
    assert.ok(host.log.some((line) => line.event === 'cancelled' && line.detail === 'a scheduled post goes first'));
    assert.equal(host.phase(), 'idle');
  });

  test('goes in place of a resume due at the same time that was scheduled after it', async () => {
    const host = createHost();
    const dueAtMs = START_MS + (2 * HOUR_MS) + 60_000;
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: dueAtMs });
    host.usageWindows = [usedUpWindow(host, 2 * HOUR_MS)];
    await failTurn(host, 'turn-1', 'rate_limit');

    await host.advance(3 * HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => sent.prompt), [TEXT]);
    assert.equal(host.events().filter((event) => event === 'cancelled').length, 1);
    assert.equal(host.phase(), 'idle');
  });

  test('drops a resume still waiting once it is sent, and leaves a later resume to its own time', async () => {
    const host = createHost();
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' });
    await failTurn(host, 'turn-1');

    await host.advance(HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => sent.prompt), [host.sent[0]?.prompt ?? '', TEXT]);
    assert.ok(host.sent[0]?.prompt.includes('overloaded'));
  });

  test('is never sent after the supervisor stopped, and is not scheduled then', async () => {
    const host = createHost();
    await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' });

    host.supervisor.stop();
    await host.advance(HOUR_MS);

    assert.equal(host.sent.length, 0);
    assert.deepEqual(await host.supervisor.schedulePost(AGENT, { text: TEXT, when: '30m' }), {
      kind: 'rejected',
      reason: 'stopped',
    });
  });
});

describe('a restore', () => {
  /** Returns the text of a status file the supervisor left before it stopped, with some fields replaced. */
  function statusText(fields: Partial<ResumeSessionStatus>): string {
    return serializeResumeStatus({
      session_id: SESSION,
      agent_id: AGENT,
      updated_at: new Date(START_MS - 60_000).toISOString(),
      phase: 'waiting',
      label: 'usage_limit',
      due_at: new Date(START_MS + (2 * HOUR_MS)).toISOString(),
      attempt: 1,
      max_consecutive: 3,
      streak_started_at: new Date(START_MS - 60_000).toISOString(),
      ...fields,
    });
  }

  /** Returns the text of an agent's file of messages: one at each of the given times. */
  function postFileText(dueTimesMs: number[]): string {
    const posts = dueTimesMs.map((dueAtMs, index) => ({
      id: `post-${index}`,
      text: `message ${index}`,
      due_at: new Date(dueAtMs).toISOString(),
      active_turn_behavior: 'queue',
      created_at: new Date(START_MS - DAY_MS).toISOString(),
    }));

    return JSON.stringify({ agent_id: AGENT, updated_at: new Date(START_MS - DAY_MS).toISOString(), posts });
  }

  test('sends a waiting resume at its time', async () => {
    const host = createHost();
    host.statuses.set(SESSION, statusText({}));

    await host.supervisor.restore();
    await host.advance((2 * HOUR_MS) - 1);
    assert.equal(host.sent.length, 0);
    await host.advance(1);

    assert.equal(host.sent.length, 1);
    assert.ok(host.sent[0]?.prompt.includes('利用上限で中断'));
    assert.deepEqual(host.events(), ['restored', 'sent']);
    assert.equal(host.phase(), 'idle');
  });

  test('sends a resume whose time passed while stopped half a minute after the restore', async () => {
    const host = createHost();
    host.statuses.set(SESSION, statusText({ due_at: new Date(START_MS - HOUR_MS).toISOString() }));

    await host.supervisor.restore();
    await settle();
    const restoredDueAt = parseResumeStatus(host.statuses.get(SESSION) ?? '')?.due_at;
    assert.equal(restoredDueAt, new Date(START_MS + RESTORE_DELAY_MS).toISOString());
    await host.advance(RESTORE_DELAY_MS - 1);
    assert.equal(host.sent.length, 0);
    await host.advance(1);

    assert.equal(host.sent.length, 1);
  });

  test('carries on with the count of the run it restores', async () => {
    const host = createHost();
    host.settingsText = JSON.stringify({ delaysSeconds: [5] });
    host.statuses.set(SESSION, statusText({ attempt: 3, due_at: new Date(START_MS + 1000).toISOString() }));

    await host.supervisor.restore();
    await host.advance(RESTORE_DELAY_MS);
    await failTurn(host, 'turn-1');

    assert.deepEqual(host.events(), ['restored', 'sent', 'gave-up']);
  });

  test('marks the session idle when the agent is gone, and sends nothing', async () => {
    const host = createHost();
    host.statuses.set(SESSION, statusText({}));
    host.goneAgents.add(AGENT);

    await host.supervisor.restore();
    await host.advance(3 * HOUR_MS);

    assert.equal(host.phase(), 'idle');
    assert.equal(host.sent.length, 0);
    assert.deepEqual(host.events(), ['restore-dropped']);
  });

  test('leaves a status of an older writer, without the agent, alone', async () => {
    const host = createHost();
    const fields: Record<string, unknown> = JSON.parse(statusText({}));
    delete fields.agent_id;
    const fileText = JSON.stringify(fields);
    host.statuses.set(SESSION, fileText);

    await host.supervisor.restore();
    await host.advance(3 * HOUR_MS);

    assert.equal(host.statuses.get(SESSION), fileText);
    assert.equal(host.sent.length, 0);
    assert.deepEqual(host.events(), []);
  });

  test('writes the session idle once a run that gave up ends with an answer', async () => {
    const host = createHost();
    host.statuses.set(SESSION, statusText({ phase: 'gave_up', due_at: null, attempt: 4 }));

    await host.supervisor.restore();
    host.supervisor.turnCompleted(AGENT);
    await settle();

    assert.equal(host.phase(), 'idle');
  });

  test('sends the messages of the agents still there, those whose time passed half a minute after it', async () => {
    const host = createHost();
    host.postFiles.set(AGENT, postFileText([START_MS - HOUR_MS, START_MS + HOUR_MS]));

    await host.supervisor.restore();
    assert.equal(host.supervisor.listScheduledPosts(AGENT).length, 2);
    await host.advance(RESTORE_DELAY_MS);
    assert.deepEqual(host.sent.map((sent) => sent.prompt), ['message 0']);
    await host.advance(HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => [sent.prompt, sent.sentAtMs]), [
      ['message 0', START_MS + RESTORE_DELAY_MS],
      ['message 1', START_MS + HOUR_MS],
    ]);
    assert.equal(host.postFiles.has(AGENT), false);
  });

  test('drops the messages of an agent that is gone, with its file', async () => {
    const host = createHost();
    host.postFiles.set(AGENT, postFileText([START_MS + HOUR_MS]));
    host.goneAgents.add(AGENT);

    await host.supervisor.restore();
    await host.advance(2 * HOUR_MS);

    assert.equal(host.sent.length, 0);
    assert.equal(host.postFiles.has(AGENT), false);
    assert.deepEqual(host.log.map((line) => [line.event, line.detail]), [['posts-dropped', '1 the agent is gone']]);
  });

  test('runs once however often it is asked', async () => {
    const host = createHost();
    host.statuses.set(SESSION, statusText({}));
    host.postFiles.set(AGENT, postFileText([START_MS + (3 * HOUR_MS)]));

    await host.supervisor.restore();
    await host.supervisor.restore();
    await host.advance(4 * HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => sent.prompt.startsWith('message')), [false, true]);
  });

  test('lets a restored message drop a restored resume due after it', async () => {
    const host = createHost();
    host.statuses.set(SESSION, statusText({}));
    host.postFiles.set(AGENT, postFileText([START_MS + HOUR_MS]));

    await host.supervisor.restore();
    await host.advance(3 * HOUR_MS);

    assert.deepEqual(host.sent.map((sent) => sent.prompt), ['message 0']);
    assert.equal(host.phase(), 'idle');
  });
});
