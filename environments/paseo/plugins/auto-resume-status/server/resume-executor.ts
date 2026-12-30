// Runs the auto-resume pack's supervisor on this daemon: tells it when an
// agent's turn failed, started or ended, and lends it the daemon's clock, the
// files of the framework's user data area, the agents' usage and the sending of
// a prompt to an agent. Which failures are resumed, the waits, the limits and
// the scheduled posts' timing are the pack's.
//
// A turn that failed is resumed only when the agent's harness left a report of
// it (the pack's hook writes one per session), or when the provider's usage
// shows a used-up quota. Paseo itself says only that a turn failed, in free text.
//
// Agents are looked up and their usage read through a client of the daemon the
// plugin opens for itself, so a restore right after the daemon starts can tell
// which agents are still there. Prompts go through the client a hook or a
// handler brought along when there is one: it is the daemon's own, which can
// queue a prompt behind a running turn. Until one arrives, or where the daemon
// cannot queue, a queued prompt waits here for the agent's turn to end.

import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { nativeSessionId } from './vendored-modules/provider-sessions/session-id';
import { type AgentSnapshot, createDaemonLink, fetchAgentSnapshot, readAgentUsageWindows } from './daemon-link';
import {
  pruneScheduledPostFiles,
  readScheduledPostFiles,
  removeScheduledPostFile,
  writeScheduledPostFile,
} from './scheduled-post-files';
import { PROVIDER_PROFILE as CLAUDE_PROFILE } from './vendored-modules/auto-resume-providers/claude/provider-profile';
import { PROVIDER_PROFILE as CODEX_PROFILE } from './vendored-modules/auto-resume-providers/codex/provider-profile';
import { PROVIDER_PROFILE as ANTIGRAVITY_PROFILE } from './vendored-modules/auto-resume-providers/antigravity/provider-profile';
import { FAILURE_REPORT_DIRECTORY } from './vendored-modules/auto-resume/failure-report';
import { RESUME_SETTINGS_FILE } from './vendored-modules/auto-resume/resume-settings';
import {
  createResumeSupervisor,
  type ResumeSupervisor,
  type ScheduledPostRequest,
  type ScheduledPostResult,
  type ScheduledPostView,
  type SupervisorPorts,
} from './vendored-modules/auto-resume/resume-supervisor';
import { SESSION_STATUS_DIRECTORY } from './vendored-modules/auto-resume/session-status';
import type { UsageWindowReading } from './vendored-modules/auto-resume/usage-limit';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(homedir(), '.adf');

/** Where the harness's hook leaves one `<session id>.json` per session whose turn failed. */
const REPORT_DIRECTORY = path.join(USER_DATA_DIRECTORY, ...FAILURE_REPORT_DIRECTORY.split('/'));

/** Where one `<session id>.json` is published per session that has failed. */
const STATUS_DIRECTORY = path.join(USER_DATA_DIRECTORY, ...SESSION_STATUS_DIRECTORY.split('/'));

/** The settings a person tunes the resume with. */
const SETTINGS_FILE = path.join(USER_DATA_DIRECTORY, ...RESUME_SETTINGS_FILE.split('/'));

/** One line per thing the supervisor saw or did: the time, the agent, the event and a short detail. */
const LOG_FILE = path.join(USER_DATA_DIRECTORY, 'state', 'auto-resume', 'executor.log');

/** The size at which the older half of the log is dropped. */
const LOG_LIMIT_BYTES = 256 * 1024;

/** How long a status file nobody wrote is kept. */
const STATUS_MAXIMUM_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** How long after the plugin starts the stored resumes and posts are restored, so the daemon is listening. */
const RESTORE_START_DELAY_MS = 5 * 1000;

/** How often a prompt waiting for a turn looks at the agent again, should the turn's end be missed. */
const IDLE_RECHECK_MS = 30 * 1000;

/** How long after a turn ended the agent is looked at again, so its state has caught up. */
const TURN_SETTLE_MS = 1000;

/** The Paseo client handlers and hooks receive. */
type PaseoClient = PluginHandlerContext['paseo'];

