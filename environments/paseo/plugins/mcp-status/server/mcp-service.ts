// Serves the MCP pill and its popover: which agents get the pill, each agent's
// MCP servers and whether they connect, and the reload that reconnects them all.
// The servers come from the settings the agent's kind of agent reads; the check
// and the reload are the same for every kind.
//
// The plugin SDK has no call that reloads an agent, so the reload goes through a
// daemon client of the plugin's own, signed in with the daemon's local credential
// like the bundled CLI, and asks for the same refresh as the app's "Reload agent".

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createHostClient } from '@getpaseo/client/node';
import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import {
  type McpPillAgent,
  mcpPillAgentsWatch,
  type McpServerView,
  mcpSessionCheck,
  mcpSessionReload,
  type McpSessionView,
  mcpSessionWatch,
} from '../shared/contracts';
import { probeServer } from './mcp-probe';
import { readSessionServers } from './mcp-sources';

/** The Paseo client a handler receives. */
type PaseoClient = PluginHandlerContext['paseo'];

/** How old a result may be when a popover opens before the servers are checked again. */
const STALE_AFTER_MS = 10 * 60 * 1000;

/** How often the agent list is read while a client watches the pills. */
const AGENT_POLL_INTERVAL_MS = 5000;

/** How many servers are checked at once. */
const PROBE_CONCURRENCY = 6;

/** Where the daemon listens when its config names no address. */
const DEFAULT_LISTEN_ADDRESS = '127.0.0.1:6767';

/** How the plugin's own daemon client introduces itself. */
const CLIENT_ID = 'paseo-toolbox-mcp-status';

/** How long connecting to the daemon may take. */
const CONNECT_TIMEOUT_MS = 10 * 1000;

/** The view before anything was read. */
const EMPTY_VIEW: McpSessionView = {
  provider: null,
  cwd: null,
  servers: [],
  notes: [],
  checkedAt: null,
  isChecking: false,
  isReloading: false,
  error: null,
};

/** The daemon's home, where its config and local credential live. */
function paseoHome(): string {
  return process.env.PASEO_HOME ?? join(homedir(), '.paseo');
}

/** The address the daemon listens on, from its config, else the default. */
function daemonListenAddress(): string {
  try {
    const config = JSON.parse(readFileSync(join(paseoHome(), 'config.json'), 'utf8')) as {
      // The daemon section of the config, when present.
      daemon?: { listen?: unknown };
    };
    const listen = config.daemon?.listen;
    return (typeof listen === 'string' && listen !== '' ? listen : DEFAULT_LISTEN_ADDRESS);
  } catch {
    return DEFAULT_LISTEN_ADDRESS;
  }
}

/** The credential the daemon grants clients on this machine; undefined when the file is missing. */
function readLocalCredential(): string | undefined {
  try {
    const credential = readFileSync(join(paseoHome(), 'local-credential'), 'utf8').trim();
    return (credential === '' ? undefined : credential);
  } catch {
    return undefined;
  }
}

/** Reloads an agent's session through a short-lived daemon client, as the app's "Reload agent" does. */
async function reloadAgent(agentId: string): Promise<void> {
  const daemonClient = createHostClient(daemonListenAddress(), {
    clientId: CLIENT_ID,
    clientType: 'cli',
    localCredential: readLocalCredential,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    reconnect: { enabled: false },
  });
  try {
    await daemonClient.connect();
    await daemonClient.refreshAgent(agentId);
  } finally {
    await daemonClient.close().catch(() => undefined);
  }
}

