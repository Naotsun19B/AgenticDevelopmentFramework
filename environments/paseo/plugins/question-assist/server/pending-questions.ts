// Which agents wait on an AskUserQuestion call right now. Paseo turns the call
// into a permission request, so the permission hooks tell when one opens and
// when it is answered or withdrawn; every subscribed client gets the whole list
// again on each change. The list lives in memory, so each new subscription also
// reads the questions agents already wait on, which a plugin reload or daemon
// restart would otherwise lose until the next question.

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import { pendingQuestionsWatch, type PendingQuestion, type PendingQuestionsEvent } from '../shared/contracts';

/** The tool whose permission requests are questions. */
const QUESTION_TOOL = 'AskUserQuestion';

/** The question texts of an AskUserQuestion input, in order; empty when the input has another shape. */
function questionTextsOf(input: unknown): string[] {
  const questions = (typeof input === 'object' && input !== null ? (input as { questions?: unknown }).questions : undefined);
  if (!Array.isArray(questions)) {
    return [];
  }

  return questions
    .map((question: unknown) => (
      typeof question === 'object' && question !== null ?
      (question as { question?: unknown }).question :
      undefined
    ))
    .filter((text): text is string => typeof text === 'string');
}

/** The tool_use ID Paseo's Claude provider puts on the request's metadata; empty when absent. */
function toolUseIdOf(metadata: unknown): string {
  const toolUseId = (typeof metadata === 'object' && metadata !== null ? (metadata as { toolUseId?: unknown }).toolUseId : undefined);
  return (typeof toolUseId === 'string' ? toolUseId : '');
}

/** Tracks the waiting questions and serves them to clients. */
export function registerPendingQuestions(server: PluginServerContext): void {
  // The waiting question of each agent, by agent ID.
  const pendingByAgent = new Map<string, PendingQuestion>();

  // The push function of each subscribed client.
  const subscribers = new Set<(event: PendingQuestionsEvent) => Promise<void>>();

  const snapshot = (): PendingQuestionsEvent => ({ pending: Array.from(pendingByAgent.values()) });
  const broadcast = (): void => {
    const event = snapshot();
    for (const push of subscribers) {
      void push(event);
    }
  };

  server.addHook('agent.permission.before', async ({ agent, request }) => {
    if (request.name !== QUESTION_TOOL || agent.workspaceId === null || agent.background) {
      return;
    }

    pendingByAgent.set(agent.id, {
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      requestId: request.id,
      toolUseId: toolUseIdOf(request.metadata),
      directory: agent.cwd,
      questionTexts: questionTextsOf(request.input),
    });
    broadcast();
  });

  server.addHook('agent.permission.after', async ({ agent, requestId }) => {
    if (pendingByAgent.get(agent.id)?.requestId === requestId) {
      pendingByAgent.delete(agent.id);
      broadcast();
    }
  });

  // A closed or archived agent answers nothing more; its pill goes with it.
  const forgetAgent = async ({ agent }: { agent: { id: string } }): Promise<void> => {
    if (pendingByAgent.delete(agent.id)) {
      broadcast();
    }
  };
  server.addHook('agent.close.after', forgetAgent);
  server.addHook('agent.archive.after', forgetAgent);

  // Adds the questions running agents already wait on and the hooks never saw.
  const recoverWaitingQuestions = async (paseo: PluginSubscriptionContext['paseo']): Promise<void> => {
    const listing = await paseo.agents.list({ filter: { statuses: ['running'] } });
    let isChanged = false;
    for (const { agent } of listing.entries) {
      const request = agent.pendingPermissions.find((pending) => pending.name === QUESTION_TOOL);
      if (request === undefined || !agent.workspaceId || agent.background || pendingByAgent.has(agent.id)) {
        continue;
      }

      pendingByAgent.set(agent.id, {
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        requestId: request.id,
        toolUseId: toolUseIdOf(request.metadata),
        directory: agent.cwd,
        questionTexts: questionTextsOf(request.input),
      });
      isChanged = true;
    }

    if (isChanged) {
      broadcast();
    }
  };

  // Not async: Paseo closes a subscription once its handler's promise settles, so
  // an async handler would end the stream right after the first list.
  server.handle(pendingQuestionsWatch, (_input, { push, signal, paseo }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => subscribers.delete(push), { once: true });
    void push(snapshot());
    recoverWaitingQuestions(paseo).catch((error: unknown) => {
      console.error('[question-assist] could not read the waiting questions:', error);
    });
  });
}
