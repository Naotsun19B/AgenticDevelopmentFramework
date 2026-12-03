// Reads what each idle Claude agent's latest reply recommends and streams it as
// offers, and runs a pressed offer's commands. Agents are polled while a client is
// subscribed: a reply is read again only when the agent's snapshot has changed,
// and the session's command list is kept for a while, so an idle poll costs one
// agent listing.

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import {
  type AgentCommandOffers,
  type CommandOffer,
  type CommandOffersEvent,
  commandOfferRun,
  commandOffersWatch,
} from '../shared/contracts';
import {
  CLEAR_COMMAND_NAME,
  type CommandCandidate,
  findCommandCandidates,
  formatButtonLabel,
  formatCommandLine,
} from './vendored-modules/command-buttons/command-lines';

/** How often the agents are read while a client is subscribed. */
const POLL_INTERVAL_MS = 3000;

/** How long a session's command list is trusted before it is asked for again. */
const COMMAND_LIST_TTL_MS = 5 * 60 * 1000;

/** The Paseo client handed to subscription and RPC handlers. */
type PaseoClient = PluginSubscriptionContext['paseo'];

/** An agent's latest reply, as read from its timeline. */
interface LatestReply {
  // The reply's message ID.
  messageId: string;

  // The reply's markdown.
  text: string;
}

/** What was read for one agent at one snapshot. */
interface ReadReply {
  // The agent snapshot's update time the read belongs to.
  updatedAt: string;

  // The offers read, or null when the latest reply recommends nothing runnable.
  offers: AgentCommandOffers | null;
}

/** A session's command names, and when they were asked for. */
interface CommandList {
  // The names of the commands and skills the session loaded.
  names: ReadonlySet<string>;

  // When the list was asked for, in epoch milliseconds.
  readAt: number;
}

/**
 * Answers the candidate as the session can run it, or null when it cannot. Only a
 * plugin's command (`/plugin:name`) the session loaded may run. Paseo's command
 * list does not tell built-in commands from skills, and a built-in acts on the
 * session itself, so a bare name is refused. The one exception is a leading
 * `/clear`, dropped where the session has none. A sequence with any other
 * unknown step is refused whole, so a press never runs half of it.
 */
function narrowToRunnableSteps(candidate: CommandCandidate, names: ReadonlySet<string>): CommandCandidate | null {
  const commandSteps = candidate.steps.filter((step) => step.name !== CLEAR_COMMAND_NAME);
  const isEveryStepRunnable = commandSteps.every((step) => step.name.includes(':') && names.has(step.name));

  if (commandSteps.length === 0 || !isEveryStepRunnable) {
    return null;
  }

  return { steps: (names.has(CLEAR_COMMAND_NAME) ? candidate.steps : commandSteps) };
}

/** The agent's latest reply, or null unless its last turn ended on one. */
async function readLatestReply(paseo: PaseoClient, agentId: string): Promise<LatestReply | null> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: 'tail', limit: 1, wholeTurns: true });
  const lastEntry = page.entries[page.entries.length - 1];
  const lastItem: unknown = lastEntry?.item;
  if (typeof lastItem !== 'object' || lastItem === null) {
    return null;
  }

  const { type, text, messageId } = lastItem as { type?: unknown; text?: unknown; messageId?: unknown };
  if (type !== 'assistant_message' || typeof text !== 'string' || typeof messageId !== 'string') {
    return null;
  }

  return { messageId, text };
}

