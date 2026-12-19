// Streams the latest LR status for each supported agent. The Claude extension
// and the native Stop hooks write the status files keyed by provider session ID.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import { type LrAgentStatus, type LrStatusEvent, lrStatusWatch } from '../shared/contracts';
import { nativeSessionId } from './vendored-modules/provider-sessions/session-id';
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
  try {
    return parseSessionStatus(await readFile(path.join(STATUS_DIRECTORY, `${sessionId}.json`), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Every supported agent with an LR verdict or waiting for its first native verdict. */
async function readAgentStatuses(paseo: PaseoClient): Promise<LrAgentStatus[]> {
  const listing = await paseo.agents.list();
  const statuses: LrAgentStatus[] = [];
  for (const { agent } of listing.entries) {
    const provider = (agent.provider === 'antigravity-custom' ? 'antigravity' : agent.provider);
    if (
      !agent.workspaceId || agent.background || agent.archivedAt ||
      (provider !== 'claude' && provider !== 'codex' && provider !== 'antigravity')
    ) {
      continue;
    }

    const sessionId = nativeSessionId(agent.provider, agent.persistence?.sessionId ?? undefined);
    const published = (sessionId === undefined ? undefined : await readPublished(sessionId));
    if (provider === 'claude' && published === undefined) {
      continue;
    }

    statuses.push({
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      provider,
      updatedAt: published?.updated_at ?? '',
      idle: published?.idle,
      route: published?.route,
      guard: published?.guard,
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
