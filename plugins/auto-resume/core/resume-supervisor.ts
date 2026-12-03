// Runs the resume for every agent a host looks after: pairs a failed turn with
// the harness's report of it, waits, and sends the resume. The host tells it
// what happened to an agent and lends it a clock, a timer, the files and the
// sending; nothing here knows which host that is.
//
// A resume is sent only for a turn the harness reported. A turn that failed
// with no report (a harness without such a hook, or a session started outside
// the framework) is left alone, because free text is not enough to tell a
// failure a retry gets past from one it does not.

import {
  failureDetailsOf,
  FAILURE_PAIRING_WINDOW_MS,
  type FailureReport,
  isReportOfTurn,
  parseFailureReport,
} from './failure-report';
import {
  decideOnFailure,
  IDLE_RUN,
  phaseOfRun,
  type ResumeRun,
  runAfterAnswer,
  runAfterCancel,
  runAfterResume,
  statusOfRun,
} from './resume-controller';
import { classifyFailure, resumePrompt } from './resume-policy';
import { parseResumeSettings, type ResumeSettings } from './resume-settings';
import { type ResumePhase, serializeResumeStatus } from './session-status';

/** How long a failed turn waits for the harness's report of it. The two arrive in either order. */
export const REPORT_WAIT_MS = 5000;

/** How often the report is looked for while waiting. */
export const REPORT_POLL_MS = 250;

/** What the host lends the supervisor. Every function may reject; the supervisor never throws. */
export interface SupervisorPorts {
  /** The time, in milliseconds since the epoch. */
  now(): number;

  /** Runs a callback once after a wait, and returns what cancels it. */
  schedule(delayMs: number, callback: () => void): () => void;

  /** Resolves after a wait. */
  wait(delayMs: number): Promise<void>;

  /** The text of a session's failure report, or undefined when there is none. */
  readFailureReport(sessionId: string): Promise<string | undefined>;

  /** The text of the settings file, or undefined when there is none. */
  readSettings(): Promise<string | undefined>;

  /** Writes a session's status file. */
  writeStatus(sessionId: string, fileText: string): Promise<void>;

  /** Whether the agent is in the middle of a turn. */
  isBusy(agent: string): Promise<boolean>;

  /** Sends a prompt to the agent. */
  send(agent: string, prompt: string): Promise<void>;

  /** Records what the supervisor saw or did: an event's name and a short detail, never a message's text. */
  log(agent: string, event: string, detail: string): void;
}

/** What the host tells the supervisor, and what it may ask of it. */
export interface ResumeSupervisor {
  /** A turn of the agent failed. Resolves once the failure is decided. */
  turnFailed(agent: string, sessionId: string | undefined, turnId: string | null): Promise<void>;

  /** A turn of the agent started: a person or the agent itself has taken over. */
  turnStarted(agent: string): void;

  /** A turn of the agent ended with an answer. */
  turnCompleted(agent: string): void;

  /** The agent is closed or archived. */
  agentGone(agent: string): void;

  /** Drops the agent's pending resume. Returns whether there was one. */
  cancel(agent: string, reason: string): boolean;

  /** Drops every pending resume; nothing is sent afterwards. */
  stop(): void;
}

/** What the supervisor keeps for one agent. */
interface AgentEntry {
  /** Where the agent's session stands. */
  run: ResumeRun;

  /** The session the status file is named after; undefined until a turn failed. */
  sessionId: string | undefined;

  /** What cancels the timer of the pending resume. */
  cancelTimer: (() => void) | undefined;

  /** The last failed turn handled, so the same turn is not handled twice. */
  lastFailedTurnId: string | null;

  /**
   * When the last report used was written, as the report says it. The session's
   * file holds that report until the next failure replaces it, so a failure that
   * follows closely must not take it for its own.
   */
  lastReportedAt: string | undefined;

  /** Counts the turns that started, to notice one that starts while a failure is being decided. */
  startedTurns: number;

  /** The phase last written to the status file; idle is written only over another phase. */
  publishedPhase: ResumePhase | undefined;
}

