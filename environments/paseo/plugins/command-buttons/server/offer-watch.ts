import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import {
  type AgentCommandOffers,
  type ClearableAgent,
  type CommandOffersEvent,
  clearPillSettings,
  commandClearRun,
  commandOfferHandOff,
  commandOfferPrepare,
  commandOfferRun,
  commandOffersWatch,
  newChatDefaultRead,
} from '../shared/contracts';
import { DEFAULT_CLEAR_CONFIRM_SECONDS } from '../shared/vendored-modules/command-buttons-settings/settings';
import {
  hasCommandButtonsSettingsFile,
  readCommandButtonsSettings,
  watchCommandButtonsSettings,
  writeCommandButtonsSettings,
} from './vendored-modules/command-buttons-settings/store';
import { EMPTY_ROUTING, type WorkflowRouting } from '../shared/vendored-modules/workflow-routing/routing';
import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { newChatDefaultForStart } from './vendored-modules/new-chat-defaults/store';
import { readRouting, watchRouting } from './vendored-modules/workflow-routing/store';
import { findHistoricalCandidate } from './history';
import { readAntigravitySkillNames } from './antigravity-skills';
import { canClearInPlace, hasPatchedClear, promptsForOffer, shouldKeepClear } from './clear-routing';
import {
  CLEAR_COMMAND_NAME,
  type CommandCandidate,
  formatButtonLabel,
  formatCommandLine,
} from '../shared/vendored-modules/command-buttons/command-lines';

/** How often the agents are read while a client is subscribed. */
const POLL_INTERVAL_MS = 3000;

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The Paseo client handed to subscription and RPC handlers. */
type PaseoClient = PluginSubscriptionContext['paseo'];

/**
 * Answers the candidate as the session can run it, or null when it cannot. Only
 * a loaded plugin command or a deployed Antigravity skill may run. Paseo's
 * command list does not distinguish built-ins from skills. The one exception is a leading
 * `/clear`, dropped where the session has none. A sequence with any other
 * unknown step is refused whole, so a press never runs half of it.
 */
function narrowToRunnableSteps(
  candidate: CommandCandidate,
  names: ReadonlySet<string>,
  provider: string,
): CommandCandidate | null {
  const commandSteps = candidate.steps.filter((step) => step.name !== CLEAR_COMMAND_NAME);

  // Never turn malformed or misplaced clear lines into a prompt for a patched provider.
  if (
    hasPatchedClear(provider) &&
    candidate.steps.some((step, index) => (
      step.name === CLEAR_COMMAND_NAME && (index !== 0 || formatCommandLine(step) !== '/clear')
    ))
  ) {
    return null;
  }

  const isEveryStepRunnable = commandSteps.every((step) => {
    if (!names.has(step.name)) {
      return false;
    }

    switch (baseProviderId(provider)) {
      case 'codex':
        return step.sigil === '$' && step.name.includes(':');
      case 'antigravity':
        return step.sigil === undefined;
      default:
        return step.sigil === undefined && step.name.includes(':');
    }
  });

  if (commandSteps.length === 0 || !isEveryStepRunnable) {
    return null;
  }

  return { ...candidate, steps: (shouldKeepClear(provider, names) ? candidate.steps : commandSteps) };
}

