import { randomUUID } from 'node:crypto';
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderPersistence,
  ProviderSessionConfig,
} from '@getpaseo/plugin/server/provider';
import { z } from 'zod';

type Open = Extract<ProviderInput, { type: 'session.open' }>;
type Prompt = Extract<ProviderInput, { type: 'session.prompt' }>;

const HISTORY = z.object({
  sessionId: z.string().min(1),
  previous: z.array(z.object({ sessionId: z.string().min(1), timestamp: z.string() })).default([]),
});

type History = z.infer<typeof HISTORY>;

interface Chat {
  // Internal ACP boundary ID, replaced on each clear.
  active: string;

  // Current launch options including any committed model or mode changes.
  config: ProviderSessionConfig;

  // Only the latest native ID is used for prompts.
  history: History;

  // Reject overlapping prompts while a replacement is opening.
  isOpening: boolean;

  // An interrupt during startup must also suppress the pending follow-up.
  isCanceled: boolean;

  // Active turns must be interrupted through the normal host controls.
  isRunning: boolean;
}

interface Child {
  // Internal ID of the top-level session that started this subagent.
  root: string;

  // Paseo session receiving the events. Missing while the top-level session is still opening.
  owner?: string;
}

interface Staged {
  // Internal ACP boundary ID.
  sessionId: string;

  // Everything received so far. Collection continues until the session is adopted or discarded.
  events: ProviderEvent[];

  // The event describing the opened top-level session.
  opened: Extract<ProviderEvent, { type: 'session.opened' }>;

  // Native resume state.
  native: History;
}

/** Keep native v1 handles for ordinary sessions and imported conversations. */
function saved(history: History): ProviderPersistence {
  return (history.previous.length ? { version: 2, data: history } : { version: 1, data: { sessionId: history.sessionId } });
}

/** Accept a standalone first line only. Leave command arguments and other content intact. */
function afterClear(input: Prompt): Prompt | null | undefined {
  const message = input.prompt.input;
  if (message.type !== 'message' || message.content[0]?.type !== 'text') {
    return undefined;
  }

  const first = message.content[0];
  const prefix = /^\/clear[ \t]*(?:\r?\n|$)/u.exec(first.text);
  if (!prefix) {
    return undefined;
  }

  const text = first.text.slice(prefix[0].length);
  const content = message.content.slice(1);
  if (text) {
    content.unshift({ ...first, text });
  }

  return (content.length ? { ...input, prompt: { ...input.prompt, input: { ...message, content } } } : null);
}