/** Starts a supervisor on the host's ports. */
export function createResumeSupervisor(ports: SupervisorPorts): ResumeSupervisor {
  const entries = new Map<string, AgentEntry>();
  let isStopped = false;

  const entryOf = (agent: string): AgentEntry => {
    let entry = entries.get(agent);
    if (entry === undefined) {
      entry = {
        run: IDLE_RUN,
        sessionId: undefined,
        cancelTimer: undefined,
        lastFailedTurnId: null,
        lastReportedAt: undefined,
        startedTurns: 0,
        publishedPhase: undefined,
      };
      entries.set(agent, entry);
    }

    return entry;
  };

  const readSettings = async (): Promise<ResumeSettings> => (
    parseResumeSettings(await ports.readSettings().catch(() => undefined))
  );

  // Writes the status file when it would say something new. A session that never failed gets no file.
  const publish = (agent: string, entry: AgentEntry, settings: ResumeSettings): void => {
    const phase = phaseOfRun(entry.run);
    const wasIdle = entry.publishedPhase === undefined || entry.publishedPhase === 'idle';
    if (entry.sessionId === undefined || (phase === 'idle' && wasIdle)) {
      return;
    }

    entry.publishedPhase = phase;
    const fileText = serializeResumeStatus(statusOfRun(entry.run, entry.sessionId, ports.now(), settings));
    ports.writeStatus(entry.sessionId, fileText).catch(() => {
      ports.log(agent, 'status-not-written', phase);
    });
  };

  const dropPending = (agent: string, entry: AgentEntry, reason: string): boolean => {
    if (entry.run.pending === null) {
      return false;
    }

    entry.cancelTimer?.();
    entry.cancelTimer = undefined;
    entry.run = runAfterCancel(entry.run);
    ports.log(agent, 'cancelled', reason);
    void readSettings().then((settings) => publish(agent, entry, settings));

    return true;
  };

  const findReport = async (
    entry: AgentEntry,
    sessionId: string,
    failedAtMs: number,
  ): Promise<FailureReport | undefined> => {
    const giveUpAtMs = failedAtMs + REPORT_WAIT_MS;
    for (;;) {
      const fileText = await ports.readFailureReport(sessionId).catch(() => undefined);
      const report = (fileText === undefined ? undefined : parseFailureReport(fileText));
      const isNew = report !== undefined && report.reported_at !== entry.lastReportedAt;
      if (report !== undefined && isNew && isReportOfTurn(report, failedAtMs, FAILURE_PAIRING_WINDOW_MS)) {
        entry.lastReportedAt = report.reported_at;

        return report;
      }

      if (ports.now() >= giveUpAtMs) {
        return undefined;
      }

      await ports.wait(REPORT_POLL_MS);
    }
  };

  const sendResume = async (agent: string): Promise<void> => {
    const entry = entries.get(agent);
    const pending = entry?.run.pending ?? null;
    if (entry === undefined || pending === null || isStopped) {
      return;
    }

    entry.cancelTimer = undefined;
    const settings = await readSettings();
    if (!settings.isEnabled) {
      dropPending(agent, entry, 'resumes were turned off');

      return;
    }

    if (await ports.isBusy(agent).catch(() => false)) {
      dropPending(agent, entry, 'a turn is running');

      return;
    }

    // A turn that started while the settings were read has already dropped the resume.
    if (entry.run.pending !== pending) {
      return;
    }

    entry.run = runAfterResume(entry.run, ports.now());
    publish(agent, entry, settings);
    ports.log(agent, 'sent', `${pending.label} ${entry.run.consecutiveCount}/${settings.maxConsecutive}`);
    await ports.send(agent, resumePrompt(pending.label)).catch(() => {
      ports.log(agent, 'not-sent', pending.label);
    });
  };

  const decideFailure = async (agent: string, sessionId: string | undefined, turnId: string | null): Promise<void> => {
    const failedAtMs = ports.now();
    const entry = entryOf(agent);
    if (turnId !== null && entry.lastFailedTurnId === turnId) {
      return;
    }

    entry.lastFailedTurnId = turnId;
    if (sessionId === undefined) {
      ports.log(agent, 'failed', 'the agent has no session to look a report up by');

      return;
    }

    const startedTurns = entry.startedTurns;
    const report = await findReport(entry, sessionId, failedAtMs);
    if (report === undefined) {
      ports.log(agent, 'failed', 'no report from the harness');

      return;
    }

    const settings = await readSettings();
    if (isStopped || entry.startedTurns !== startedTurns) {
      ports.log(agent, 'failed', 'a new turn started before the failure was decided');

      return;
    }

    const reportDelayMs = Date.parse(report.reported_at) - failedAtMs;
    const verdict = classifyFailure(report.error, failureDetailsOf(report));
    const decision = decideOnFailure(entry.run, verdict, ports.now(), settings);
    entry.sessionId = sessionId;
    entry.cancelTimer?.();
    entry.cancelTimer = undefined;
    entry.run = decision.run;
    if (decision.kind === 'scheduled') {
      entry.cancelTimer = ports.schedule(decision.delayMs, () => {
        void sendResume(agent).catch(() => undefined);
      });
      const wait = `in ${decision.delayMs / 1000} s ${decision.attempt}/${settings.maxConsecutive}`;
      ports.log(agent, 'scheduled', `${verdict.label} ${wait} report ${reportDelayMs} ms`);
    } else {
      ports.log(agent, decision.kind, `${verdict.label} report ${reportDelayMs} ms`);
    }

    publish(agent, entry, settings);
  };

  return {
    turnFailed(agent, sessionId, turnId) {
      return decideFailure(agent, sessionId, turnId).catch(() => {
        ports.log(agent, 'failed', 'the failure could not be decided');
      });
    },

    turnStarted(agent) {
      const entry = entries.get(agent);
      if (entry === undefined) {
        return;
      }

      entry.startedTurns += 1;
      dropPending(agent, entry, 'a new turn started');
    },

    turnCompleted(agent) {
      const entry = entries.get(agent);
      if (entry === undefined) {
        return;
      }

      entry.cancelTimer?.();
      entry.cancelTimer = undefined;
      entry.run = runAfterAnswer(entry.run);
      void readSettings().then((settings) => publish(agent, entry, settings));
    },

    agentGone(agent) {
      const entry = entries.get(agent);
      if (entry === undefined) {
        return;
      }

      dropPending(agent, entry, 'the agent is gone');
      entries.delete(agent);
    },

    cancel(agent, reason) {
      const entry = entries.get(agent);

      return (entry === undefined ? false : dropPending(agent, entry, reason));
    },

    stop() {
      isStopped = true;
      for (const entry of entries.values()) {
        entry.cancelTimer?.();
        entry.cancelTimer = undefined;
      }
    },
  };
}