/** Runs `work` over `items` with at most `limit` running at once, keeping the order. */
async function mapLimited<TItem, TResult>(
  items: readonly TItem[],
  limit: number,
  work: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> {
  const results = new Array<TResult>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

/** The message of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** Serves the pills and popovers; answers the cleanup that stops the polling. */
export function startMcpService(server: PluginServerContext): () => void {
  // The latest view of each agent, by agent ID.
  const views = new Map<string, McpSessionView>();

  // The push functions of the popovers watching each agent.
  const watchers = new Map<string, Set<(event: McpSessionView) => Promise<void>>>();

  // The push functions of the clients watching the pill list.
  const pillWatchers = new Set<(event: { agents: McpPillAgent[] }) => Promise<void>>();

  // The latest pill list and its JSON, to send again only on a change.
  let pillAgents: McpPillAgent[] = [];
  let pillKey = '';

  // The latest Paseo client a handler received, for the agent polling.
  let latestPaseo: PaseoClient | undefined;

  const viewOf = (agentId: string): McpSessionView => views.get(agentId) ?? EMPTY_VIEW;

  const publish = (agentId: string, view: McpSessionView): void => {
    views.set(agentId, view);
    for (const push of watchers.get(agentId) ?? []) {
      void push(view);
    }
  };

  /** Reads the agent's servers, shows them as being checked, then checks each one. */
  const check = (paseo: PaseoClient, agentId: string): boolean => {
    const current = viewOf(agentId);
    if (current.isChecking || current.isReloading) {
      return false;
    }

    publish(agentId, { ...current, isChecking: true, error: null });
    void (async () => {
      try {
        const listing = await paseo.agents.list();
        const agent = listing.entries.find((entry) => entry.agent.id === agentId)?.agent;
        if (agent === undefined) {
          throw new Error('This agent is no longer listed');
        }

        const { specs, notes } = await readSessionServers(agent.provider, agent.cwd);
        const pending: McpServerView[] = specs.map((spec) => ({
          name: spec.name,
          scope: spec.scope,
          transport: spec.transport,
          target: (spec.transport === 'stdio' ? [spec.command, ...spec.args].join(' ') : spec.url),
          state: 'checking',
          detail: null,
        }));
        const base = { ...viewOf(agentId), provider: agent.provider, cwd: agent.cwd, notes };
        publish(agentId, { ...base, servers: pending });

        const results = await mapLimited(specs, PROBE_CONCURRENCY, (spec) => probeServer(spec, agent.cwd));
        const servers = pending.map((view, index) => ({ ...view, ...results[index] }));
        publish(agentId, { ...base, servers, checkedAt: new Date().toISOString(), isChecking: false });
      } catch (error: unknown) {
        publish(agentId, { ...viewOf(agentId), isChecking: false, error: messageOf(error) });
      }
    })();
    return true;
  };

  const pollAgents = async (): Promise<void> => {
    if (latestPaseo === undefined || pillWatchers.size === 0) {
      return;
    }

    try {
      const listing = await latestPaseo.agents.list();
      const agents: McpPillAgent[] = [];
      for (const { agent } of listing.entries) {
        if (agent.workspaceId && !agent.background && !agent.archivedAt) {
          agents.push({ agentId: agent.id, workspaceId: agent.workspaceId });
        }
      }

      const key = JSON.stringify(agents);
      if (key !== pillKey) {
        pillKey = key;
        pillAgents = agents;
        for (const push of pillWatchers) {
          void push({ agents });
        }
      }
    } catch (error: unknown) {
      console.error('[mcp-status] could not list the agents:', error);
    }
  };

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(mcpSessionWatch, ({ agentId }, { push, signal, paseo }) => {
    const pushes = watchers.get(agentId) ?? new Set();
    pushes.add(push);
    watchers.set(agentId, pushes);
    signal.addEventListener('abort', () => {
      pushes.delete(push);
      if (pushes.size === 0) {
        watchers.delete(agentId);
      }
    }, { once: true });

    const current = viewOf(agentId);
    void push(current);
    const checkedMs = (current.checkedAt === null ? Number.NaN : Date.parse(current.checkedAt));
    if (Number.isNaN(checkedMs) || Date.now() - checkedMs > STALE_AFTER_MS) {
      check(paseo, agentId);
    }
  });

  server.handle(mcpSessionCheck, async ({ agentId }, { paseo }) => ({ isStarted: check(paseo, agentId) }));

  server.handle(mcpSessionReload, async ({ agentId }, { paseo }) => {
    const current = viewOf(agentId);
    if (current.isReloading || current.isChecking) {
      return { isStarted: false };
    }

    publish(agentId, { ...current, isReloading: true, error: null });
    void reloadAgent(agentId)
      .then(() => {
        publish(agentId, { ...viewOf(agentId), isReloading: false });
        check(paseo, agentId);
      })
      .catch((error: unknown) => {
        publish(agentId, { ...viewOf(agentId), isReloading: false, error: `Reload failed: ${messageOf(error)}` });
      });
    return { isStarted: true };
  });

  // Not async, for the same reason as the watch above.
  server.handle(mcpPillAgentsWatch, (_input, { push, signal, paseo }) => {
    latestPaseo = paseo;
    pillWatchers.add(push);
    signal.addEventListener('abort', () => pillWatchers.delete(push), { once: true });
    void push({ agents: pillAgents });
    void pollAgents();
  });

  const pollTimer = setInterval(() => void pollAgents(), AGENT_POLL_INTERVAL_MS);

  return () => {
    clearInterval(pollTimer);
    watchers.clear();
    pillWatchers.clear();
  };
}
