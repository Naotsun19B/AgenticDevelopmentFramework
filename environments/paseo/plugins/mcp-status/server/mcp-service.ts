// Serves the MCP pill and its popover: which agents get the pill, each agent's
// MCP servers and whether they connect, and the reload that reconnects them all.
// The servers come from the settings the agent's kind of agent reads; the check
// and the reload are the same for every kind.
//
// The reload is the SDK's agent reload, the same refresh as the app's "Reload
// agent": it reopens the provider session, which reconnects every MCP server.

import { homedir } from 'node:os';
import path from 'node:path';

import {
  type PluginHandlerContext,
  type PluginServerContext,
  spawnProcess,
  terminateProcess,
} from '@getpaseo/plugin/server';

import {
  type McpPillAgent,
  mcpPillAgentsWatch,
  type McpServerView,
  mcpSessionCheck,
  mcpSessionReload,
  type McpSessionView,
  mcpSessionWatch,
} from '../shared/contracts';
import { readSessionServers } from './mcp-sources';
import { editConfig, toggleClaude, toggleToml } from './mcp-config';
import { restartServer, supervisorsOf } from './supervisors';
import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { codexHomeOf, codexSpecsOf } from './vendored-modules/mcp-status/codex-servers';
import { type ProbeOptions, probeServer } from './vendored-modules/mcp-status/mcp-probe';

/** The Paseo client a handler receives. */
type PaseoClient = PluginHandlerContext['paseo'];

/** Optional session API. Released SDKs without it keep independent checks. */
type Inventory = {
  // Actions supported by this provider.
  capabilities: string[];

  // Sanitized provider inventory.
  servers: { name: string; status: string; tools?: string[] }[];
};

/** Never send arguments, URL paths or credentials to the phone. */
function targetOf(command: string, url: string): string {
  try {
    return (url ? new URL(url).origin : path.basename(command));
  } catch {
    return '';
  }
}

/** How often the agent list is read while a client watches the pills. */
const AGENT_POLL_INTERVAL_MS = 5000;

/** How many servers are checked at once. */
const PROBE_CONCURRENCY = 6;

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

/**
 * How a stdio server is started and stopped: through Paseo's process helpers,
 * which start a Windows command script such as `npx` through cmd.exe and stop
 * a server with the processes it started.
 */