/** Serves the offer stream and the press RPC. */
export function registerOfferWatch(server: PluginServerContext): () => void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: CommandOffersEvent) => Promise<void>>();

  // The clear pill's wait for its second press, as the settings file last said.
  let clearConfirmSeconds = DEFAULT_CLEAR_CONFIRM_SECONDS;

  // The model of each workflow skill, as the routing file last said.
  let workflowRouting: WorkflowRouting = EMPTY_ROUTING;

  // The last list sent, to send again only on a change.
  let lastEvent: CommandOffersEvent = { clearableAgents: [], clearConfirmSeconds, workflowRouting };
  let lastKey = '';

  // Only the short interval between validation and routing needs server state.
  const prepared = new Map<string, AgentCommandOffers>();

  // The agents a press is sending commands to; their pills stay hidden meanwhile.
  const pressedAgents = new Set<string>();

  // The client the poll lists agents with, kept from the latest subscription.
  let latestPaseo: PaseoClient | undefined;

  // The running poll, and whether one read is in flight.
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let isPolling = false;

  const readCommandNames = async (
    paseo: PaseoClient,
    agentId: string,
    provider: string,
  ): Promise<ReadonlySet<string> | null> => {
    const listing = await paseo.agents.ref(agentId).commands();
    if (listing.error !== null) {
      console.error(`[command-buttons] could not list the commands of ${agentId}: ${listing.error}`);
      return null;
    }

    const names = new Set(listing.commands.map((command) => command.name));
    if (baseProviderId(provider) === 'antigravity') {
      const skills = await readAntigravitySkillNames();
      for (const name of names) {
        if (!skills.has(name)) {
          names.delete(name);
        }
      }
    }

    return names;
  };

  const readAgents = async (paseo: PaseoClient): Promise<ClearableAgent[]> => {
    const listing = await paseo.agents.list();
    const clearableAgents: ClearableAgent[] = [];
    for (const { agent } of listing.entries) {
      const isCandidate = (
        ['claude', 'codex', 'antigravity'].includes(baseProviderId(agent.provider)) &&
        agent.workspaceId !== undefined &&
        agent.background !== true &&
        !agent.archivedAt &&
        !pressedAgents.has(agent.id)
      );
      if (!isCandidate || agent.workspaceId === undefined) {
        continue;
      }

      const opensNewChat = !canClearInPlace(agent.provider);
      // A fresh chat can be created for a closed native session without resuming it.
      if (
        agent.pendingPermissions.length === 0 &&
        (agent.status === 'idle' || (opensNewChat && agent.status === 'closed'))
      ) {
        clearableAgents.push({ agentId: agent.id, workspaceId: agent.workspaceId, opensNewChat });
      }
    }

    return clearableAgents;
  };

  // Sends the event to every subscribed client, unless it is the one last sent.
  const publish = (event: CommandOffersEvent): void => {
    const key = JSON.stringify(event);
    if (key === lastKey) {
      return;
    }

    lastKey = key;
    lastEvent = event;
    for (const push of subscribers) {
      void push(lastEvent);
    }
  };

  const poll = async (): Promise<void> => {
    if (isPolling || latestPaseo === undefined) {
      return;
    }

    isPolling = true;
    try {
      const clearableAgents = await readAgents(latestPaseo);
      publish({ clearableAgents, clearConfirmSeconds, workflowRouting });
    } catch (error: unknown) {
      console.error('[command-buttons] could not read the agents:', error);
    } finally {
      isPolling = false;
    }
  };

  // Sends the lines in order, each once the turn of the one before has finished.
  // A step that ends in an error, a permission request or a timeout stops the
  // rest, since they were recommended for a session where it had run.
  const sendLines = async (paseo: PaseoClient, agentId: string, lines: readonly string[]): Promise<void> => {
    const agent = paseo.agents.ref(agentId);
    for (const line of lines) {
      const result = await agent.run(line);
      if (result.status !== 'idle') {
        console.error(`[command-buttons] stopped after ${line} (${result.status}): ${result.error ?? ''}`);
        return;
      }
    }
  };

  const stopPolling = (): void => {
    clearInterval(pollTimer);
    pollTimer = undefined;
    prepared.clear();
    lastEvent = { clearableAgents: [], clearConfirmSeconds, workflowRouting };
    lastKey = '';
  };

  // A change in the person's choices reaches the clients at once, with the agents as last read.
  const publishChoices = (): void => {
    if (subscribers.size > 0) {
      publish({ ...lastEvent, clearConfirmSeconds, workflowRouting });
    } else {
      lastEvent = { ...lastEvent, clearConfirmSeconds, workflowRouting };
    }
  };

  // A file that cannot be read keeps the value last read, so a half-edited file changes nothing.
  const applySettingsFile = (): void => {
    try {
      clearConfirmSeconds = readCommandButtonsSettings().confirmSeconds;
    } catch (error: unknown) {
      console.error(`[command-buttons] could not read the settings file: ${messageOf(error)}`);
      return;
    }

    publishChoices();
  };

  const applyRoutingFile = (): void => {
    try {
      workflowRouting = readRouting();
    } catch (error: unknown) {
      console.error(`[command-buttons] could not read the workflow routing file: ${messageOf(error)}`);
      return;
    }

    publishChoices();
  };

  // The wait was kept in Paseo's host settings before it moved to the settings
  // file. Until the file exists, the value chosen there is written to it once, so
  // the move does not lose it; the file is checked again after the read, since
  // Plugin Settings may have created it meanwhile.
  const legacySettings = server.registerSettings(clearPillSettings);
  const bringOverLegacySettings = async (): Promise<void> => {
    if (hasCommandButtonsSettingsFile()) {
      return;
    }

    const legacyState = await legacySettings.read();
    if (legacyState.status !== 'ready') {
      console.warn(`[command-buttons] the earlier clear pill settings were not brought over: ${legacyState.error}`);
      return;
    }

    if (!hasCommandButtonsSettingsFile()) {
      writeCommandButtonsSettings({ confirmSeconds: legacyState.values.confirmSeconds });
    }
  };

  const stopSettingsWatch = watchCommandButtonsSettings(applySettingsFile);
  const stopRoutingWatch = watchRouting(applyRoutingFile);
  applyRoutingFile();
  void bringOverLegacySettings()
    .catch((error: unknown) => {
      console.error(`[command-buttons] could not bring over the earlier clear pill settings: ${messageOf(error)}`);
    })
    .finally(applySettingsFile);

  // Not async: Paseo closes a subscription once its handler's promise settles, so
  // an async handler would end the stream right after the first list.
  server.handle(commandOffersWatch, (_input, { push, signal, paseo }) => {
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

  server.handle(commandOfferPrepare, async ({ agentId, messageId, lines }, { paseo }) => {
    const handle = paseo.agents.ref(agentId);
    const agent = (await handle.refresh())?.agent;
    if (
      !agent?.workspaceId ||
      agent.background ||
      agent.archivedAt ||
      agent.pendingPermissions.length > 0 ||
      (agent.status !== 'idle' && agent.status !== 'closed') ||
      !['claude', 'codex', 'antigravity'].includes(baseProviderId(agent.provider)) ||
      pressedAgents.has(agentId)
    ) {
      throw new Error('This chat is unavailable or busy.');
    }

    const candidate = await findHistoricalCandidate(handle.timeline, messageId, lines);
    if (!candidate) {
      throw new Error('The original recommendation could not be verified.');
    }

    const names = await readCommandNames(paseo, agentId, agent.provider);
    const runnable = (names && narrowToRunnableSteps(candidate, names, agent.provider));
    if (!runnable) {
      throw new Error('This command is unavailable in the current session.');
    }

    const result = {
      agentId,
      messageId,
      workspaceId: agent.workspaceId,
      provider: agent.provider,
      offer: { label: formatButtonLabel(runnable), lines: runnable.steps.map(formatCommandLine) },
    };
    prepared.set(agentId, result);
    return result;
  });

  // Only consume the preparation. Pressing the same reply again validates it afresh.
  const claimOffer = async (
    paseo: PaseoClient,
    agentId: string,
    messageId: string | null,
    label: string,
  ): Promise<readonly string[] | string> => {
    const current = prepared.get(agentId);
    if (!current || current.messageId !== messageId || current.offer.label !== label) {
      return 'The prepared command has changed.';
    }

    prepared.delete(agentId);
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (
      !agent ||
      agent.provider !== current.provider ||
      agent.workspaceId !== current.workspaceId ||
      agent.background ||
      agent.archivedAt ||
      agent.pendingPermissions.length > 0 ||
      (agent.status !== 'idle' && agent.status !== 'closed') ||
      pressedAgents.has(agentId)
    ) {
      return 'The chat is no longer available.';
    }

    return promptsForOffer(current.provider, current.offer.lines);
  };

  server.handle(newChatDefaultRead, ({ provider }) => newChatDefaultForStart(baseProviderId(provider)));

  server.handle(commandOfferHandOff, async ({ agentId, messageId, label }, { paseo }) => {
    const claimed = await claimOffer(paseo, agentId, messageId, label);
    if (typeof claimed === 'string') {
      return { isStarted: false, reason: claimed };
    }

    void poll();
    return { isStarted: true, reason: null };
  });

  server.handle(commandOfferRun, async ({ agentId, messageId, label }, { paseo }) => {
    const prompts = await claimOffer(paseo, agentId, messageId, label);
    if (typeof prompts === 'string') {
      return { isStarted: false, reason: prompts };
    }

    pressedAgents.add(agentId);
    void sendLines(paseo, agentId, prompts)
      .catch((error: unknown) => console.error('[command-buttons] could not send the commands:', error))
      .finally(() => {
        pressedAgents.delete(agentId);
        void poll();
      });
    void poll();
    return { isStarted: true, reason: null };
  });

  server.handle(commandClearRun, async ({ agentId }, { paseo }) => {
    const clearableAgent = lastEvent.clearableAgents.find((agent) => agent.agentId === agentId);
    if (clearableAgent === undefined) {
      return { isStarted: false, reason: 'The agent is no longer idle.' };
    }

    if (pressedAgents.has(agentId)) {
      return { isStarted: false, reason: 'Commands are already being sent to this agent.' };
    }

    pressedAgents.add(agentId);
    void poll();

    try {
      const latest = await paseo.agents.ref(agentId).refresh();
      const agent = latest?.agent;
      if (
        agent === undefined ||
        (agent.status !== 'idle' && !(clearableAgent.opensNewChat && agent.status === 'closed')) ||
        agent.pendingPermissions.length > 0 ||
        agent.background ||
        agent.archivedAt ||
        agent.workspaceId !== clearableAgent.workspaceId
      ) {
        return { isStarted: false, reason: 'The agent is no longer idle.' };
      }

      const native = baseProviderId(agent.provider);
      if (canClearInPlace(agent.provider)) {
        const result = await paseo.agents.ref(agentId).run(`/${CLEAR_COMMAND_NAME}`);
        if (result.status !== 'idle') {
          return { isStarted: false, reason: result.error ?? `Clear stopped with status ${result.status}.` };
        }

        return { isStarted: true, reason: null };
      }

      if (native !== 'codex' && native !== 'antigravity') {
        return { isStarted: false, reason: 'The provider does not support this clear action.' };
      }

      // Create without a prompt or persistence so the old conversation cannot carry over.
      let model = agent.model;
      if (!model) {
        const listing = await paseo.providers.listModels(agent.provider, { cwd: agent.cwd });
        const selectable = (listing.models ?? []).filter((candidate) => candidate.isSelectable !== false);
        model = (selectable.find((candidate) => candidate.isDefault) ?? selectable[0])?.id;
        if (!model) {
          return { isStarted: false, reason: listing.error ?? 'The provider offers no model for a new chat.' };
        }
      }

      const newAgent = await paseo.workspaces.ref(clearableAgent.workspaceId).agents.create({
        config: {
          provider: `${agent.provider}/${model}`,
          modeId: agent.currentModeId ?? undefined,
          thinkingOptionId: agent.thinkingOptionId ?? undefined,
          options: agent.options ?? undefined,
        },
      });
      return { isStarted: true, reason: null, newAgentId: newAgent.id };
    } catch (error: unknown) {
      const reason = (error instanceof Error ? error.message : String(error));
      return { isStarted: false, reason };
    } finally {
      pressedAgents.delete(agentId);
      void poll();
    }
  });

  return () => {
    stopSettingsWatch();
    stopRoutingWatch();
  };
}
