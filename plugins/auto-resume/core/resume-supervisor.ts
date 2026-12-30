// Runs the resume and the scheduled messages for every agent a host looks
// after: pairs a failed turn with the harness's report of it and the provider's
// usage, waits, and sends the resume; keeps the messages a person scheduled and
// sends each at its time. The host tells it what happened to an agent and lends
// it a clock, a timer, the files, the usage and the sending; nothing here knows
// which host that is.
//
// A resume is sent only for a turn whose failure is known to pass: one the
// harness reported in words the provider's profile calls transient, or one the
// provider's usage shows stopped at a used-up quota. A turn that failed with
// neither is left alone, because free text is not enough to tell a failure a
// retry gets past from one it does not.

import {
  failureDetailsOf,
  FAILURE_PAIRING_WINDOW_MS,
  type FailureReport,
  isReportOfTurn,
  parseFailureReport,
} from './failure-report';
import { failureWordsOf, type ProviderProfile } from './provider-profile';
import {
  decideOnFailure,
  IDLE_RUN,
  phaseOfRun,
  type ResumeRun,
  runAfterAnswer,
  runAfterCancel,
  runAfterResume,
  runOfStatus,
  statusOfRun,
} from './resume-controller';
import {
  classifyFailure,
  needsUsageReading,
  type ReportedFailure,
  resumePrompt,
  USAGE_LIMIT_LABEL,
} from './resume-policy';
import { isUsageLimitResumed, parseResumeSettings, type ResumeSettings } from './resume-settings';
import {
  type ActiveTurnBehavior,
  hostUtcOffsetMinutes,
  MAX_SCHEDULED_POSTS_PER_AGENT,
  parseScheduledPosts,
  parseScheduleTime,
  type ScheduledPostRecord,
  serializeScheduledPosts,
} from './scheduled-post';
import { parseResumeStatus, type ResumePhase, type ResumeSessionStatus, serializeResumeStatus } from './session-status';
import { type UsageLimitState, usageLimitStateOf, type UsageWindowReading } from './usage-limit';

/** How long a failed turn waits for the harness's report of it. The two arrive in either order. */
export const REPORT_WAIT_MS = 5000;

/** How often the report is looked for while waiting. */
export const REPORT_POLL_MS = 250;

/** The longest wait one timer is asked for; a longer wait is made of several. Timers of the platform stop at this. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * How long after a restore a resume or a message is sent at the earliest. Right
 * after the host starts, its agents may not have reconnected yet.
 */
export const RESTORE_DELAY_MS = 30_000;

/** How long after a message could not be sent it is tried once more. */
export const POST_RETRY_DELAY_MS = 60_000;

/** One agent's file of scheduled messages, as the host found it. */
export interface StoredScheduledPosts {
  /** The agent the file is named after. */
  agent: string;

  /** The file's text. */
  fileText: string;
}

/** What the host lends the supervisor. Every function may reject; the supervisor never throws. */
export interface SupervisorPorts {
  /** The time, in milliseconds since the epoch. */
  now(): number;

  /** Runs a callback once after a wait, and returns what cancels it. The wait is never above `MAX_TIMER_DELAY_MS`. */
  schedule(delayMs: number, callback: () => void): () => void;

  /** Resolves after a wait. */
  wait(delayMs: number): Promise<void>;

  /** The text of a session's failure report, or undefined when there is none. */
  readFailureReport(sessionId: string): Promise<string | undefined>;

  /** The text of the settings file, or undefined when there is none. */
  readSettings(): Promise<string | undefined>;

  /** Writes a session's status file. */
  writeStatus(sessionId: string, fileText: string): Promise<void>;

  /** The texts of every session's status file, for a restore. */
  readStatusFiles(): Promise<string[]>;

  /** The name the host gives the agent's provider, or undefined when it does not know it. */
  providerOf(agent: string): Promise<string | undefined>;

  /**
   * The quota windows that apply to the agent, read afresh rather than from a
   * cache; undefined when the host cannot read its usage.
   */
  readUsageWindows(agent: string): Promise<UsageWindowReading[] | undefined>;

  /** Whether the agent is still there to be sent to: not closed and not archived. */
  agentExists(agent: string): Promise<boolean>;

  /** Whether the agent is in the middle of a turn. */
  isBusy(agent: string): Promise<boolean>;

