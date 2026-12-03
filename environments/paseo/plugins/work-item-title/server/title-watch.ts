// Renames an agent when a turn starts on a workflow skill whose arguments name a
// work item. Every provider's agent is handled the same way, since the message
// is read from Paseo's timeline rather than from the harness.
//
// `agent.turn.before` carries no message, so the turn's own user message is read
// with a timeline refetch. Paseo announces the turn just before it records the
// message, and a message the provider echoes back arrives later still, so the
// read is tried a few times. Only the message of this very turn counts: an older
// one would rename the agent again on every turn and undo a person's own rename.

import type { PluginHookAgent, PluginHookContext, PluginServerContext } from '@getpaseo/plugin/server';

import { renameAgent } from './agent-rename';
import { parseWorkflowCommand, readTitle } from './title-script';

/** The Paseo client a hook receives. */
type PaseoClient = PluginHookContext['paseo'];

/** How many of the latest timeline rows are read, widened by Paseo to whole turns. */
const RECENT_ROW_LIMIT = 10;

/** How many times the turn's message is looked for before the turn is left alone. */
const MESSAGE_READ_ATTEMPTS = 6;

/** How long to wait between two looks for the turn's message. */
const MESSAGE_READ_INTERVAL_MS = 500;

/** Resolves after `delayMs`, or at once when `signal` aborts. */
function sleep(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, delayMs);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** The text of a timeline row when it is the user message of `turnId`, else null. */
function userMessageTextOf(entry: { item: unknown; turnId?: string }, turnId: string): string | null {
  if (entry.turnId !== turnId || typeof entry.item !== 'object' || entry.item === null) {
    return null;
  }

  const { type, text } = entry.item as { type?: unknown; text?: unknown };
  return (type === 'user_message' && typeof text === 'string' ? text : null);
}

/** The user message that started `turnId`, or null when it has not appeared after a few looks. */
async function readTurnMessage(
  paseo: PaseoClient,
  agentId: string,
  turnId: string,
  signal: AbortSignal,
): Promise<string | null> {
  for (let attempt = 0; attempt < MESSAGE_READ_ATTEMPTS && !signal.aborted; attempt += 1) {
    if (attempt > 0) {
      await sleep(MESSAGE_READ_INTERVAL_MS, signal);
    }

    const page = await paseo.agents.ref(agentId).timeline.refetch({
      direction: 'tail',
      limit: RECENT_ROW_LIMIT,
      wholeTurns: true,
    });
    for (const entry of page.entries) {
      const text = userMessageTextOf(entry, turnId);
      if (text !== null) {
        return text;
      }
    }
  }

  return null;
}

/** Renames the agent after the work item its turn starts on, when it starts on one. */
async function nameAgentForTurn(
  paseo: PaseoClient,
  agent: PluginHookAgent,
  turnId: string,
  signal: AbortSignal,
): Promise<void> {
  const message = await readTurnMessage(paseo, agent.id, turnId, signal);
  const command = (message === null ? null : parseWorkflowCommand(message));
  if (command === null) {
    return;
  }

  const title = await readTitle(command, agent.cwd);
  if (title === null || title === agent.title || signal.aborted) {
    return;
  }

  await renameAgent(agent.id, title);
}

/** Watches the turns of every agent the person works with. */
export function registerTitleWatch(server: PluginServerContext): void {
  // Paseo does not wait for this hook, so the reads and the rename never hold the turn up.
  server.addHook('agent.turn.before', async ({ agent, turnId }, { paseo, signal }) => {
    // A helper agent hidden from the person has no name anyone reads.
    if (agent.background || turnId === null) {
      return;
    }

    try {
      await nameAgentForTurn(paseo, agent, turnId, signal);
    } catch (error: unknown) {
      // The name stays as it was; a failed rename must not disturb the turn.
      console.error(`[work-item-title] could not name ${agent.id}:`, error);
    }
  });
}
