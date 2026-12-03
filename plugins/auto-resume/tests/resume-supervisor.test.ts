// Tests of running the resume for a host's agents, on ports that stand in for
// the host: a clock that only moves when told, timers it fires, files in memory,
// and a record of what was sent and logged.
//
// Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-supervisor.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  createResumeSupervisor,
  REPORT_WAIT_MS,
  type ResumeSupervisor,
  type SupervisorPorts,
} from '../core/resume-supervisor.ts';
import { parseResumeStatus } from '../core/session-status.ts';

const AGENT = 'agent-1';

const SESSION = 'session-1';

/** The time every test starts at. */
const START_MS = Date.parse('2026-12-03T05:00:00.000Z');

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

/** The host the supervisor runs on, and what it did to it. */
interface Host {
  /** The supervisor under test. */
  supervisor: ResumeSupervisor;

  /** The failure reports by session, as file texts. */
  reports: Map<string, string>;

  /** The status files by session, as file texts. */
  statuses: Map<string, string>;

  /** The settings file's text, or undefined when there is none. */
  settingsText: string | undefined;

  /** Whether the agent is in the middle of a turn. */
  isBusy: boolean;

  /** Whether sending fails. */
  isSendBroken: boolean;

  /** The prompts sent, with their agents. */
  sent: { agent: string; prompt: string }[];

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
  for (let round = 0; round < 20; round += 1) {
    await Promise.resolve();
  }
}

/** Builds a host with no failures, the default settings and an idle agent. */
function createHost(): Host {
  let nowMs = START_MS;
  const timers: Timer[] = [];
  const sleepers: { wakeAtMs: number; wake: () => void }[] = [];

  const host: Host = {
    supervisor: undefined as unknown as ResumeSupervisor,
    reports: new Map(),
    statuses: new Map(),
    settingsText: undefined,
    isBusy: false,
    isSendBroken: false,
    sent: [],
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
          timer.isDone = true;
          timer.callback();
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
    async isBusy() {
      return host.isBusy;
    },
    async send(agent, prompt) {
      if (host.isSendBroken) {
        throw new Error('the host could not send');
      }

      host.sent.push({ agent, prompt });
    },
    log(agent, event, detail) {
      host.log.push({ agent, event, detail });
    },
  };
  host.supervisor = createResumeSupervisor(ports);

  return host;
}

/** Fails a turn whose report the harness has already left, and lets the decision settle. */
async function failTurn(host: Host, turnId: string, error = 'overloaded'): Promise<void> {
  host.report(error);
  await host.supervisor.turnFailed(AGENT, SESSION, turnId);
  await settle();
}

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
