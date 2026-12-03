// Reads the auto-resume Mod's per-session status files, streams the Claude agents
// whose session is waiting for a resume or has given up, and sends one
// notification per run of failures. Paseo keeps a Claude agent's Claude Code
// session ID as its persistence session ID, which is the file's name.
//
// The folder is polled even with no client subscribed, so the notification goes
// out while the app is closed. The plugin's server has no Paseo client of its own:
// one arrives with every subscription and every agent hook, and the latest is
// kept to list agents. A failed turn is a turn, so a client is in hand by then.

import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import {
  type ResumeAgentStatus,
  type ResumePhase,
  type ResumeStatusEvent,
  resumeCancel,
  resumeStatusWatch,
} from '../shared/contracts';

/** Where the Mod publishes one `<session id>.json` per session that has failed. */
const STATUS_DIRECTORY = path.join(homedir(), '.claude', 'auto-resume', 'sessions');

/** How often the folder is read. */
const POLL_INTERVAL_MS = 5000;

/** How long past its due time a waiting file is still shown: the resume's own turn rewrites it well before. */
const WAITING_GRACE_MS = 5 * 60 * 1000;

/** How long a given-up file is shown after it was written. */
const GAVE_UP_SHOWN_MS = 60 * 60 * 1000;

/** How old a file may be when first seen and still notify: an old run seen after a daemon restart stays quiet. */
const NOTIFY_FRESHNESS_MS = 2 * 60 * 1000;

/** How old a session's file may grow before it is deleted. */
const STALE_FILE_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** How often stale files are looked for. */
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** The command that drops a session's pending resume. */
const CANCEL_COMMAND = '/auto-resume cancel';

/** The Paseo client handlers and hooks receive. */
type PaseoClient = PluginHandlerContext['paseo'];

/** What the Mod writes; see the Mod's `hooks/helpers/session-status.ts`. */
interface PublishedStatus {
  // The Claude Code session the file belongs to.
  session_id?: string;

  // When the Mod last wrote the file.
  updated_at?: string;

  // Idle, waiting or given up.
  phase?: string;

  // The failure's label; null when idle.
  label?: string | null;

  // When the waiting resume fires; null unless waiting.
  due_at?: string | null;

  // Which resume in a row the waiting one is.
  attempt?: number;

  // Most resumes in a row before giving up.
  max_consecutive?: number;

  // When the current run of failures began; the same for every resume of one run.
  streak_started_at?: string | null;
}

/** A session's file as last read, kept until its modification time changes. */
interface ReadFile {
  // The file's modification time when read.
  modifiedMs: number;

  // Its content, or undefined when it could not be parsed.
  status: PublishedStatus | undefined;
}

/** A session whose resume is pending or given up, before it is matched to an agent. */
interface ActiveSession {
  // The Claude Code session ID.
  sessionId: string;

  // The phase the pill shows.
  phase: ResumePhase;

  // The file's content.
  status: PublishedStatus;
}

/** Milliseconds since the epoch for an ISO time, or NaN. */
function timeOf(isoTime: string | null | undefined): number {
  return (isoTime ? Date.parse(isoTime) : Number.NaN);
}

/** The phase to show for a file, or undefined when it shows nothing now. */
function shownPhaseOf(status: PublishedStatus, nowMs: number): ResumePhase | undefined {
  if (status.phase === 'waiting') {
    const dueMs = timeOf(status.due_at);
    return (Number.isNaN(dueMs) || nowMs > dueMs + WAITING_GRACE_MS ? undefined : 'waiting');
  }

  if (status.phase === 'gave_up') {
    const updatedMs = timeOf(status.updated_at);
    return (Number.isNaN(updatedMs) || nowMs > updatedMs + GAVE_UP_SHOWN_MS ? undefined : 'gave_up');
  }

  return undefined;
}

/** A local clock time, such as 14:05, as the daemon's machine tells it. */
function clockOf(isoTime: string | null | undefined): string {
  const time = new Date(timeOf(isoTime));
  return (
    Number.isNaN(time.getTime()) ?
    '' :
    time.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
  );
}

/** The notification sent for the first published status of a run. */
function noticeOf(session: ActiveSession, agentTitle: string): { title: string; body: string } {
  const label = session.status.label ?? 'unknown';
  if (session.phase === 'gave_up') {
    return {
      title: `Auto-resume stopped: ${agentTitle}`,
      body: `API error (${label}). The retry limit was reached, so it will not resume automatically. Resume it by hand.`,
    };
  }

  const attempt = session.status.attempt ?? 1;
  const maxConsecutive = session.status.max_consecutive ?? attempt;
  return {
    title: `Interrupted by an API error: ${agentTitle}`,
    body: `${label}. Resuming automatically at ${clockOf(session.status.due_at)} (${attempt}/${maxConsecutive})`,
  };
}

/** Deletes the files of sessions not heard from in two weeks. */
async function pruneStaleFiles(): Promise<void> {
  let names: string[];
  try {
    names = await readdir(STATUS_DIRECTORY);
  } catch {
    return;
  }

  const nowMs = Date.now();
  for (const name of names) {
    if (!name.endsWith('.json')) {
      continue;
    }

    const file = path.join(STATUS_DIRECTORY, name);
    const modifiedMs = await stat(file).then((info) => info.mtimeMs, () => nowMs);
    if (nowMs - modifiedMs > STALE_FILE_AGE_MS) {
      await unlink(file).catch(() => undefined);
    }
  }
}

