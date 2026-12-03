// Reads the lightweight-router pack's per-session status files and streams, for
// each Claude agent the daemon knows, its session's latest status. Paseo keeps a
// Claude agent's Claude Code session ID as its persistence session ID, which is
// the file's name. The files are polled: the Mod rewrites a file a few times per
// turn, and a short poll is simpler and sturdier than a watcher on Windows.
//
// The files belong to the Mod that judges the turns: this plugin only reads
// them, and the pack removes the ones of sessions long gone.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import { type LrAgentStatus, type LrStatusEvent, lrStatusWatch } from '../shared/contracts';
import {
  parseSessionStatus,
  SESSION_STATUS_DIRECTORY,
  type SessionStatus,
} from './vendored-modules/lightweight-router/session-status';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(homedir(), '.adf');

/** Where one `<session id>.json` is published per session. */
const STATUS_DIRECTORY = path.join(USER_DATA_DIRECTORY, ...SESSION_STATUS_DIRECTORY.split('/'));

/** How often the agents and their files are read while a client is subscribed. */
const POLL_INTERVAL_MS = 3000;

/** The Paseo client handed to subscription handlers. */
type PaseoClient = PluginSubscriptionContext['paseo'];

/** What a status file holds; a file an older writer left may lack any field. */
type PublishedStatus = Partial<SessionStatus>;

/** A session's published status, or undefined when it has none or it cannot be read. */
async function readPublished(sessionId: string): Promise<PublishedStatus | undefined> {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId)) {
    return undefined;
  }

  try {
    return parseSessionStatus(await readFile(path.join(STATUS_DIRECTORY, `${sessionId}.json`), 'utf8'));
  } catch {
    return undefined;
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
    }

    void poll();
  });
}
