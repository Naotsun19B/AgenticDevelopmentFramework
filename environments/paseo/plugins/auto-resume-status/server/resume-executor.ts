// Runs the auto-resume pack's supervisor on this daemon: tells it when an
// agent's turn failed, started or ended, and lends it the daemon's clock, the
// files of the framework's user data area, and the sending of a prompt to an
// agent. Which failures are resumed, the waits and the limits are the pack's.
//
// A turn that failed is resumed only when the agent's harness left a report of
// it (the pack's hook writes one per session). Paseo itself says only that a
// turn failed, in free text.
//
// The plugin's server has no Paseo client of its own: one arrives with every
// agent hook, and the latest is kept. A failed turn is a turn, so a client is in
// hand by the time one is needed.

import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import { FAILURE_REPORT_DIRECTORY } from './vendored-modules/auto-resume/failure-report';
import { RESUME_SETTINGS_FILE } from './vendored-modules/auto-resume/resume-settings';
import {
  createResumeSupervisor,
  type ResumeSupervisor,
  type SupervisorPorts,
} from './vendored-modules/auto-resume/resume-supervisor';
import { SESSION_STATUS_DIRECTORY } from './vendored-modules/auto-resume/session-status';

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

/** The Paseo client handlers and hooks receive. */
type PaseoClient = PluginHandlerContext['paseo'];

/** What the plugin's other parts may ask of the running resumes. */
export interface ResumeExecutor {
  /** Drops an agent's pending resume. Returns whether there was one. */
  cancel(agentId: string): boolean;

  /** Stops every pending resume; nothing is sent afterwards. */
  stop(): void;
}

/** Reads a file's text, or undefined when it cannot be read. */
function readText(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').then((text) => text, () => undefined);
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

/** Starts the supervisor and feeds it the daemon's agent events; returns what controls it. */
export function registerResumeExecutor(server: PluginServerContext): ResumeExecutor {
  // The latest Paseo client a hook received.
  let paseo: PaseoClient | undefined;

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

  const snapshotOf = async (agentId: string) => {
    if (paseo === undefined) {
      return undefined;
    }

    const listing = await paseo.agents.list();

    return listing.entries.find((entry) => entry.agent.id === agentId)?.agent;
  };

  const ports: SupervisorPorts = {
    now: () => Date.now(),

    schedule(delayMs, callback) {
      const timer = setTimeout(callback, delayMs);

      return () => clearTimeout(timer);
    },

    wait(delayMs) {
      return new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
    },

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

    async isBusy(agentId) {
      return (await snapshotOf(agentId))?.status === 'running';
    },

    async send(agentId, prompt) {
      if (paseo === undefined) {
        throw new Error('no Paseo client has arrived yet');
      }

      await paseo.agents.ref(agentId).send(prompt);
    },

    log,
  };

  const supervisor: ResumeSupervisor = createResumeSupervisor(ports);

  const turnFailed = async (agentId: string, turnId: string | null): Promise<void> => {
    const sessionId = await snapshotOf(agentId).then((agent) => agent?.persistence?.sessionId, () => undefined);
    await supervisor.turnFailed(agentId, sessionId ?? undefined, turnId);
  };

  // Paseo does not wait for these hooks, and none of them holds a turn up.
  server.addHook('agent.turn.before', async ({ agent }, { paseo: client }) => {
    paseo = client;
    supervisor.turnStarted(agent.id);
  });

  server.addHook('agent.turn.after', async ({ agent, turnId, outcome }, { paseo: client }) => {
    paseo = client;
    // A helper agent hidden from the person is nobody's work to resume.
    if (agent.background) {
      return;
    }

    if (outcome.kind === 'completed') {
      supervisor.turnCompleted(agent.id);
    } else if (outcome.kind === 'failed') {
      // Only what classifies the failure is logged, never its text.
      log(agent.id, 'turn-failed', `code ${outcome.error.code ?? 'none'}, message of ${outcome.error.message.length}`);
      void turnFailed(agent.id, turnId);
    }
  });

  server.addHook('agent.close.after', async ({ agent }) => {
    supervisor.agentGone(agent.id);
  });

  server.addHook('agent.archive.after', async ({ agent }) => {
    supervisor.agentGone(agent.id);
  });

  void pruneStatusFiles(Date.now()).catch(() => undefined);

  return {
    cancel(agentId) {
      return supervisor.cancel(agentId, 'cancelled by a person');
    },

    stop() {
      supervisor.stop();
    },
  };
}