/** What the plugin's other parts may ask of the running resumes and scheduled posts. */
export interface ResumeExecutor {
  /** Drops an agent's pending resume. Returns whether there was one. */
  cancel(agentId: string): boolean;

  /** Schedules a post to an agent. */
  schedulePost(agentId: string, request: Readonly<ScheduledPostRequest>): Promise<ScheduledPostResult>;

  /** The agent's posts waiting for their time, earliest first. */
  listScheduledPosts(agentId: string): ScheduledPostView[];

  /** Drops one of the agent's scheduled posts. Returns whether there was one. */
  cancelScheduledPost(agentId: string, postId: string): boolean;

  /** The agents with at least one post waiting. */
  agentsWithScheduledPosts(): string[];

  /** The agent's workspace, or undefined when it cannot be looked up. */
  workspaceOf(agentId: string): Promise<string | undefined>;

  /** The quota windows that apply to the agent, read afresh; undefined when its usage cannot be read. */
  readUsageWindows(agentId: string): Promise<UsageWindowReading[] | undefined>;

  /** Calls the listener whenever the scheduled posts may have changed; returns what stops it. */
  onScheduledPostsChanged(listener: () => void): () => void;

  /** Hands over a Paseo client a handler received, for sending prompts. */
  takeClient(client: PaseoClient): void;

  /** Stops every pending resume and post; nothing is sent afterwards. */
  stop(): void;
}

/** Reads a file's text, or undefined when it cannot be read. */
function readText(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').then((text) => text, () => undefined);
}

/** Resolves after a wait. */
function delay(delayMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

/** Removes the status files nobody wrote for a long time. Whoever writes them removes them. */
async function pruneStatusFiles(nowMs: number): Promise<void> {
  const names = await readdir(STATUS_DIRECTORY).catch(() => []);
  for (const name of names) {
    if (!name.endsWith('.json')) {
      continue;
    }

    const file = path.join(STATUS_DIRECTORY, name);
    const modifiedMs = await stat(file).then((info) => info.mtimeMs, () => undefined);
    if (modifiedMs !== undefined && nowMs - modifiedMs > STATUS_MAXIMUM_AGE_MS) {
      await unlink(file).catch(() => undefined);
    }
  }
}

/** The texts of every session's status file. */
async function readStatusTexts(): Promise<string[]> {
  const names = await readdir(STATUS_DIRECTORY).catch(() => []);
  const texts: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) {
      continue;
    }

    const fileText = await readText(path.join(STATUS_DIRECTORY, name));
    if (fileText !== undefined) {
      texts.push(fileText);
    }
  }

  return texts;
}

/**
 * Whether sending failed because the client cannot queue a prompt from a person
 * behind a running turn. The client says so before anything is sent, so the
 * prompt can be sent another way without being sent twice.
 */
function isQueueRefusedByClient(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : '');

  return /queue/i.test(message) && (message.startsWith('Update the Paseo host') || message.includes('agent sender'));
}

/** Whether the daemon still keeps the agent to send to. A closed agent is loaded again by a prompt. */
function isAgentPresent(snapshot: Readonly<AgentSnapshot> | null): boolean {
  return snapshot !== null && !snapshot.archivedAt;
}