/** Serves the offer stream and the press RPC. */
export function registerOfferWatch(server: PluginServerContext): void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: CommandOffersEvent) => Promise<void>>();

  // The last list sent, to send again only on a change.
  let lastEvent: CommandOffersEvent = { agents: [] };
  let lastKey = '';

  // What was read for each agent, so an unchanged agent is not read again. An
  // entry is kept only while the poll has watched the agent sit idle since the
  // read, so it still matches the latest reply once Paseo closes the agent.
  const readReplies = new Map<string, ReadReply>();

  // Each agent's session command list.
  const commandLists = new Map<string, CommandList>();

  // The agents a press is sending commands to; their pills stay hidden meanwhile.
  const pressedAgents = new Set<string>();

  // The client the poll lists agents with, kept from the latest subscription.
  let latestPaseo: PaseoClient | undefined;

  // The running poll, and whether one read is in flight.
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let isPolling = false;

  const readCommandNames = async (paseo: PaseoClient, agentId: string): Promise<ReadonlySet<string> | null> => {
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
    commandLists.set(agentId, { names, readAt: Date.now() });
    return names;
  };

  const readOffers = async (
    paseo: PaseoClient,
    agentId: string,
    workspaceId: string,
  ): Promise<AgentCommandOffers | null> => {
    const reply = await readLatestReply(paseo, agentId);
    if (reply === null) {
      return null;
    }

    const candidates = findCommandCandidates(reply.text);
    if (candidates.length === 0) {
      return null;
    }

    const names = await readCommandNames(paseo, agentId);
    if (names === null) {
      return null;
    }

    const offers: CommandOffer[] = [];
    for (const candidate of candidates) {
      const runnable = narrowToRunnableSteps(candidate, names);
      if (runnable !== null) {
        offers.push({ label: formatButtonLabel(runnable), lines: runnable.steps.map(formatCommandLine) });
      }
    }

    return (offers.length > 0 ? { agentId, workspaceId, messageId: reply.messageId, offers } : null);
  };

  const readAgentOffers = async (paseo: PaseoClient): Promise<AgentCommandOffers[]> => {
    const listing = await paseo.agents.list();
    const agents: AgentCommandOffers[] = [];
    const listed = new Set<string>();
    for (const { agent } of listing.entries) {
      listed.add(agent.id);
      const isCandidate = (
        agent.provider === 'claude' &&
        agent.workspaceId !== undefined &&
        agent.background !== true &&
        !agent.archivedAt &&
        !pressedAgents.has(agent.id)
      );
      if (!isCandidate || agent.workspaceId === undefined) {
        continue;
      }

      // Paseo closes an agent after an idle hour, and reading a closed agent's
      // timeline or commands would resume it. Its reply has not changed since it
      // sat idle, so the offers read then are shown again, unread.
      if (agent.status === 'closed') {
        const closedOffers = readReplies.get(agent.id)?.offers;
        if (closedOffers !== undefined && closedOffers !== null) {
          agents.push(closedOffers);
        }

        continue;
      }

      // A running or blocked agent's next reply replaces what was read.
      if (agent.status !== 'idle' || agent.pendingPermissions.length > 0) {
        readReplies.delete(agent.id);
        continue;
      }

      const previous = readReplies.get(agent.id);
      const offers = (
        previous?.updatedAt === agent.updatedAt ?
        previous.offers :
        await readOffers(paseo, agent.id, agent.workspaceId)
      );
      readReplies.set(agent.id, { updatedAt: agent.updatedAt, offers });
      if (offers !== null) {
        agents.push(offers);
      }
    }

    for (const agentId of readReplies.keys()) {
      if (!listed.has(agentId)) {
        readReplies.delete(agentId);
        commandLists.delete(agentId);
      }
    }

    return agents;
  };

  const poll = async (): Promise<void> => {
    if (isPolling || latestPaseo === undefined) {
      return;
    }

    isPolling = true;
    try {
      const agents = await readAgentOffers(latestPaseo);
      const key = JSON.stringify(agents);
      if (key !== lastKey) {
        lastKey = key;
        lastEvent = { agents };
        for (const push of subscribers) {
          void push(lastEvent);
        }
      }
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
  // what was read is dropped rather than shown for a closed agent later.
  const stopPolling = (): void => {
    clearInterval(pollTimer);
    pollTimer = undefined;
    readReplies.clear();
    lastEvent = { agents: [] };
    lastKey = '';
  };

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

  server.handle(commandOfferRun, ({ agentId, messageId, label }, { paseo }) => {
    const current = lastEvent.agents.find((agent) => agent.agentId === agentId);
    if (current === undefined || current.messageId !== messageId) {
      return { isStarted: false, reason: 'The reply has changed since the button was shown.' };
    }

    const offer = current.offers.find((candidate) => candidate.label === label);
    if (offer === undefined) {
      return { isStarted: false, reason: 'The reply no longer recommends this command.' };
    }

    if (pressedAgents.has(agentId)) {
      return { isStarted: false, reason: 'Commands are already being sent to this agent.' };
    }

    pressedAgents.add(agentId);
    void sendLines(paseo, agentId, offer.lines)
      .catch((error: unknown) => console.error('[command-buttons] could not send the commands:', error))
      .finally(() => {
        pressedAgents.delete(agentId);
        void poll();
      });
    void poll();
    return { isStarted: true, reason: null };
  });
}