/** Starts the watch and serves it; returns the cleanup that stops the polling. */
export function registerResumeWatch(server: PluginServerContext): () => void {
  // The latest Paseo client a handler or hook received.
  let paseo: PaseoClient | undefined;

  // Each session's file as last read, by session ID.
  const files = new Map<string, ReadFile>();

  // The run each session was last notified for, by session ID, so a run notifies once.
  const notifiedRuns = new Map<string, string>();

  // The latest list sent, and its JSON to send again only on a change.
  let lastEvent: ResumeStatusEvent = { agents: [] };
  let lastKey = '';

  // The push function of each subscribed client.
  const subscribers = new Set<(event: ResumeStatusEvent) => Promise<void>>();

  // Set while a poll runs, so a slow disk never stacks polls.
  let isPolling = false;

  const readFiles = async (): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(STATUS_DIRECTORY);
    } catch {
      files.clear();
      return;
    }

    const present = new Set<string>();
    for (const name of names) {
      if (!name.endsWith('.json')) {
        continue;
      }

      const sessionId = name.slice(0, -'.json'.length);
      const file = path.join(STATUS_DIRECTORY, name);
      const modifiedMs = await stat(file).then((info) => info.mtimeMs, () => undefined);
      if (modifiedMs === undefined) {
        continue;
      }

      present.add(sessionId);
      if (files.get(sessionId)?.modifiedMs === modifiedMs) {
        continue;
      }

      // A file caught half-written fails to parse; its next write changes the time and it is read again.
      const status = await readFile(file, 'utf8').then(
        (text) => JSON.parse(text) as PublishedStatus,
        () => undefined,
      ).catch(() => undefined);
      files.set(sessionId, { modifiedMs, status });
    }

    for (const sessionId of [...files.keys()]) {
      if (!present.has(sessionId)) {
        files.delete(sessionId);
      }
    }
  };

  const notifyOnce = (session: ActiveSession, agentId: string, agentTitle: string, nowMs: number): void => {
    const run = session.status.streak_started_at ?? session.status.updated_at ?? '';
    if (notifiedRuns.get(session.sessionId) === run) {
      return;
    }

    notifiedRuns.set(session.sessionId, run);
    if (nowMs - timeOf(session.status.updated_at) > NOTIFY_FRESHNESS_MS) {
      return;
    }

    const notice = noticeOf(session, agentTitle);
    server.notifications.send({
      ...notice,
      key: `auto-resume|${session.sessionId}|${run}`,
      open: { type: 'agent', agentId },
    }).then((sendResult) => {
      // Logged so a notification that never showed up can be told from one that was dropped.
      console.log(`[auto-resume-status] notification "${notice.title}": ${sendResult.status}`);
    }).catch((error: unknown) => {
      console.error('[auto-resume-status] could not send the notification:', error);
    });
  };

  const poll = async (): Promise<void> => {
    if (isPolling) {
      return;
    }

    isPolling = true;
    try {
      await readFiles();
      const nowMs = Date.now();
      const active = new Map<string, ActiveSession>();
      for (const [sessionId, file] of files) {
        const phase = (file.status === undefined ? undefined : shownPhaseOf(file.status, nowMs));
        if (file.status !== undefined && phase !== undefined) {
          active.set(sessionId, { sessionId, phase, status: file.status });
        }
      }

      const agents: ResumeAgentStatus[] = [];
      if (active.size > 0 && paseo !== undefined) {
        const listing = await paseo.agents.list();
        for (const { agent } of listing.entries) {
          const session = active.get(agent.persistence?.sessionId ?? '');
          if (
            session === undefined ||
            agent.provider !== 'claude' ||
            !agent.workspaceId ||
            agent.background ||
            agent.archivedAt
          ) {
            continue;
          }

          agents.push({
            agentId: agent.id,
            workspaceId: agent.workspaceId,
            phase: session.phase,
            label: session.status.label ?? 'unknown',
            dueAt: session.status.due_at ?? null,
            attempt: session.status.attempt ?? 1,
            maxConsecutive: session.status.max_consecutive ?? 1,
            updatedAt: session.status.updated_at ?? '',
          });
          notifyOnce(session, agent.id, agent.title ?? 'Claude', nowMs);
        }
      }

      const key = JSON.stringify(agents);
      if (key !== lastKey) {
        lastKey = key;
        lastEvent = { agents };
        for (const push of subscribers) {
          void push(lastEvent);
        }
      }
    } catch (error: unknown) {
      console.error('[auto-resume-status] poll failed:', error);
    } finally {
      isPolling = false;
    }
  };

  const takeClient = (client: PaseoClient): void => {
    const isFirst = (paseo === undefined);
    paseo = client;
    if (isFirst) {
      void poll();
    }
  };

  // Every agent hook carries a client.
  server.addHook('agent.turn.before', async (_payload, { paseo: client }) => {
    takeClient(client);
  });
  server.addHook('agent.create.after', async (_payload, { paseo: client }) => {
    takeClient(client);
  });

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(resumeStatusWatch, (_input, { push, signal, paseo: client }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => subscribers.delete(push), { once: true });
    void push(lastEvent);
    takeClient(client);
  });

  server.handle(resumeCancel, async ({ agentId }, { paseo: client }) => {
    if (!lastEvent.agents.some((agent) => agent.agentId === agentId && agent.phase === 'waiting')) {
      return { isSent: false, reason: 'This agent has no pending resume.' };
    }

    await client.agents.ref(agentId).send(CANCEL_COMMAND);
    void poll();
    return { isSent: true, reason: null };
  });

  const pollTimer = setInterval(() => void poll(), POLL_INTERVAL_MS);
  const pruneTimer = setInterval(() => void pruneStaleFiles(), PRUNE_INTERVAL_MS);
  void pruneStaleFiles();
  void poll();

  return () => {
    clearInterval(pollTimer);
    clearInterval(pruneTimer);
  };
}