/** Starts the supervisor and feeds it the daemon's agent events; returns what controls it. */
export function registerResumeExecutor(server: PluginServerContext): ResumeExecutor {
  // The plugin's own client of the daemon.
  const link = createDaemonLink();

  // The latest Paseo client a hook or a handler received.
  let paseo: PaseoClient | undefined;

  // Each agent's provider as the hooks named it.
  const providers = new Map<string, string>();

  // Each agent's workspace, once looked up; an agent never moves.
  const workspaces = new Map<string, string>();

  // The agents that may have posts waiting; an agent whose list turned out empty is dropped.
  const postAgents = new Set<string>();

  // Who to tell when the scheduled posts may have changed.
  const postListeners = new Set<() => void>();

  // What wakes the prompts waiting for each agent's turn to end, by agent ID.
  const turnEndWaiters = new Map<string, Set<() => void>>();

  // Set once the executor is stopped.
  let isStopped = false;

  // The log writes, queued behind each other so the lines stay in order.
  let logQueue: Promise<unknown> = Promise.resolve();

  const writeLog = async (line: string): Promise<void> => {
    await mkdir(path.dirname(LOG_FILE), { recursive: true });
    const size = await stat(LOG_FILE).then((info) => info.size, () => 0);
    if (size > LOG_LIMIT_BYTES) {
      const lines = ((await readText(LOG_FILE)) ?? '').split('\n');
      await writeFile(LOG_FILE, lines.slice(Math.floor(lines.length / 2)).join('\n'), 'utf8');
    }

    await appendFile(LOG_FILE, line, 'utf8');
  };

  const log = (agentId: string, event: string, detail: string): void => {
    const line = `${new Date().toISOString()}\t${agentId}\t${event}\t${detail}\n`;
    logQueue = logQueue.then(() => writeLog(line)).catch(() => undefined);
  };

  const notifyPostsChanged = (): void => {
    for (const listener of postListeners) {
      try {
        listener();
      } catch {
        // A listener's failure is its own; the others still hear of the change.
      }
    }
  };

  const takeClient = (client: PaseoClient): void => {
    paseo = client;
  };

  // Looks the agent up through the plugin's own client, else through a hook's.
  // Throws when neither can tell; null only when the daemon does not know the agent.
  const snapshotOf = async (agentId: string): Promise<AgentSnapshot | null> => {
    try {
      return await fetchAgentSnapshot(link, agentId);
    } catch (error) {
      if (paseo === undefined) {
        throw error;
      }

      const listing = await paseo.agents.list();
      const listed = listing.entries.find((entry) => entry.agent.id === agentId)?.agent;
      if (listed === undefined) {
        // The listing may leave the agent out without it being gone.
        throw error;
      }

      return listed;
    }
  };

  const wakeTurnEndWaiters = (agentId: string): void => {
    const waiters = turnEndWaiters.get(agentId);
    turnEndWaiters.delete(agentId);
    for (const wake of waiters ?? []) {
      wake();
    }
  };

  // Resolves when the agent's turn ends, or after a while in case its end was missed.
  const waitForTurnEnd = (agentId: string, timeoutMs: number): Promise<void> => new Promise<void>((resolve) => {
    const waiters = turnEndWaiters.get(agentId) ?? new Set<() => void>();
    turnEndWaiters.set(agentId, waiters);
    const wake = (): void => {
      clearTimeout(timer);
      waiters.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, timeoutMs);
    waiters.add(wake);
  });

  // Waits until the agent is in no turn. Throws when it is gone, the executor stopped or the prompt is not wanted.
  const waitUntilIdle = async (agentId: string, isWanted: () => boolean): Promise<void> => {
    for (;;) {
      if (isStopped) {
        throw new Error('the executor has stopped');
      }

      if (!isWanted()) {
        throw new Error('the prompt is no longer wanted');
      }

      const snapshot = await snapshotOf(agentId);
      if (!isAgentPresent(snapshot)) {
        throw new Error('the agent is gone');
      }

      if (snapshot?.status !== 'running') {
        return;
      }

      await waitForTurnEnd(agentId, IDLE_RECHECK_MS);
      await delay(TURN_SETTLE_MS);
    }
  };

  const sendNow = async (agentId: string, prompt: string, isInterrupt: boolean): Promise<void> => {
    const options = (isInterrupt ? { activeTurnBehavior: 'interrupt' as const } : {});
    if (paseo !== undefined) {
      await paseo.agents.ref(agentId).send(prompt, options);
      return;
    }

    await link.use((client) => client.sendAgentMessage(agentId, prompt, options));
  };

  // Asks the daemon to queue the prompt behind a running turn. Returns false when the client cannot.
  const sendQueuedByDaemon = async (agentId: string, prompt: string): Promise<boolean> => {
    if (paseo === undefined) {
      return false;
    }

    try {
      await paseo.agents.ref(agentId).send(prompt, { activeTurnBehavior: 'queue' });
      return true;
    } catch (error) {
      if (!isQueueRefusedByClient(error)) {
        throw error;
      }

      log(agentId, 'queue-unsupported', 'waiting here for the turn to end instead');
      return false;
    }
  };

  // Whether a prompt is still wanted after waiting: a scheduled post a person cancelled meanwhile is not.
  // Called only once the supervisor below exists.
  const wantedCheckOf = (agentId: string, prompt: string): (() => boolean) => {
    const isListed = (): boolean => supervisor.listScheduledPosts(agentId).some((post) => post.text === prompt);
    const wasScheduledPost = isListed();

    return () => !wasScheduledPost || isListed();
  };

  const ports: SupervisorPorts = {
    now: () => Date.now(),

    schedule(delayMs, callback) {
      const timer = setTimeout(callback, delayMs);

      return () => clearTimeout(timer);
    },

    wait: delay,

    readFailureReport(sessionId) {
      return readText(path.join(REPORT_DIRECTORY, `${sessionId}.json`));
    },

    readSettings() {
      return readText(SETTINGS_FILE);
    },

    async writeStatus(sessionId, fileText) {
      // Written beside the file and moved over it, so the display never reads half a status.
      await mkdir(STATUS_DIRECTORY, { recursive: true });
      const file = path.join(STATUS_DIRECTORY, `${sessionId}.json`);
      const staging = `${file}.${process.pid}.staging`;
      await writeFile(staging, fileText, 'utf8');
      await rename(staging, file);
    },

    readStatusFiles: readStatusTexts,

    async providerOf(agentId) {
      const provider = providers.get(agentId) ?? (await snapshotOf(agentId))?.provider;
      return (provider ? baseProviderId(provider) : provider);
    },

    readUsageWindows(agentId) {
      return readAgentUsageWindows(link, agentId);
    },

    async agentExists(agentId) {
      return isAgentPresent(await snapshotOf(agentId));
    },

    async isBusy(agentId) {
      return (await snapshotOf(agentId))?.status === 'running';
    },

    async send(agentId, prompt, activeTurnBehavior) {
      if (activeTurnBehavior === 'interrupt') {
        await sendNow(agentId, prompt, true);
        return;
      }

      if (await sendQueuedByDaemon(agentId, prompt)) {
        return;
      }

      await waitUntilIdle(agentId, wantedCheckOf(agentId, prompt));
      await sendNow(agentId, prompt, false);
    },

    async writeScheduledPosts(agentId, fileText) {
      postAgents.add(agentId);
      try {
        await writeScheduledPostFile(agentId, fileText);
      } finally {
        notifyPostsChanged();
      }
    },

    async removeScheduledPosts(agentId) {
      try {
        await removeScheduledPostFile(agentId);
      } finally {
        notifyPostsChanged();
      }
    },

    async readScheduledPostFiles() {
      const storedFiles = await readScheduledPostFiles();
      for (const stored of storedFiles) {
        postAgents.add(stored.agent);
      }

      return storedFiles;
    },

    log,
  };

  const supervisor: ResumeSupervisor = createResumeSupervisor(ports, [CLAUDE_PROFILE, CODEX_PROFILE, ANTIGRAVITY_PROFILE]);

  // A later turn or a closed chat invalidates an outstanding session lookup.
  const turnStarts = new Map<string, number>();
  const checkTurn = async (agentId: string, turnId: string | null, isCompleted: boolean): Promise<void> => {
    const startedAtMs = turnStarts.get(agentId);
    const snapshot = await snapshotOf(agentId).catch(() => undefined);
    if (isStopped || startedAtMs !== turnStarts.get(agentId)) {
      return;
    }

    const provider = providers.get(agentId) ?? snapshot?.provider ?? '';
    const sessionId = nativeSessionId(provider, snapshot?.persistence?.sessionId ?? undefined);
    if (!isCompleted) {
      await supervisor.turnFailed(agentId, sessionId, turnId);
    } else if (startedAtMs !== undefined && sessionId !== undefined) {
      await supervisor.checkCompletedTurn(agentId, sessionId, turnId, startedAtMs);
    } else {
      supervisor.turnCompleted(agentId);
    }
  };

  // Claude's task notifications have their own turn IDs. Unknown IDs retain foreground cancellation.
  const isAutonomous = (provider: string, turnId: string | null): boolean => {
    return baseProviderId(provider) === 'claude' && turnId?.startsWith('autonomous-turn-') === true;
  };

  // Paseo does not wait for these hooks, and none of them holds a turn up.
  server.addHook('agent.turn.before', async ({ agent, turnId }, { paseo: client }) => {
    takeClient(client);
    providers.set(agent.id, agent.provider);
    turnStarts.set(agent.id, Date.now());
    supervisor.turnStarted(agent.id, isAutonomous(agent.provider, turnId));
  });

  server.addHook('agent.turn.after', async ({ agent, turnId, outcome }, { paseo: client }) => {
    takeClient(client);
    providers.set(agent.id, agent.provider);
    wakeTurnEndWaiters(agent.id);
    // A helper agent hidden from the person is nobody's work to resume.
    if (agent.background) {
      return;
    }

    // ACP can deliver a quota warning as an ordinary assistant answer.
    if (outcome.kind === 'completed' && baseProviderId(agent.provider) === 'antigravity') {
      void checkTurn(agent.id, turnId, true);
    } else if (outcome.kind === 'completed') {
      supervisor.turnCompleted(agent.id, isAutonomous(agent.provider, turnId));
    } else if (outcome.kind === 'failed') {
      // Only what classifies the failure is logged, never its text.
      log(agent.id, 'turn-failed', `code ${outcome.error.code ?? 'none'}, message of ${outcome.error.message.length}`);
      void checkTurn(agent.id, turnId, false);
    }
  });

  server.addHook('agent.close.after', async ({ agent }) => {
    turnStarts.delete(agent.id);
    wakeTurnEndWaiters(agent.id);
    supervisor.agentGone(agent.id);
  });

  server.addHook('agent.archive.after', async ({ agent }) => {
    turnStarts.delete(agent.id);
    wakeTurnEndWaiters(agent.id);
    supervisor.agentGone(agent.id);
  });

  // Tidies the old files, then carries on with what was waiting when the daemon last stopped.
  const startUp = async (): Promise<void> => {
    const nowMs = Date.now();
    await pruneStatusFiles(nowMs).catch(() => undefined);
    await pruneScheduledPostFiles(nowMs).catch(() => undefined);
    await delay(RESTORE_START_DELAY_MS);
    if (isStopped) {
      return;
    }

    await supervisor.restore();
    notifyPostsChanged();
  };
  void startUp().catch(() => undefined);

  return {
    cancel(agentId) {
      return supervisor.cancel(agentId, 'cancelled by a person');
    },

    async schedulePost(agentId, request) {
      const result = await supervisor.schedulePost(agentId, request);
      if (result.kind === 'scheduled') {
        postAgents.add(agentId);
      }

      return result;
    },

    listScheduledPosts(agentId) {
      return supervisor.listScheduledPosts(agentId);
    },

    cancelScheduledPost(agentId, postId) {
      return supervisor.cancelScheduledPost(agentId, postId);
    },

    agentsWithScheduledPosts() {
      for (const agentId of [...postAgents]) {
        if (supervisor.listScheduledPosts(agentId).length === 0) {
          postAgents.delete(agentId);
        }
      }

      return [...postAgents];
    },

    async workspaceOf(agentId) {
      const known = workspaces.get(agentId);
      if (known !== undefined) {
        return known;
      }

      const workspaceId = await snapshotOf(agentId).then((agent) => agent?.workspaceId, () => undefined);
      if (workspaceId) {
        workspaces.set(agentId, workspaceId);
      }

      return workspaceId || undefined;
    },

    readUsageWindows(agentId) {
      return readAgentUsageWindows(link, agentId);
    },

    onScheduledPostsChanged(listener) {
      postListeners.add(listener);

      return () => {
        postListeners.delete(listener);
      };
    },

    takeClient,

    stop() {
      isStopped = true;
      supervisor.stop();
      for (const agentId of [...turnEndWaiters.keys()]) {
        wakeTurnEndWaiters(agentId);
      }

      void link.close();
    },
  };
}