const PROCESS_HANDLING: Omit<ProbeOptions, 'cwd'> = {
  startProcess: (command, args, options) => spawnProcess(command, [...args], {
    stdio: 'pipe',
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
  }),
  stopProcess: (child) => terminateProcess(child),
};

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

  /** Reading settings is passive. Only a probe may spawn a separate server. */
  const check = (
    paseo: PaseoClient,
    agentId: string,
    action = 'refresh',
    name?: string,
    scope?: string,
  ): boolean => {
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

        const provider = baseProviderId(agent.provider);
        let { specs, notes } = await readSessionServers(agent.provider, agent.cwd);
        const controls = await supervisorsOf(agentId, agent.cwd);
        const ref = paseo.agents.ref(agentId) as {
          mcp?: (request: { kind: string; name?: string; enabled?: boolean }) => Promise<Inventory>;
        };
        const inventory = await ref.mcp?.({ kind: 'list' }).catch(() => undefined);
        const selected = specs.find((spec) => spec.name === name && spec.scope === scope);
        const canToggle = (spec: typeof specs[number]): boolean => (
          !spec.fixedDetail && (
            (provider === 'codex' && spec.disabledReason !== 'Project trust not verified') ||
            (provider === 'claude' && (!spec.disabledReason || spec.disabledReason === 'Disabled in Claude Code'))
          )
        );
        let report: string | undefined;
        if (name && !selected) {
          throw new Error('Server registration changed. Refresh the list.');
        }

        if (action !== 'probe' && action !== 'refresh') {
          if (!selected || selected.fixedDetail || agent.status !== 'idle') {
            throw new Error('Select a server in an idle chat.');
          }

          if (action === 'restart') {
            const control = controls.get(selected.name);
            if (!control || selected.disabledReason) {
              throw new Error('No unique supervisor for this chat.');
            }

            report = await restartServer(control.port, control.token);
          } else if (action === 'reconnect') {
            if (!ref.mcp || !inventory?.capabilities.includes('reconnect') || selected.disabledReason) {
              throw new Error('Individual reconnect is unavailable.');
            }

            await ref.mcp({ kind: 'reconnect', name });
          } else {
            const isEnabled = action === 'enable';
            if (!canToggle(selected) || Boolean(selected.disabledReason) !== isEnabled) {
              throw new Error('Configuration changed or approval required.');
            }

            if (provider === 'claude' && inventory?.capabilities.includes('toggle') && ref.mcp) {
              await ref.mcp({ kind: 'toggle', name, enabled: isEnabled });
            } else if (provider === 'claude') {
              await editConfig(path.join(homedir(), '.claude.json'), (text) =>
                toggleClaude(text, agent.cwd, selected.name, isEnabled));
            } else {
              const directory = (
                selected.scope === 'Codex Project' ?
                path.join(agent.cwd, '.codex') :
                codexHomeOf(homedir(), process.env)
              );
              const file = path.join(directory, 'config.toml');
              await editConfig(file, (text) => {
                const next = toggleToml(text, selected.name, isEnabled);
                const entry = codexSpecsOf(next, process.env).find((spec) => spec.name === selected.name);
                if (!entry || Boolean(entry.disabledReason) === isEnabled) {
                  throw new Error('Could not verify the updated server table.');
                }

                return next;
              });
            }

            ({ specs, notes } = await readSessionServers(agent.provider, agent.cwd));
          }
        }

        const live = (action === 'refresh' || action === 'probe' ?
          inventory :
          await ref.mcp?.({ kind: 'list' }).catch(() => undefined)
        );
        const pending: McpServerView[] = specs.map((spec) => {
          const previous = current.servers.find((row) => row.name === spec.name && row.scope === spec.scope);
          const isSelected = spec.name === name && spec.scope === scope;
          const shouldCheck = action === 'probe' && (!name || isSelected);
          const keep = action !== 'refresh' && !isSelected && !shouldCheck &&
            previous?.isEnabled === !spec.disabledReason;
          const runtime = live?.servers.find((row) => row.name === spec.name);
          let state: McpServerView['state'] = (keep ? previous?.state ?? 'unchecked' : 'unchecked');
          if (spec.disabledReason) {
            state = 'disabled';
          } else if (shouldCheck && !spec.fixedDetail) {
            state = 'checking';
          }

          const retained = (keep ? previous?.detail : undefined);
          return {
            name: spec.name,
            scope: spec.scope,
            transport: spec.transport,
            target: targetOf(spec.command, spec.url),
            isEnabled: !spec.disabledReason,
            canToggle: canToggle(spec),
            canRestart: !spec.disabledReason && !spec.fixedDetail && Boolean(controls.get(spec.name)),
            canReconnect: Boolean(runtime && !spec.disabledReason && live?.capabilities.includes('reconnect')),
            runtime: runtime?.status,
            tools: runtime?.tools ?? (keep ? previous?.tools : undefined),
            checkedAt: (keep ? previous?.checkedAt : undefined),
            state,
            detail: spec.disabledReason ?? spec.fixedDetail ?? (isSelected ? report : retained) ?? null,
          };
        });
        const base = { ...viewOf(agentId), provider: agent.provider, cwd: agent.cwd, notes };
        publish(agentId, { ...base, servers: pending });

        const results = await mapLimited(
          specs,
          PROBE_CONCURRENCY,
          async (spec) => {
            if (
              action !== 'probe' ||
              spec.fixedDetail ||
              spec.disabledReason ||
              (name && (spec.name !== name || spec.scope !== scope))
            ) {
              return {};
            }

            const result = await probeServer(spec, {
              ...PROCESS_HANDLING,
              environment: { ...process.env, PASEO_AGENT_ID: '' },
              cwd: agent.cwd,
              includeTools: true,
            });
            const detail = result.detail?.replace(/https?:\/\/\S+/gi, '[URL]')
              .replace(/(bearer|key|secret|password|token|authorization)[\s:="']+.*$/gim, '$1 ***');
            return { ...result, detail: detail ?? null, checkedAt: new Date().toISOString() };
          },
        );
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
    check(paseo, agentId);
  });

  server.handle(mcpSessionCheck, async ({ agentId, name, scope, action }, { paseo }) => ({
    isStarted: check(paseo, agentId, action ?? 'probe', name, scope),
  }));

  server.handle(mcpSessionReload, async ({ agentId }, { paseo }) => {
    const current = viewOf(agentId);
    if (current.isReloading || current.isChecking) {
      return { isStarted: false };
    }

    publish(agentId, { ...current, isReloading: true, error: null });
    void paseo.agents.list().then((listing) => {
      if (listing.entries.find((entry) => entry.agent.id === agentId)?.agent.status !== 'idle') {
        throw new Error('Reload requires an idle chat.');
      }

      return paseo.agents.ref(agentId).reload();
    })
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