/** Keep one Paseo session while rotating isolated ACP processes. */
export function withSessionSwitch(connection: ProviderConnection): ProviderConnection {
  const chats = new Map<string, Chat>();
  const owners = new Map<string, string>();
  const listeners = new Set<(event: ProviderEvent) => void>();
  const requests = new Map<string, (event: ProviderEvent) => void>();
  const buffered = new Map<string, ProviderEvent[]>();
  // Subagents outlive a switch until their closing events arrive, so each keeps its own destination.
  const children = new Map<string, Child>();

  function emit(event: ProviderEvent): void {
    for (const listener of listeners) {
      listener(event);
    }
  }

  function publish(sessionId: string, chat: Chat, event: ProviderEvent): void {
    if (event.type === 'session.config') {
      const { model, mode, thinkingOption } = event.config;
      chat.config = { ...chat.config, model, mode, thinkingOption };
    } else if (event.type === 'session.turn') {
      chat.isRunning = event.state === 'started';
    } else if (event.type === 'session.closed') {
      owners.delete(chat.active);
      chats.delete(sessionId);
    }

    if ('sessionId' in event) {
      emit({ ...event, sessionId });
    }
  }

  /** Subagent IDs stay as they are. Only a top-level parent has a different public ID. */
  function publishChild(root: string, owner: string, event: ProviderEvent): void {
    if (event.type === 'session.opened' && event.parentSessionId === root) {
      emit({ ...event, parentSessionId: owner });
    } else {
      emit(event);
    }
  }

  /** Return the subagent an event belongs to, following session.opened and session.closed. */
  function trackChild(event: Extract<ProviderEvent, { sessionId: string }>): Child | undefined {
    if (event.type === 'session.opened' && event.parentSessionId) {
      const parent = children.get(event.parentSessionId);
      children.set(event.sessionId, (
        parent ?
        { ...parent } :
        { root: event.parentSessionId, owner: owners.get(event.parentSessionId) }
      ));
    }

    const child = children.get(event.sessionId);
    if (event.type === 'session.closed') {
      children.delete(event.sessionId);
    }

    return child;
  }

  connection.onEvent((event) => {
    const child = ('sessionId' in event ? trackChild(event) : undefined);
    const pending = ('sessionId' in event ? buffered.get(child?.root ?? event.sessionId) : undefined);
    pending?.push(event);

    const callback = ('requestId' in event && event.requestId ? requests.get(event.requestId) : undefined);
    if (callback) {
      callback(event);
      return;
    }

    if (pending) {
      return;
    }

    if (child) {
      if (child.owner) {
        publishChild(child.root, child.owner, event);
      }
      return;
    }

    if ('sessionId' in event) {
      const owner = owners.get(event.sessionId);
      const chat = owner && chats.get(owner);
      if (owner && chat) {
        publish(owner, chat, event);
      }
      return;
    }

    emit(event);
  });

  function retire(sessionId: string): void {
    owners.delete(sessionId);
    const requestId = randomUUID();
    requests.set(requestId, () => requests.delete(requestId));
    void connection.send({ type: 'session.close', requestId, sessionId }).catch(() => requests.delete(requestId));
  }

  function discard(sessionId: string): void {
    buffered.delete(sessionId);
    retire(sessionId);
  }

  /** Stop buffering and route later subagent events to the chat. The caller publishes the returned events. */
  function adopt(staged: Staged, owner: string): readonly ProviderEvent[] {
    buffered.delete(staged.sessionId);
    for (const child of children.values()) {
      if (child.root === staged.sessionId) {
        child.owner = owner;
      }
    }

    return staged.events;
  }

  // send() only admits an operation. Wait for ready before retiring the previous session.
  async function stage(
    config: ProviderSessionConfig,
    persistence?: ProviderPersistence,
    history: Open['history'] = 'skip',
  ): Promise<Staged> {
    const sessionId = randomUUID();
    const requestId = randomUUID();
    const events: ProviderEvent[] = [];
    buffered.set(sessionId, events);
    try {
      await new Promise<void>((resolve, reject) => {
        requests.set(requestId, (event) => {
          if (event.type === 'session.ready') {
            resolve();
          } else if (event.type === 'request.failed') {
            reject(new Error(event.error.message));
          }
        });
        void connection.send({ type: 'session.open', requestId, sessionId, config, persistence, history }).catch(reject);
      });

      const opened = events.find((event) => event.type === 'session.opened' && event.sessionId === sessionId);
      if (opened?.type !== 'session.opened') {
        throw new Error('Antigravity did not open a session');
      }

      const native = HISTORY.parse(opened.persistence?.data);
      return { sessionId, events, opened, native };
    } catch (error) {
      discard(sessionId);
      throw error;
    } finally {
      requests.delete(requestId);
    }
  }

  function notice(sessionId: string, previous: string, next: string, timestamp: string): ProviderEvent {
    const id = 'antigravity-switch-' + next;
    const text = 'Antigravity switched to a new session: ' + previous + ' -> ' + next;
    return { type: 'timeline.item', sessionId, timestamp, item: { type: 'assistant_message', id, messageId: id, text } };
  }

  async function open(input: Open): Promise<void> {
    const { config, persistence, history, sessionId, requestId } = input;
    const stored = (persistence?.version === 2 ? HISTORY.parse(persistence.data) : undefined);
    const replay: { session: Staged; notice: ProviderEvent }[] = [];
    let current: Staged;
    try {
      if (stored && history === 'replay') {
        for (const [index, previous] of stored.previous.entries()) {
          const session = await stage(config, { version: 1, data: { sessionId: previous.sessionId } }, 'replay');
          const next = stored.previous[index + 1]?.sessionId ?? stored.sessionId;
          replay.push({ session, notice: notice(sessionId, previous.sessionId, next, previous.timestamp) });
          // Closing also ends the replayed subagents. Those events are still collected.
          retire(session.sessionId);
        }
      }

      current = await stage(config, persistence, history);
    } catch (error) {
      for (const { session } of replay) {
        buffered.delete(session.sessionId);
      }
      throw error;
    }

    const chat = {
      active: current.sessionId,
      config,
      history: stored ?? current.native,
      isOpening: false,
      isCanceled: false,
      isRunning: false,
    };
    chats.set(sessionId, chat);
    owners.set(current.sessionId, sessionId);
    emit({ ...current.opened, sessionId, requestId, persistence: saved(chat.history) });
    for (const { session, notice: switched } of replay) {
      for (const event of adopt(session, sessionId)) {
        if ('sessionId' in event && event.sessionId !== session.sessionId) {
          publishChild(session.sessionId, sessionId, event);
        } else if (event.type === 'timeline.item') {
          emit({ ...event, sessionId });
        }
      }
      emit(switched);
    }

    for (const event of adopt(current, sessionId)) {
      if ('sessionId' in event && event.sessionId !== current.sessionId) {
        publishChild(current.sessionId, sessionId, event);
      } else if (event.type !== 'session.opened' && event.type !== 'session.ready') {
        publish(sessionId, chat, event);
      }
    }
    emit({ type: 'session.ready', sessionId, requestId });
  }

  async function clear(chat: Chat, input: Prompt, follow: Prompt | null): Promise<void> {
    const { sessionId, prompt } = input;
    if (
      !chat.config.persist ||
      chat.isRunning ||
      prompt.delivery === 'steer' ||
      !connection.capabilities.includes('session.persistence')
    ) {
      throw new Error('Clear requires an idle persistent Antigravity session');
    }

    chat.isOpening = true;
    chat.isCanceled = false;
    try {
      const next = await stage(chat.config);
      const previous = chat.history.sessionId;
      if (chat.isCanceled || chats.get(sessionId) !== chat || previous === next.native.sessionId) {
        discard(next.sessionId);
        throw new Error('Antigravity session switch canceled');
      }

      const timestamp = new Date().toISOString();
      retire(chat.active);
      chat.active = next.sessionId;
      owners.set(chat.active, sessionId);
      chat.history = {
        sessionId: next.native.sessionId,
        previous: [...chat.history.previous, { sessionId: previous, timestamp }],
      };
      emit({ type: 'session.persistence', sessionId, persistence: saved(chat.history) });
      for (const event of adopt(next, sessionId)) {
        if ('sessionId' in event && event.sessionId !== next.sessionId) {
          publishChild(next.sessionId, sessionId, event);
        } else if (event.type === 'session.commands' || event.type === 'session.config') {
          publish(sessionId, chat, event);
        }
      }
      emit(notice(sessionId, previous, chat.history.sessionId, timestamp));
      if (follow) {
        await connection.send({ ...follow, sessionId: chat.active });
      } else {
        emit({
          type: 'session.prompt_result',
          sessionId,
          clientMessageId: prompt.clientMessageId,
          result: { type: 'completed' },
        });
      }
    } finally {
      chat.isOpening = false;
    }
  }

  return {
    ...connection,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(input) {
      if (input.type === 'session.open') {
        void open(input).catch((error: Error) => {
          emit({ type: 'request.failed', requestId: input.requestId, error: { message: error.message } });
        });
        return;
      }

      if (!('sessionId' in input)) {
        return connection.send(input);
      }

      if (children.has(input.sessionId)) {
        return connection.send(input);
      }

      const chat = chats.get(input.sessionId);
      if (!chat) {
        throw new Error('Unknown Antigravity session');
      }

      if (chat.isOpening && (input.type === 'session.interrupt' || input.type === 'session.close')) {
        chat.isCanceled = true;
      }

      if (input.type === 'session.prompt') {
        const follow = afterClear(input);
        if (chat.isOpening || follow !== undefined) {
          const operation = (
            chat.isOpening || follow === undefined ?
            Promise.reject(new Error('Clear in progress')) :
            clear(chat, input, follow)
          );
          void operation.catch((error: Error) => {
            emit({
              type: 'session.prompt_result',
              sessionId: input.sessionId,
              clientMessageId: input.prompt.clientMessageId,
              result: { type: 'failed', error: { message: error.message } },
            });
          });
          return;
        }
      }

      await connection.send({ ...input, sessionId: chat.active });
    },
    async close() {
      chats.clear();
      owners.clear();
      children.clear();
      buffered.clear();
      for (const [requestId, callback] of requests) {
        callback({ type: 'request.failed', requestId, error: { message: 'Connection closed' } });
      }
      await connection.close();
    },
  };
}
