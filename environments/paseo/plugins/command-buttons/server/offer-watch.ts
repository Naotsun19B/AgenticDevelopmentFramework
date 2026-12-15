// Holds what each idle agent was last recommended to run and streams it as
// offers, and runs a pressed offer's commands. Agents are polled while a client is
// subscribed: an agent's recent timeline is read again only when its snapshot has
// changed, and the session's command list is kept for a while, so an idle poll
// costs one agent listing.
//
// Only a recommendation written in the agreed form (the command-buttons pack's
// rule) becomes an offer. It is held until the person sends a message or clears
// the conversation, a press on the recommended block uses it up, or a newer
// recommendation in that form replaces it, whichever skill wrote it. A turn
// without one leaves it in place: another session's message, a task's notice, or
// a reply rewritten after a guard sent it back must not take the buttons away.
//
// A press on an alternative uses up only that offer. An alternative is often a
// step to take before the recommended block (a commit before `/clear` and the
// next skill), so the block has to still be offered once the alternative's turn
// ends.
//
// The clear pill sends /clear to Claude and patched providers. Other supported
// providers get a fresh chat in the same workspace.
//
// The clear pill's wait and the model of each workflow skill are the person's
// choices in the framework's `config/command-buttons.json` and
// `config/workflow-routing.json`, which Plugin Settings edits. Both files are polled,
// and a change reaches the clients with the agents as last read. The model can
// only be switched in the app, so the daemon sends the routing and the app
// switches before it asks for a press.

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import {
  type AgentCommandOffers,
  type ClearableAgent,
  type CommandOffer,
  type CommandOffersEvent,
  clearPillSettings,
  commandClearRun,
  commandOfferHandOff,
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
import { readAntigravitySkillNames } from './antigravity-skills';
import { canClearInPlace, hasPatchedClear, promptsForOffer, shouldKeepClear } from './clear-routing';
import {
  CLEAR_COMMAND_NAME,
  type CommandCandidate,
  findRecommendation,
  formatButtonLabel,
  formatCommandLine,
  formatShortLabel,
  type Recommendation,
  startsWithClear,
} from './vendored-modules/command-buttons/command-lines';

/** How often the agents are read while a client is subscribed. */
const POLL_INTERVAL_MS = 3000;

/** How long a session's command list is trusted before it is asked for again. */
const COMMAND_LIST_TTL_MS = 5 * 60 * 1000;

/**
 * How many of the latest timeline rows are read, widened by Paseo to whole turns.
 * Enough to reach back over a few turns that passed between two polls.
 */
const RECENT_ROW_LIMIT = 40;

/** The longest label a pill shows before it is cut in the middle. */
const MAX_SHORT_LABEL_LENGTH = 48;

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The Paseo client handed to subscription and RPC handlers. */
type PaseoClient = PluginSubscriptionContext['paseo'];

/** What the latest decisive row of an agent's recent timeline says about the held offer. */
type OfferChange =
  | { kind: 'replace'; messageId: string; recommendation: Recommendation }
  | { kind: 'clear' }
  | { kind: 'keep' };

/** An agent's held offers, and the snapshot they were last read at. */
interface HeldOffers {
  // The agent snapshot's update time the read belongs to.
  updatedAt: string;

  // The offers held, or null when the agent holds no runnable recommendation.
  offers: AgentCommandOffers | null;
}

/** What a press used up of one reply's recommendation. */
interface UsedOffers {
  // The reply whose recommendation the presses were on.
  messageId: string;

  // True once the recommended block was pressed, which uses up the whole recommendation.
  isWholeUsed: boolean;

  // The labels of the alternatives pressed, each used up on its own.
  pressedLabels: ReadonlySet<string>;
}

/** What one read of the agents found. */
interface AgentsReading {
  // The idle agents that hold a runnable recommendation.
  agents: AgentCommandOffers[];

  // The idle agents the clear pill serves.
  clearableAgents: ClearableAgent[];
}

/** A session's command names, and when they were asked for. */
interface CommandList {
  // The names of the commands and skills the session loaded.
  names: ReadonlySet<string>;

  // When the list was asked for, in epoch milliseconds.
  readAt: number;
}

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

/** The offer a pill shows for a runnable candidate. */
function toCommandOffer(candidate: CommandCandidate): CommandOffer {
  return {
    label: formatButtonLabel(candidate),
    shortLabel: formatShortLabel(candidate, MAX_SHORT_LABEL_LENGTH),
    startsWithClear: startsWithClear(candidate),
    isRecommended: (candidate.kind === 'recommended'),
    lines: candidate.steps.map(formatCommandLine),
  };
}

/**
 * Reads what a timeline row says about the held offer, or null when it says
 * nothing. A reply in the agreed form replaces the offer. A message the person
 * sent from the app, which Paseo marks with the client's message ID, or a bare
 * `/clear`, takes it away. Another session's message, a task's notice and a
 * guard's note are written by the session itself or arrive as tool rows, so
 * they carry no such mark and say nothing.
 */
function offerChangeOf(item: unknown): OfferChange | null {
  if (typeof item !== 'object' || item === null) {
    return null;
  }

  const { type, text, messageId, clientMessageId } = item as {
    type?: unknown;
    text?: unknown;
    messageId?: unknown;
    clientMessageId?: unknown;
  };

  if (type === 'assistant_message' && typeof text === 'string' && typeof messageId === 'string') {
    const recommendation = findRecommendation(text);

    return (recommendation === null ? null : { kind: 'replace', messageId, recommendation });
  }

  const isPersonMessage = (typeof clientMessageId === 'string' && clientMessageId !== '');
  const isClear = (typeof text === 'string' && text.trim() === `/${CLEAR_COMMAND_NAME}`);

  return (type === 'user_message' && (isPersonMessage || isClear) ? { kind: 'clear' } : null);
}

/** What the agent's recent timeline says about its held offer: the latest row that says anything wins. */
async function readOfferChange(paseo: PaseoClient, agentId: string): Promise<OfferChange> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({
    direction: 'tail',
    limit: RECENT_ROW_LIMIT,
    wholeTurns: true,
  });

  for (let entryIndex = page.entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
    const offerChange = offerChangeOf(page.entries[entryIndex]?.item);

    if (offerChange !== null) {
      return offerChange;
    }
  }

  return { kind: 'keep' };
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
  let lastEvent: CommandOffersEvent = { agents: [], clearableAgents: [], clearConfirmSeconds, workflowRouting };
  let lastKey = '';

  // What each agent holds, and the snapshot it was read at, so an unchanged agent
  // is not read again. Kept while the agent runs, so its offer comes back once it
  // is idle again unless the new turns replaced or cleared it.
  const heldOffers = new Map<string, HeldOffers>();

  // What presses used up of a reply's recommendation, per agent; read again, the
  // reply offers only what is left.
  const usedOffers = new Map<string, UsedOffers>();

  // Each agent's session command list.
  const commandLists = new Map<string, CommandList>();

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
    const cached = commandLists.get(agentId);
    if (cached !== undefined && Date.now() - cached.readAt < COMMAND_LIST_TTL_MS) {
      return cached.names;
    }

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

    commandLists.set(agentId, { names, readAt: Date.now() });
    return names;
  };

  // The offers an agent holds once its recent timeline is read, starting from what it held before.
  const readOffers = async (
    paseo: PaseoClient,
    agentId: string,
    workspaceId: string,
    provider: string,
    previousOffers: AgentCommandOffers | null,
  ): Promise<AgentCommandOffers | null> => {
    const offerChange = await readOfferChange(paseo, agentId);
    if (offerChange.kind === 'keep') {
      return previousOffers;
    }

    if (offerChange.kind === 'clear') {
      return null;
    }

    const used = usedOffers.get(agentId);
    const usedOnThisReply = (used?.messageId === offerChange.messageId ? used : undefined);
    if (usedOnThisReply?.isWholeUsed === true) {
      return null;
    }

    const names = await readCommandNames(paseo, agentId, provider);
    if (names === null) {
      return previousOffers;
    }

    const offers: CommandOffer[] = [];
    for (const candidate of offerChange.recommendation.candidates) {
      const runnable = narrowToRunnableSteps(candidate, names, provider);
      if (runnable === null) {
        continue;
      }

      const offer = toCommandOffer(runnable);
      if (usedOnThisReply?.pressedLabels.has(offer.label) !== true) {
        offers.push(offer);
      }
    }

    return (offers.length > 0 ? { agentId, workspaceId, provider, messageId: offerChange.messageId, offers } : null);
  };

  const readAgents = async (paseo: PaseoClient): Promise<AgentsReading> => {
    const listing = await paseo.agents.list();
    const agents: AgentCommandOffers[] = [];
    const clearableAgents: ClearableAgent[] = [];
    const listed = new Set<string>();
    for (const { agent } of listing.entries) {
      listed.add(agent.id);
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

      const held = heldOffers.get(agent.id);
      const opensNewChat = !canClearInPlace(agent.provider);
      // A fresh chat can be created for a closed native session without resuming it.
      if (
        agent.pendingPermissions.length === 0 &&
        (agent.status === 'idle' || (opensNewChat && agent.status === 'closed'))
      ) {
        clearableAgents.push({ agentId: agent.id, workspaceId: agent.workspaceId, opensNewChat });
      }

      // Paseo closes an agent after an idle hour, and reading a closed agent's
      // timeline or commands would resume it. Its timeline has not changed since
      // it sat idle, so the offers held then are shown again, unread.
      if (agent.status === 'closed') {
        if (held?.offers !== undefined && held.offers !== null) {
          agents.push(held.offers);
        }

        continue;
      }

      // A running or blocked agent's pills are hidden, but what it holds is kept
      // for its next idle read to start from.
      if (agent.status !== 'idle' || agent.pendingPermissions.length > 0) {
        continue;
      }

      const offers = (
        held?.updatedAt === agent.updatedAt ?
        held.offers :
        await readOffers(paseo, agent.id, agent.workspaceId, agent.provider, held?.offers ?? null)
      );
      heldOffers.set(agent.id, { updatedAt: agent.updatedAt, offers });
      if (offers !== null) {
        agents.push(offers);
      }
    }

    for (const agentId of heldOffers.keys()) {
      if (!listed.has(agentId)) {
        heldOffers.delete(agentId);
        usedOffers.delete(agentId);
        commandLists.delete(agentId);
      }
    }

    return { agents, clearableAgents };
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
      const reading = await readAgents(latestPaseo);
      publish({ ...reading, clearConfirmSeconds, workflowRouting });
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

  // Unwatched, an agent may reply and then be closed before the next poll, so
  // what was held is dropped rather than shown for a closed agent later.
  const stopPolling = (): void => {
    clearInterval(pollTimer);
    pollTimer = undefined;
    heldOffers.clear();
    lastEvent = { agents: [], clearableAgents: [], clearConfirmSeconds, workflowRouting };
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

  // Finds the pressed offer and uses it up, or answers why the press is refused.
  const claimOffer = (agentId: string, messageId: string, label: string): readonly string[] | string => {
    const current = lastEvent.agents.find((agent) => agent.agentId === agentId);
    if (current === undefined || current.messageId !== messageId) {
      return 'The recommendation has changed since the button was shown.';
    }

    const offer = current.offers.find((candidate) => candidate.label === label);
    if (offer === undefined) {
      return 'The recommendation no longer offers this command.';
    }

    if (pressedAgents.has(agentId)) {
      return 'Commands are already being sent to this agent.';
    }

    // A press on the recommended block uses up the whole recommendation: the
    // alternatives were choices instead of it, and the next reply recommends
    // afresh. A press on an alternative uses up that offer alone, and the rest is
    // held for the next idle read to start from, read again since the turn the
    // press starts changes the agent.
    const previouslyUsed = usedOffers.get(agentId);
    const earlierLabels = (previouslyUsed?.messageId === messageId ? previouslyUsed.pressedLabels : []);
    const pressedLabels = new Set<string>(earlierLabels);
    pressedLabels.add(offer.label);
    usedOffers.set(agentId, { messageId, isWholeUsed: offer.isRecommended, pressedLabels });

    const remainingOffers = current.offers.filter((candidate) => candidate.label !== offer.label);
    if (offer.isRecommended || remainingOffers.length === 0) {
      heldOffers.delete(agentId);
    } else {
      heldOffers.set(agentId, { updatedAt: '', offers: { ...current, offers: remainingOffers } });
    }

    return promptsForOffer(current.provider, offer.lines);
  };

  server.handle(newChatDefaultRead, ({ provider }) => newChatDefaultForStart(baseProviderId(provider)));

  // The client ran the offer's skill in a new chat of another provider; the offer
  // is used up here as a press would use it, and nothing is sent to this agent.
  server.handle(commandOfferHandOff, ({ agentId, messageId, label }) => {
    const claimed = claimOffer(agentId, messageId, label);
    if (typeof claimed === 'string') {
      return { isStarted: false, reason: claimed };
    }

    void poll();
    return { isStarted: true, reason: null };
  });

  server.handle(commandOfferRun, ({ agentId, messageId, label }, { paseo }) => {
    const prompts = claimOffer(agentId, messageId, label);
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

        heldOffers.delete(agentId);
        usedOffers.delete(agentId);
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