  /** Sends a prompt to the agent; a running turn either runs on with the prompt queued, or is stopped for it. */
  send(agent: string, prompt: string, activeTurnBehavior: ActiveTurnBehavior): Promise<void>;

  /** Writes the agent's file of scheduled messages. */
  writeScheduledPosts(agent: string, fileText: string): Promise<void>;

  /** Removes the agent's file of scheduled messages; nothing is left to send. */
  removeScheduledPosts(agent: string): Promise<void>;

  /** Every agent's file of scheduled messages, for a restore. */
  readScheduledPostFiles(): Promise<StoredScheduledPosts[]>;

  /** Records what the supervisor saw or did: an event's name and a short detail, never a message's text. */
  log(agent: string, event: string, detail: string): void;
}

/** What a person asks to have sent later. */
export interface ScheduledPostRequest {
  /** The message. */
  text: string;

  /**
   * When to send it: as a person writes it (`15:00`, `30m`, `2h`, `1h30m`,
   * `reset`), or a time already worked out, in milliseconds since the epoch.
   */
  when: string | number;

  /** The person's offset from UTC in minutes, east positive, for a time of day. The host's own when left out. */
  utcOffsetMinutes?: number;

  /** What the message does when its time comes while the agent is in a turn. Waits for the turn when left out. */
  activeTurnBehavior?: ActiveTurnBehavior;
}

/** A message waiting for its time, as a display lists it. */
export interface ScheduledPostView {
  /** The message's ID, for cancelling it. */
  id: string;

  /** The message. */
  text: string;

  /** When it is to be sent, in milliseconds since the epoch. */
  dueAtMs: number;

  /** What it does when its time comes while the agent is in a turn. */
  activeTurnBehavior: ActiveTurnBehavior;

  /** When it was scheduled, in milliseconds since the epoch. */
  createdAtMs: number;
}

/** Why a message was not scheduled. */
export type ScheduledPostRejection =
  /** The message is empty. */
  | 'empty-text'
  /** The time is not one the supervisor reads, or has passed. */
  | 'invalid-time'
  /** The time is the quota's reset, but no quota of the agent is used up. */
  | 'no-usage-limit'
  /** The agent already has the most messages it may have waiting. */
  | 'too-many'
  /** The supervisor has stopped. */
  | 'stopped';

/** What asking for a message to be sent later came to. */
export type ScheduledPostResult =
  | {
    /** The message waits for its time. */
    kind: 'scheduled';

    /** The message as it was scheduled. */
    post: ScheduledPostView;
  }
  | {
    /** The message was not scheduled. */
    kind: 'rejected';

    /** Why not. */
    reason: ScheduledPostRejection;
  };

/** What the host tells the supervisor, and what it may ask of it. */
export interface ResumeSupervisor {
  /** A turn of the agent failed. Resolves once the failure is decided. */
  turnFailed(agent: string, sessionId: string | undefined, turnId: string | null): Promise<void>;

  /** A turn of the agent started: a person, a scheduled message or the agent itself has taken over. */
  turnStarted(agent: string, isAutonomous?: boolean): void;

  /** A turn of the agent ended with an answer. */
  turnCompleted(agent: string, isAutonomous?: boolean): void;

  /** Some hosts deliver failures as answers. Only a matching hook report overrides completion. */
  checkCompletedTurn(agent: string, sessionId: string, turnId: string | null, startedAtMs: number): Promise<void>;

  /**
   * The agent is closed or archived. Its scheduled messages stay until their
   * time, and are dropped then if it is still gone.
   */
  agentGone(agent: string): void;

  /** Drops the agent's pending resume. Returns whether there was one. */
  cancel(agent: string, reason: string): boolean;

  /** Schedules a message for the agent. Resolves once it is scheduled or refused. */
  schedulePost(agent: string, request: Readonly<ScheduledPostRequest>): Promise<ScheduledPostResult>;

  /** The agent's messages waiting for their time, earliest first. */
  listScheduledPosts(agent: string): ScheduledPostView[];

  /** Drops one of the agent's scheduled messages. Returns whether there was one. */
  cancelScheduledPost(agent: string, postId: string): boolean;

  /**
   * Carries on with what was waiting when the host last stopped: the resumes its
   * status files hold and the messages its files of scheduled messages hold.
   * Those of agents that are gone are dropped. Runs once; later calls do nothing.
   */
  restore(): Promise<void>;

