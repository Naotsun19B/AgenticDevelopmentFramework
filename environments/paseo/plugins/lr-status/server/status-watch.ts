// Reads the lightweight-router Mod's per-session status files and streams, for
// each Claude agent the daemon knows, its session's latest status. Paseo keeps a
// Claude agent's Claude Code session ID as its persistence session ID, which is
// the file's name. The files are polled: the Mod rewrites a file a few times per
// turn, and a short poll is simpler and sturdier than a watcher on Windows.

import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import { type LrAgentStatus, type LrStatusEvent, lrStatusWatch } from '../shared/contracts';

/** Where the Mod publishes one `<session id>.json` per session. */
const STATUS_DIRECTORY = path.join(homedir(), '.claude', 'lightweight-router', 'sessions');

/** How often the agents and their files are read while a client is subscribed. */
const POLL_INTERVAL_MS = 3000;

/** How old a session's file may grow before it is deleted. */
const STALE_FILE_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** The Paseo client handed to subscription handlers. */
type PaseoClient = PluginSubscriptionContext['paseo'];

/** What the Mod writes; only the fields the pill shows are read. */
interface PublishedStatus {
  // When the Mod last wrote the file.
  updated_at?: string;

  // The idle line.
  idle?: LrAgentStatus['idle'];

  // The latest routing verdict.
  route?: LrAgentStatus['route'];

  // The latest turn-ending verdict.
  guard?: LrAgentStatus['guard'];
}

/** A session's published status, or undefined when it has none or it cannot be read. */
async function readPublished(sessionId: string): Promise<PublishedStatus | undefined> {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId)) {
    return undefined;
  }

  try {
    return JSON.parse(await readFile(path.join(STATUS_DIRECTORY, `${sessionId}.json`), 'utf8')) as PublishedStatus;
  } catch {
    return undefined;
  }
}

/** Deletes the files of sessions not heard from in two weeks. */
async function pruneStaleFiles(): Promise<void> {
  let names: string[];
  try {
    names = await readdir(STATUS_DIRECTORY);
  } catch {
    return;
  }

  const now = Date.now();
  for (const name of names) {
    if (!name.endsWith('.json')) {
      continue;
    }

    const file = path.join(STATUS_DIRECTORY, name);
    const modified = await stat(file).then((info) => info.mtimeMs, () => now);
    if (now - modified > STALE_FILE_AGE_MS) {
      await unlink(file).catch(() => undefined);
    }
  }
}

/** Every Claude agent with a workspace and a published status. */
async function readAgentStatuses(paseo: PaseoClient): Promise<LrAgentStatus[]> {
  const listing = await paseo.agents.list();
  const statuses: LrAgentStatus[] = [];
  for (const { agent } of listing.entries) {
    const sessionId = agent.persistence?.sessionId;
    if (agent.provider !== 'claude' || !agent.workspaceId || agent.background || !sessionId) {
      continue;
    }

    const published = await readPublished(sessionId);
    if (published === undefined) {
      continue;
    }

    statuses.push({
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      updatedAt: published.updated_at ?? '',
      idle: published.idle,
      route: published.route,
      guard: published.guard,
    });
  }

  return statuses;
}

/** Serves the status stream; one poll runs while at least one client is subscribed. */
export function registerStatusWatch(server: PluginServerContext): void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: LrStatusEvent) => Promise<void>>();

  // The last list sent, to send again only on a change.
  let lastEvent: LrStatusEvent = { agents: [] };
  let lastKey = '';

  // The client the poll lists agents with, kept from the latest subscription.
  let latestPaseo: PaseoClient | undefined;

  // The running poll, and whether one read is in flight.
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let isPolling = false;

  const poll = async (): Promise<void> => {
    if (isPolling || latestPaseo === undefined) {
      return;
    }

    isPolling = true;
    try {
      const agents = await readAgentStatuses(latestPaseo);
      const key = JSON.stringify(agents);
      if (key !== lastKey) {
        lastKey = key;
        lastEvent = { agents };
        for (const push of subscribers) {
          void push(lastEvent);
        }
      }
    } catch (error: unknown) {
      console.error('[lr-status] could not read the agents status:', error);
    } finally {
      isPolling = false;
    }
  };

  const stopPolling = (): void => {
    clearInterval(pollTimer);
    pollTimer = undefined;
  };

  // Not async: Paseo closes a subscription once its handler's promise settles, so
  // an async handler would end the stream right after the first list.
  server.handle(lrStatusWatch, (_input, { push, signal, paseo }) => {
    latestPaseo = paseo;
    subscribers.add(push);
    signal.addEventListener('abort', () => {
      subscribers.delete(push);
      if (subscribers.size === 0) {
        stopPolling();
      }
    }, { once: true });

    void push(lastEvent);
    if (pollTimer === undefined) {
      pollTimer = setInterval(() => void poll(), POLL_INTERVAL_MS);
      void pruneStaleFiles();
    }

    void poll();
  });
}
