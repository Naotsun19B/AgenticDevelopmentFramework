// Which agents wait on a structured question right now. Paseo represents it
// as a permission request, so the permission hooks tell when one opens and
// when it is answered or withdrawn; every subscribed client gets the whole list
// again on each change. The list lives in memory, so each new subscription also
// reads the questions agents already wait on, which a plugin reload or daemon
// restart would otherwise lose until the next question.

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import {
  pendingQuestionsWatch,
  saveQuestionImage,
  type PendingQuestion,
  type PendingQuestionsEvent,
} from '../shared/contracts';
import { storeQuestionImage } from './question-images';
import { closeNativeQuestion, type NativeQuestionLog, openNativeQuestion } from './native-question-log';

/** Claude has an existing writer. Codex and Antigravity use the native log bridge. */
function usesNativeLog(provider: string): boolean {
  const native = baseProviderId(provider);
  return native === 'codex' || native === 'antigravity';
}

/** The question texts of a Paseo question request, in order. */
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
    .filter((text): text is string => typeof text === 'string' && text.trim() !== '');
}

/** The tool_use ID Paseo's Claude provider puts on the request's metadata; empty when absent. */
function toolUseIdOf(metadata: unknown): string {
  const identifiers = (metadata as { toolUseId?: unknown; itemId?: unknown } | null | undefined);
  const identifier = identifiers?.toolUseId ?? identifiers?.itemId;
  return (typeof identifier === 'string' ? identifier : '');
}

/** Tracks the waiting questions and serves them to clients. */
export function registerPendingQuestions(server: PluginServerContext): void {
  // The waiting question of each agent, by agent ID.
  const pendingByAgent = new Map<string, PendingQuestion>();
  server.handle(saveQuestionImage, async ({ requestId, image }) => {
    if (!Array.from(pendingByAgent.values()).some((pending) => pending.requestId === requestId)) {
      throw new Error('Question is no longer pending');
    }

    return await storeQuestionImage(image);
  });

  const nativeLogs = new Map<string, Promise<NativeQuestionLog | undefined>>();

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
    if (!usesNativeLog(agent.provider) && request.name !== 'AskUserQuestion') {
      return;
    }

    const questionTexts = questionTextsOf(request.input);
    if (request.kind !== 'question' || questionTexts.length === 0 || agent.workspaceId === null || agent.background) {
      return;
    }

    const toolUseId = toolUseIdOf(request.metadata) || request.id;
    if (usesNativeLog(agent.provider)) {
      nativeLogs.set(agent.id, openNativeQuestion(
        agent.cwd, agent.id, toolUseId, request.input, request.description ?? '',
      ).catch((error: unknown) => {
        console.error('[question-assist] could not record a native question:', error);
        return undefined;
      }));
    }

    pendingByAgent.set(agent.id, {
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      requestId: request.id,
      toolUseId,
      directory: agent.cwd,
      questionTexts,
    });
    broadcast();
  });

  server.addHook('agent.permission.after', async ({ agent, requestId, resolution }) => {
    if (pendingByAgent.get(agent.id)?.requestId === requestId) {
      pendingByAgent.delete(agent.id);
      broadcast();
      const nativeLog = nativeLogs.get(agent.id);
      nativeLogs.delete(agent.id);
      const log = await nativeLog;
      if (log !== undefined) {
        try {
          closeNativeQuestion(log, resolution.behavior === 'allow', (
            resolution.behavior === 'allow' ? resolution.updatedInput : undefined
          ));
        } catch (error: unknown) {
          console.error('[question-assist] could not update a native question:', error);
        }
      }
    }
  });

  // A closed or archived agent answers nothing more; its pill goes with it.
  const forgetAgent = async ({ agent }: { agent: { id: string } }): Promise<void> => {
    const nativeLog = nativeLogs.get(agent.id);
    nativeLogs.delete(agent.id);
    if (pendingByAgent.delete(agent.id)) {
      broadcast();
    }

    const log = await nativeLog;
    if (log !== undefined) {
      try {
        closeNativeQuestion(log, false);
      } catch (error: unknown) {
        console.error('[question-assist] could not close a native question:', error);
      }
    }
  };
  server.addHook('agent.close.after', forgetAgent);
  server.addHook('agent.archive.after', forgetAgent);

  // Adds the questions running agents already wait on and the hooks never saw.
  const recoverWaitingQuestions = async (paseo: PluginSubscriptionContext['paseo']): Promise<void> => {
    const listing = await paseo.agents.list({ filter: { statuses: ['running'] } });
    let isChanged = false;
    for (const { agent } of listing.entries) {
      const request = agent.pendingPermissions.find((pending) => (
        (usesNativeLog(agent.provider) || pending.name === 'AskUserQuestion') &&
        pending.kind === 'question' && questionTextsOf(pending.input).length > 0
      ));
      if (request === undefined || !agent.workspaceId || agent.background || pendingByAgent.has(agent.id)) {
        continue;
      }

      pendingByAgent.set(agent.id, {
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        requestId: request.id,
        toolUseId: toolUseIdOf(request.metadata) || request.id,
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