  /** Drops every pending resume and message timer; nothing is sent afterwards. The files stay for a restore. */
  stop(): void;
}

/** A message waiting for its time, as the supervisor keeps it. */
interface PostEntry {
  /** The message's ID. */
  id: string;

  /** The message. */
  text: string;

  /** When it is to be sent; moved on when it is tried again. */
  dueAtMs: number;

  /** When it was to be sent when scheduled, as the file holds it. */
  scheduledDueAtMs: number;

  /** What it does when its time comes while the agent is in a turn. */
  activeTurnBehavior: ActiveTurnBehavior;

  /** When it was scheduled. */
  createdAtMs: number;

  /** Whether sending it failed once already. */
  hasRetried: boolean;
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

  /** The messages waiting for their time, earliest first. */
  posts: PostEntry[];

  /** What cancels the timer of the earliest message. */
  cancelPostTimer: (() => void) | undefined;

  /** Whether messages are being sent now, so a timer that fires meanwhile leaves them to it. */
  isSendingPosts: boolean;

  /** The writes of the agent's file of messages, queued behind each other so the last one holds the latest list. */
  postWrites: Promise<void>;
}

/** Returns a time in milliseconds as an ISO time. */
function isoOf(timeMs: number): string {
  return new Date(timeMs).toISOString();
}

/** Returns a message as a display lists it. */
function viewOf(post: Readonly<PostEntry>): ScheduledPostView {
  return {
    id: post.id,
    text: post.text,
    dueAtMs: post.dueAtMs,
    activeTurnBehavior: post.activeTurnBehavior,
    createdAtMs: post.createdAtMs,
  };
}

/** Returns a message as the file holds it. */
function recordOf(post: Readonly<PostEntry>): ScheduledPostRecord {
  return {
    id: post.id,
    text: post.text,
    due_at: isoOf(post.scheduledDueAtMs),
    active_turn_behavior: post.activeTurnBehavior,
    created_at: isoOf(post.createdAtMs),
  };
}

/** Puts messages in the order they are sent: by time, then by when they were scheduled. */
function sortPosts(posts: PostEntry[]): void {
  posts.sort((left, right) => (left.dueAtMs - right.dueAtMs) || (left.createdAtMs - right.createdAtMs));
}

/**
 * Starts a supervisor on the host's ports.
 *
 * @param ports - What the host lends.
 * @param profiles - What is known about each provider, from the harnesses the host brings along.
 */
export function createResumeSupervisor(
  ports: SupervisorPorts,
  profiles: readonly ProviderProfile[] = [],
): ResumeSupervisor {
  const entries = new Map<string, AgentEntry>();
  let isStopped = false;
  let hasRestored = false;
  let postSequence = 0;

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
        posts: [],
        cancelPostTimer: undefined,
        isSendingPosts: false,
        postWrites: Promise.resolve(),
      };
      entries.set(agent, entry);
    }

    return entry;
  };

  const readSettings = async (): Promise<ResumeSettings> => (
    parseResumeSettings(await ports.readSettings().catch(() => undefined))
  );

  // Asks for a timer at a time however far off, as a row of timers no longer than the platform's.
  const scheduleAt = (dueAtMs: number, callback: () => void): (() => void) => {
    let cancelCurrent: () => void = () => undefined;
    const arm = (): void => {
      const remainingMs = Math.max(0, dueAtMs - ports.now());
      cancelCurrent = (
        remainingMs > MAX_TIMER_DELAY_MS ?
          ports.schedule(MAX_TIMER_DELAY_MS, arm) :
          ports.schedule(remainingMs, callback)
      );
    };
    arm();

    return () => cancelCurrent();
  };

  // A failed probe is taken as the agent being there: a message is dropped only on a clear answer.
  const agentExists = (agent: string): Promise<boolean> => ports.agentExists(agent).catch(() => true);

  // Writes the status file when it would say something new. A session that never failed gets no file.
  const publish = (agent: string, entry: AgentEntry, settings: ResumeSettings): void => {
    const phase = phaseOfRun(entry.run);
    const wasIdle = entry.publishedPhase === undefined || entry.publishedPhase === 'idle';
    if (entry.sessionId === undefined || (phase === 'idle' && wasIdle)) {
      return;
    }

    entry.publishedPhase = phase;
    const fileText = serializeResumeStatus(statusOfRun(entry.run, entry.sessionId, agent, ports.now(), settings));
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
    startedAtMs?: number,
  ): Promise<FailureReport | undefined> => {
    const giveUpAtMs = failedAtMs + REPORT_WAIT_MS;
    for (;;) {
      const fileText = await ports.readFailureReport(sessionId).catch(() => undefined);
      const report = (fileText === undefined ? undefined : parseFailureReport(fileText));
      const isNew = report !== undefined && report.reported_at !== entry.lastReportedAt;
      if (
        report !== undefined &&
        report.session_id === sessionId &&
        isNew &&
        (startedAtMs === undefined || Date.parse(report.reported_at) >= startedAtMs) &&
        isReportOfTurn(report, failedAtMs, FAILURE_PAIRING_WINDOW_MS)
      ) {
        entry.lastReportedAt = report.reported_at;

        return report;
      }

      // The Stop hook runs before the answer arrives. Avoid polling on every successful turn.
      if (startedAtMs !== undefined || ports.now() >= giveUpAtMs) {
        return undefined;
      }

      await ports.wait(REPORT_POLL_MS);
    }
  };

  // Reads what the agent's usage says, or undefined when it cannot be read.
  const readUsageLimit = async (agent: string, settings: ResumeSettings): Promise<UsageLimitState | undefined> => {
    const windows = await ports.readUsageWindows(agent).catch(() => undefined);
    const marginMs = settings.usageLimit.marginSeconds * 1000;

    return (windows === undefined ? undefined : usageLimitStateOf(windows, ports.now(), marginMs));
  };

  const persistPosts = (agent: string, entry: AgentEntry): void => {
    entry.postWrites = entry.postWrites
      .then(() => (
        entry.posts.length === 0 ?
          ports.removeScheduledPosts(agent) :
          ports.writeScheduledPosts(agent, serializeScheduledPosts(agent, entry.posts.map(recordOf), ports.now()))
      ))
      .catch(() => {
        ports.log(agent, 'posts-not-written', `${entry.posts.length}`);
      });
  };

  const removePost = (entry: AgentEntry, post: PostEntry): boolean => {
    const index = entry.posts.indexOf(post);
    if (index < 0) {
      return false;
    }

    entry.posts.splice(index, 1);

    return true;
  };

  const sendResume = async (agent: string): Promise<void> => {
    const entry = entries.get(agent);
    const pending = entry?.run.pending ?? null;
    if (entry === undefined || pending === null || isStopped) {
      return;
    }

    entry.cancelTimer = undefined;
    // A person's message due by now goes in place of the resume.
    if (entry.posts.some((post) => post.dueAtMs <= ports.now())) {
      dropPending(agent, entry, 'a scheduled post goes first');

      return;
    }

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
    await ports.send(agent, resumePrompt(pending.label), 'queue').catch(() => {
      ports.log(agent, 'not-sent', pending.label);
    });
  };

  // Sends one message whose time has come; tries once more a minute later when it cannot be sent.
  const sendPost = async (agent: string, entry: AgentEntry, post: PostEntry): Promise<void> => {
    const exists = await agentExists(agent);
    if (isStopped || !entry.posts.includes(post)) {
      return;
    }

    if (!exists) {
      removePost(entry, post);
      ports.log(agent, 'post-dropped', `${post.id} the agent is gone`);
      persistPosts(agent, entry);

      return;
    }

    try {
      await ports.send(agent, post.text, post.activeTurnBehavior);
    } catch {
      if (isStopped || !entry.posts.includes(post)) {
        return;
      }

      if (post.hasRetried) {
        removePost(entry, post);
        ports.log(agent, 'post-dropped', `${post.id} not sent twice`);
        persistPosts(agent, entry);
      } else {
        post.hasRetried = true;
        post.dueAtMs = ports.now() + POST_RETRY_DELAY_MS;
        sortPosts(entry.posts);
        ports.log(agent, 'post-not-sent', `${post.id} retry in ${POST_RETRY_DELAY_MS / 1000} s`);
      }

      return;
    }

    removePost(entry, post);
    ports.log(agent, 'post-sent', `${post.id} ${post.activeTurnBehavior}`);
    persistPosts(agent, entry);
    // The message starts a turn of its own, so a resume still waiting is not sent after it.
    dropPending(agent, entry, 'a scheduled post was sent');
  };

  const armPosts = (agent: string, entry: AgentEntry): void => {
    entry.cancelPostTimer?.();
    entry.cancelPostTimer = undefined;
    const nextPost = entry.posts[0];
    if (isStopped || nextPost === undefined || entry.isSendingPosts) {
      return;
    }

    entry.cancelPostTimer = scheduleAt(nextPost.dueAtMs, () => {
      entry.cancelPostTimer = undefined;
      void sendDuePosts(agent, entry).catch(() => undefined);
    });
  };

  // Sends every message whose time has come, one after another in their order.
  const sendDuePosts = async (agent: string, entry: AgentEntry): Promise<void> => {
    if (isStopped || entry.isSendingPosts) {
      return;
    }

    entry.isSendingPosts = true;
    try {
      for (;;) {
        const duePost = entry.posts.find((post) => post.dueAtMs <= ports.now());
        if (duePost === undefined || isStopped) {
          break;
        }

        await sendPost(agent, entry, duePost);
      }
    } finally {
      entry.isSendingPosts = false;
      armPosts(agent, entry);
    }
  };

  const nextPostId = (entry: AgentEntry, nowMs: number): string => {
    for (;;) {
      postSequence += 1;
      const postId = `${nowMs.toString(36)}-${postSequence.toString(36)}`;
      if (!entry.posts.some((post) => post.id === postId)) {
        return postId;
      }
    }
  };

  // Background notifications can start and finish turns even while the provider refuses new work.
  const shouldKeepReset = (agent: string, isAutonomous: boolean): boolean => {
    return isAutonomous && entries.get(agent)?.run.pending?.label === USAGE_LIMIT_LABEL;
  };

  const completeTurn = (agent: string, isAutonomous = false): void => {
    const entry = entries.get(agent);
    if (entry === undefined || shouldKeepReset(agent, isAutonomous)) {
      return;
    }

    entry.cancelTimer?.();
    entry.cancelTimer = undefined;
    entry.run = runAfterAnswer(entry.run);
    void readSettings().then((settings) => publish(agent, entry, settings));
  };

  const decideFailure = async (
    agent: string,
    sessionId: string | undefined,
    turnId: string | null,
    startedAtMs?: number,
  ): Promise<void> => {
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
    const report = await findReport(entry, sessionId, failedAtMs, startedAtMs);
    if (startedAtMs !== undefined && report === undefined) {
      if (!isStopped && entries.get(agent) === entry && entry.startedTurns === startedTurns) {
        completeTurn(agent);
      }

      return;
    }

    const providerId = await ports.providerOf(agent).catch(() => undefined);
    const words = failureWordsOf(profiles, providerId);
    const reported: ReportedFailure | undefined = (
      report === undefined ?
        undefined :
        { error: report.error, details: failureDetailsOf(report) }
    );
    const settings = await readSettings();
    const isUsageRead = isUsageLimitResumed(settings, providerId) && needsUsageReading(words, reported);
    const usage = (isUsageRead ? await readUsageLimit(agent, settings) : undefined);
    if (isStopped || entries.get(agent) !== entry || entry.startedTurns !== startedTurns) {
      ports.log(agent, 'failed', 'a new turn started before the failure was decided');

      return;
    }

    const verdict = classifyFailure(words, reported, usage);
    if (report === undefined && !verdict.shouldResume) {
      ports.log(agent, 'failed', 'no report from the harness');

      return;
    }

    const usageNote = (isUsageRead ? `usage ${usage?.kind ?? 'unreadable'}` : 'usage not read');
    const reportNote = (
      report === undefined ?
        `no report, ${usageNote}` :
        `report ${Date.parse(report.reported_at) - failedAtMs} ms, ${usageNote}`
    );
    const decision = decideOnFailure(entry.run, verdict, ports.now(), settings);
    entry.sessionId = sessionId;
    entry.cancelTimer?.();
    entry.cancelTimer = undefined;
    entry.run = decision.run;
    if (decision.kind === 'scheduled') {
      entry.cancelTimer = scheduleAt(ports.now() + decision.delayMs, () => {
        void sendResume(agent).catch(() => undefined);
      });
      const wait = `in ${Math.round(decision.delayMs / 1000)} s ${decision.attempt}/${settings.maxConsecutive}`;
      ports.log(agent, 'scheduled', `${verdict.label} ${wait} ${reportNote}`);
    } else {
      ports.log(agent, decision.kind, `${verdict.label} ${reportNote}`);
    }

    publish(agent, entry, settings);
  };

  const schedulePost = async (agent: string, request: Readonly<ScheduledPostRequest>): Promise<ScheduledPostResult> => {
    if (isStopped) {
      return { kind: 'rejected', reason: 'stopped' };
    }

    if (request.text.trim() === '') {
      return { kind: 'rejected', reason: 'empty-text' };
    }

    const requestedAtMs = ports.now();
    let dueAtMs: number;
    if (typeof request.when === 'number') {
      dueAtMs = request.when;
    } else {
      const offsetMinutes = request.utcOffsetMinutes ?? hostUtcOffsetMinutes(requestedAtMs);
      const time = parseScheduleTime(request.when, requestedAtMs, offsetMinutes);
      if (time === undefined) {
        return { kind: 'rejected', reason: 'invalid-time' };
      }

      if (time.kind === 'reset') {
        const usage = await readUsageLimit(agent, await readSettings());
        if (usage?.kind !== 'exhausted') {
          return { kind: 'rejected', reason: 'no-usage-limit' };
        }

        dueAtMs = usage.resumeAtMs;
      } else {
        dueAtMs = time.dueAtMs;
      }
    }

    if (!Number.isFinite(dueAtMs) || dueAtMs <= requestedAtMs) {
      return { kind: 'rejected', reason: 'invalid-time' };
    }

    if (isStopped) {
      return { kind: 'rejected', reason: 'stopped' };
    }

    const entry = entryOf(agent);
    if (entry.posts.length >= MAX_SCHEDULED_POSTS_PER_AGENT) {
      return { kind: 'rejected', reason: 'too-many' };
    }

    const nowMs = ports.now();
    const post: PostEntry = {
      id: nextPostId(entry, nowMs),
      text: request.text,
      dueAtMs,
      scheduledDueAtMs: dueAtMs,
      activeTurnBehavior: request.activeTurnBehavior ?? 'queue',
      createdAtMs: nowMs,
      hasRetried: false,
    };
    entry.posts.push(post);
    sortPosts(entry.posts);
    ports.log(agent, 'post-scheduled', `${post.id} at ${isoOf(dueAtMs)} ${post.activeTurnBehavior}`);
    persistPosts(agent, entry);
    armPosts(agent, entry);

    return { kind: 'scheduled', post: viewOf(post) };
  };

  // Carries on with the resumes the status files hold; the newest file of an agent wins.
  const restoreResumes = async (settings: ResumeSettings, earliestMs: number): Promise<void> => {
    const statuses = (await ports.readStatusFiles().catch(() => []))
      .map(parseResumeStatus)
      .filter((status): status is Partial<ResumeSessionStatus> => status !== undefined)
      .sort((left, right) => String(right.updated_at ?? '').localeCompare(String(left.updated_at ?? '')));
    for (const status of statuses) {
      const agent = status.agent_id;
      const sessionId = status.session_id;
      const run = runOfStatus(status);
      if (typeof agent !== 'string' || agent === '' || typeof sessionId !== 'string' || run === undefined) {
        continue;
      }

      const exists = await agentExists(agent);
      if (isStopped) {
        return;
      }

      if (!exists) {
        if (run.pending !== null) {
          const idleText = serializeResumeStatus(statusOfRun(IDLE_RUN, sessionId, agent, ports.now(), settings));
          ports.writeStatus(sessionId, idleText).catch(() => {
            ports.log(agent, 'status-not-written', 'idle');
          });
          ports.log(agent, 'restore-dropped', 'the agent is gone');
        }

        continue;
      }

      const entry = entryOf(agent);
      if (entry.sessionId !== undefined) {
        continue;
      }

      entry.sessionId = sessionId;
      entry.publishedPhase = phaseOfRun(run);
      entry.run = run;
      if (run.pending === null) {
        continue;
      }

      const dueAtMs = Math.max(run.pending.dueAtMs, earliestMs);
      entry.run = { ...run, pending: { ...run.pending, dueAtMs } };
      entry.cancelTimer = scheduleAt(dueAtMs, () => {
        void sendResume(agent).catch(() => undefined);
      });
      ports.log(agent, 'restored', `${run.pending.label} in ${Math.round((dueAtMs - ports.now()) / 1000)} s`);
      publish(agent, entry, settings);
    }
  };

  // Carries on with the messages the files hold; those of an agent that is gone are dropped with the file.
  const restorePosts = async (earliestMs: number): Promise<void> => {
    const storedFiles = await ports.readScheduledPostFiles().catch(() => []);
    for (const stored of storedFiles) {
      const records = parseScheduledPosts(stored.fileText);
      if (records === undefined) {
        ports.log(stored.agent, 'posts-unreadable', 'the file is left as it is');
        continue;
      }

      const exists = await agentExists(stored.agent);
      if (isStopped) {
        return;
      }

      if (!exists) {
        ports.removeScheduledPosts(stored.agent).catch(() => {
          ports.log(stored.agent, 'posts-not-written', '0');
        });
        ports.log(stored.agent, 'posts-dropped', `${records.length} the agent is gone`);
        continue;
      }

      const entry = entryOf(stored.agent);
      for (const record of records) {
        if (entry.posts.some((post) => post.id === record.id)) {
          continue;
        }

        const scheduledDueAtMs = Date.parse(record.due_at);
        entry.posts.push({
          id: record.id,
          text: record.text,
          dueAtMs: Math.max(scheduledDueAtMs, earliestMs),
          scheduledDueAtMs,
          activeTurnBehavior: record.active_turn_behavior,
          createdAtMs: Date.parse(record.created_at),
          hasRetried: false,
        });
      }

      sortPosts(entry.posts);
      ports.log(stored.agent, 'posts-restored', `${records.length}`);
      armPosts(stored.agent, entry);
    }
  };

  return {
    turnFailed(agent, sessionId, turnId) {
      return decideFailure(agent, sessionId, turnId).catch(() => {
        ports.log(agent, 'failed', 'the failure could not be decided');
      });
    },

    turnStarted(agent, isAutonomous = false) {
      const entry = entries.get(agent);
      if (entry === undefined || shouldKeepReset(agent, isAutonomous)) {
        return;
      }

      entry.startedTurns += 1;
      dropPending(agent, entry, 'a new turn started');
    },

    turnCompleted: completeTurn,

    checkCompletedTurn(agent, sessionId, turnId, startedAtMs) {
      return decideFailure(agent, sessionId, turnId, startedAtMs).catch(() => {
        ports.log(agent, 'failed', 'the completed turn could not be checked');
      });
    },

    agentGone(agent) {
      const entry = entries.get(agent);
      if (entry === undefined) {
        return;
      }

      dropPending(agent, entry, 'the agent is gone');
      if (entry.posts.length === 0) {
        entries.delete(agent);
      }
    },

    cancel(agent, reason) {
      const entry = entries.get(agent);

      return (entry === undefined ? false : dropPending(agent, entry, reason));
    },

    schedulePost(agent, request) {
      return schedulePost(agent, request).catch((): ScheduledPostResult => {
        ports.log(agent, 'post-not-scheduled', 'the request could not be handled');

        return { kind: 'rejected', reason: 'invalid-time' };
      });
    },

    listScheduledPosts(agent) {
      return (entries.get(agent)?.posts ?? []).map(viewOf);
    },

    cancelScheduledPost(agent, postId) {
      const entry = entries.get(agent);
      const post = entry?.posts.find((candidate) => candidate.id === postId);
      if (entry === undefined || post === undefined) {
        return false;
      }

      removePost(entry, post);
      ports.log(agent, 'post-cancelled', post.id);
      persistPosts(agent, entry);
      armPosts(agent, entry);

      return true;
    },

    async restore() {
      if (hasRestored || isStopped) {
        return;
      }

      hasRestored = true;
      try {
        const settings = await readSettings();
        const earliestMs = ports.now() + RESTORE_DELAY_MS;
        await restoreResumes(settings, earliestMs);
        await restorePosts(earliestMs);
      } catch {
        ports.log('-', 'restore-failed', 'the stored state could not be read');
      }
    },

    stop() {
      isStopped = true;
      for (const entry of entries.values()) {
        entry.cancelTimer?.();
        entry.cancelTimer = undefined;
        entry.cancelPostTimer?.();
        entry.cancelPostTimer = undefined;
      }
    },
  };
}
