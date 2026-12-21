import { randomUUID } from "node:crypto";
import { z } from 'zod';

import {
  CodexAppServerAgentClient,
  CodexAppServerAgentSession,
} from '../packages/server/src/server/agent/providers/codex-app-server-agent.js';
import type { AgentSession, AgentStreamEvent } from '../packages/server/src/server/agent/agent-sdk-types.js';
import type {
  ProviderInput,
  ProviderLaunch,
  ProviderRegistration,
  ProviderEvent,
  ProviderConnection,
  ProviderPersistence,
} from "@getpaseo/plugin/server/provider";
import {
  negotiateProviderCapabilities,
  parseProviderEvent,
} from "@getpaseo/plugin/server/provider";
import pino from "pino";

const supported = [
  "prompt.message",
  'prompt.steer',
  'prompt.command',
  "prompt.image",
  "prompt.output_schema",
  "session.configure",
  "session.list",
  "session.persistence",
  'session.subsession',
  "session.can_stop_runtime",
  "permission",
  "permission.tool_policy",
];

/** Use the same Codex installation, home and model provider as the host launch. */
function client(launch?: ProviderLaunch) {
  return new CodexAppServerAgentClient(
    pino({ level: "silent" }),
    launch
      ? {
          command: { mode: "replace", argv: [launch.command, ...launch.args] },
          env: launch.env,
        }
      : undefined,
  );
}

/** Keep the import handle stable across model and title changes. */
function handle(threadId: string) {
  return { version: 1, data: threadId };
}

// Only Paseo sees the chain. Codex receives a single native thread ID on resume.
const THREAD_HISTORY = z.object({
  threadId: z.string().min(1),
  previous: z.array(z.object({
    threadId: z.string().min(1),
    hasHistory: z.boolean(),
    timestamp: z.string(),
  })),
});
type ThreadHistory = z.infer<typeof THREAD_HISTORY>;

function restoreHistory(saved?: ProviderPersistence): ThreadHistory {
  if (!saved) {
    return { threadId: '', previous: [] };
  }

  if (saved.version === 1 && typeof saved.data === 'string' && saved.data) {
    return { threadId: saved.data, previous: [] };
  }

  if (saved.version === 2) {
    return THREAD_HISTORY.parse(saved.data);
  }

  throw new Error('Invalid Codex thread handle');
}

function switchNotice(previousId: string, nextId: string): object {
  return {
    type: 'assistant_message',
    text: `Codex switched to a new session: ${previousId} -> ${nextId}`,
    messageId: `codex-switch-${nextId}`,
  };
}

/** Translate the core agent interface to the public Paseo provider protocol. */
function connect(
  native: CodexAppServerAgentClient,
  capabilities: readonly string[],
): ProviderConnection {
  const listeners = new Set<(event: ProviderEvent) => void>();
  const sessions = new Map<string, AgentSession>();
  const active = new Map<string, string>();
  const subscriptions = new Map<string, () => void>();
  const histories = new Map<string, ThreadHistory>();
  const switchers = new Map<string, (current: AgentSession, signal: AbortSignal) => Promise<AgentSession>>();
  const switching = new Map<string, AbortController>();
  let disposed = false;

  function emit(event: unknown) {
    const parsed = parseProviderEvent(JSON.parse(JSON.stringify(event)));
    if (parsed && !disposed) {
      for (const listener of listeners) listener(parsed);
    }
  }

  function save(sessionId: string, threadId: string): void {
    const history = histories.get(sessionId);
    const persistence = (
      history?.previous.length ?
      { version: 2, data: { threadId, previous: history.previous } } :
      handle(threadId)
    );
    emit({ type: 'session.persistence', sessionId, persistence });
  }

  async function close(sessionId: string) {
    switching.get(sessionId)?.abort();
    switchers.delete(sessionId);
    histories.delete(sessionId);
    const session = sessions.get(sessionId);
    subscriptions.get(sessionId)?.();
    subscriptions.delete(sessionId);
    sessions.delete(sessionId);
    await session?.close();
  }

  async function config(sessionId: string, session: AgentSession) {
    const info = await session.getRuntimeInfo();
    emit({
      type: "session.config",
      sessionId,
      config: {
        model: info.model ?? undefined,
        mode: info.modeId ?? undefined,
        thinkingOption: info.thinkingOptionId ?? undefined,
        modes: await session.getAvailableModes(),
        models: [],
        thinkingOptions: [],
      },
    });
  }

  async function dispatch(input: ProviderInput) {
    if (disposed) throw new Error("Connection closed");
    if (input.type === "catalog") {
      const catalog = await native.fetchCatalog({ scope: "global", force: false });
      emit({
        type: "catalog",
        requestId: input.requestId,
        catalog: { ...catalog, defaultMode: catalog.defaultModeId },
      });
      return;
    }

    if (input.type === "sessions") return list(input);
    if (input.type === "session.open") return open(input);
    if (!("sessionId" in input)) throw new Error("Unsupported request: " + input.type);
    const session = sessions.get(input.sessionId);
    if (!session) throw new Error("Session is not open");
    if (input.type === "session.prompt") return sendPrompt(input, session);
    return control(input, session);
  }

  /** Keep session discovery scoped to the requested directory. */
  async function list(input: Extract<ProviderInput, { type: "sessions" }>) {
    const rows = await native.listImportableSessions({
      cwd: input.cwd,
      limit: input.query ? 500 : input.limit,
    });
    const query = input.query?.trim().toLowerCase();
    emit({
      type: "sessions",
      requestId: input.requestId,
      sessions: rows
        .filter(
          (row) =>
            !query ||
            [row.title, row.firstPromptPreview, row.cwd].some((text) =>
              text?.toLowerCase().includes(query),
            ),
        )
        .slice(0, input.limit ?? 20)
        .map((row) => ({
          persistence: handle(row.providerHandleId),
          cwd: row.cwd,
          title: row.title ?? undefined,
          description: row.firstPromptPreview ?? undefined,
          updatedAt: row.lastActivityAt.toISOString(),
        })),
    });
    return;
  }

  /** Restore native history before marking the session ready for a new turn. */
  async function open(input: Extract<ProviderInput, { type: "session.open" }>) {
    const { sessionId } = input;
    if (sessions.has(sessionId)) throw new Error("Duplicate session");
    const c = input.config;
    const settings = {
      provider: "codex",
      cwd: c.cwd,
      systemPrompt: c.systemPrompt,
      title: c.title,
      model: c.model,
      modeId: c.mode,
      thinkingOptionId: c.thinkingOption,
      providerOptions: c.providerOptions,
      mcpServers: c.mcpServers,
      toolPolicy: c.toolPolicy,
    };
    // Codex can filter inherited variables, so its launcher sets this ID for shell tools explicitly.
    const launch = { env: c.env, agentId: c.env?.PASEO_AGENT_ID };
    const history = restoreHistory(input.persistence);
    const saved = history.threadId;

    const session =
      saved
        ? await native.resumeSession({ sessionId: saved }, settings, launch)
        : await native.createSession(settings, launch, { persistSession: c.persist });
    if (disposed) {
      await session.close();
      return;
    }

    sessions.set(sessionId, session);
    histories.set(sessionId, history);
    try {
      const info = await session.getRuntimeInfo();
      if (saved && info.sessionId !== saved) throw new Error("Codex resumed another thread");
      emit({
        type: "session.opened",
        sessionId,
        requestId: input.requestId,
        capabilities,
        restoration: "core",
        cwd: c.cwd,
        title: c.title,
        persistence: input.persistence ?? (info.sessionId ? handle(info.sessionId) : undefined),
      });

      const timeline = (item: object, timestamp?: string, owner: string = sessionId) => {
        const data = { id: randomUUID(), ...item };
        emit({ type: 'timeline.item', sessionId: owner, item: data, timestamp });
      };

      // A child session survives multiple turns, including follow-up messages.
      const children = new Set<string>();
      const running = new Map<string, string>();
      const finishChild = (childId: string, state: 'completed' | 'failed' | 'canceled') => {
        const turnId = running.get(childId);
        if (!turnId) {
          return;
        }

        running.delete(childId);
        const error = (state === 'failed' ? { message: 'Codex subagent failed' } : undefined);
        emit({ type: 'session.turn', sessionId: childId, turnId, state, error });
      };

      /** Keep transcripts visible across /clear without leaving retired workers active. */
      const retireChildren = () => {
        for (const childId of running.keys()) {
          finishChild(childId, 'canceled');
        }
      };

      /** Use the same child session protocol for live events and history snapshots. */
      const relay = (event: Readonly<AgentStreamEvent>) => {
        if (event.type === 'timeline') {
          timeline(event.item, event.timestamp);
          return;
        }

        if (event.type !== 'provider_subagent' || !capabilities.includes('session.subsession')) {
          return;
        }

        const child = event.event;
        if (child.type === 'timeline') {
          if (children.has(child.id)) {
            timeline(child.item, child.timestamp, child.id);
          }
          return;
        }

        if (child.type === 'remove') {
          finishChild(child.id, 'canceled');
          return;
        }

        const isNew = !children.has(child.id);
        if (isNew) {
          const parent = child.parentSubagentId;
          emit({
            type: 'session.opened',
            sessionId: child.id,
            parentSessionId: (parent && children.has(parent) ? parent : sessionId),
            capabilities: ['session.subsession'],
            restoration: 'parent',
            cwd: c.cwd,
            title: child.title || undefined,
            description: child.description || undefined,
            toolCallId: child.toolCallId || undefined,
          });
          children.add(child.id);
        }

        // Replay can start with a terminal snapshot. Pair it with a start for the host.
        if (!running.has(child.id) && (isNew || child.status === 'running')) {
          const turnId = randomUUID();
          running.set(child.id, turnId);
          emit({ type: 'session.turn', sessionId: child.id, turnId, state: 'started' });
        }

        if (child.status && child.status !== 'running') {
          finishChild(child.id, child.status);
        }
      };

      if (saved && input.history === "replay") {
        for (const [index, previous] of history.previous.entries()) {
          if (previous.hasHistory) {
            const reader = await native.resumeSession(
              { sessionId: previous.threadId },
              settings,
              launch,
              { purpose: 'history' },
            );
            try {
              for await (const event of reader.streamHistory()) {
                relay(event);
              }
              retireChildren();
            } finally {
              await reader.close();
            }
          }

          const nextId = history.previous[index + 1]?.threadId ?? saved;
          timeline(switchNotice(previous.threadId, nextId), previous.timestamp);
        }

        for await (const event of session.streamHistory()) {
          relay(event);
        }
      }
      const observe = (target: AgentSession) => {
        return target.subscribe((event) => {
          if (sessions.get(sessionId) !== target) {
            return;
          }

          relay(event);
          if (event.type === "thread_started" && c.persist) {
            save(sessionId, event.sessionId);
          }
          if (event.type === "permission_requested") {
            emit({ type: "session.permission", sessionId, request: event.request });
          }
          if (event.type === "permission_resolved") {
            emit({
              type: "session.permission_resolved",
              sessionId,
              permissionId: event.requestId,
            });
          }
        });
      };
      subscriptions.set(sessionId, observe(session));
      // Prepare a new server without touching the active subscription until the rollout exists.
      switchers.set(sessionId, async (current, signal) => {
        if (!c.persist || !(current instanceof CodexAppServerAgentSession)) {
          throw new Error('A persistent Codex chat is required for /clear');
        }

        await current.getRuntimeInfo();
        const previousId = current.id;
        if (!previousId) {
          throw new Error('Missing current Codex thread ID');
        }

        const replacement = await native.createSession(current.freshSessionConfig(), launch);
        try {
          if (!(replacement instanceof CodexAppServerAgentSession)) {
            throw new Error('Unexpected Codex session');
          }

          const threadId = await replacement.persistEmptyThread();
          signal.throwIfAborted();
          if (threadId === previousId || sessions.get(sessionId) !== current) {
            throw new Error('Cannot switch Codex threads');
          }

          const timestamp = new Date().toISOString();
          const unsubscribe = observe(replacement);
          subscriptions.get(sessionId)?.();
          subscriptions.set(sessionId, unsubscribe);
          sessions.set(sessionId, replacement);
          retireChildren();
          history.previous.push({ threadId: previousId, hasHistory: Boolean(current.describePersistence()), timestamp });
          save(sessionId, threadId);
          timeline(switchNotice(previousId, threadId), timestamp);
          void current.close().catch(() => undefined);
          return replacement;
        } finally {
          if (sessions.get(sessionId) !== replacement) {
            await replacement.close().catch(() => undefined);
          }
        }
      });
      await config(sessionId, session);
      // The ADF command buttons check skill names before offering a new chat.
      const commands = await session.listCommands?.().catch(() => []) ?? [];
      emit({
        type: 'session.commands',
        sessionId,
        commands: commands.filter((command) => command.kind === 'skill'),
      });
      emit({ type: "session.ready", sessionId, requestId: input.requestId });
    } catch (error) {
      await close(sessionId);
      throw error;
    }
    return;
  }

  /** Keep the connection responsive while the native session runs. */
  async function sendPrompt(
    input: Extract<ProviderInput, { type: "session.prompt" }>,
    session: AgentSession,
  ) {
    const { sessionId } = input;
    const prompt = input.prompt;
    if (active.has(sessionId) && prompt.delivery !== 'steer') {
      throw new Error("Send a message after the current turn finishes");
    }
    // Paseo splits advertised slash skills at the first space. Codex resolves the slash mention into a skill block.
    const request = prompt.input;
    const blocks = (request.type === 'command' ?
      [{ type: 'text' as const, text: '/' + request.name + (request.arguments ? ' ' + request.arguments : '') }] :
      request.content
    );
    const content = blocks.map((block) => {
      if (block.type === "forge_change_request" || block.type === "forge_issue") {
        if (!block.forge) throw new Error("Missing forge for attachment");
        return { ...block, forge: block.forge };
      }
      return block;
    });
    if (prompt.delivery === 'steer') {
      // A native turn and the public turn surrounding /clear have different IDs.
      const publicId = active.get(sessionId);
      const expectedTurnId = (session instanceof CodexAppServerAgentSession ? session.foregroundTurnId : null);
      if (
        !publicId ||
        !expectedTurnId ||
        switching.has(sessionId) ||
        request.type !== 'message' ||
        !capabilities.includes('prompt.steer') ||
        !session.steerActiveTurn
      ) {
        throw new Error('No active Codex turn available for steering');
      }

      const receipt = await session.steerActiveTurn(content, {
        expectedTurnId,
        clientMessageId: prompt.clientMessageId,
        clearPendingPermissions: prompt.clearPendingPermissions,
        outputSchema: prompt.outputSchema,
      });
      if (receipt.status !== 'accepted') {
        throw new Error('Codex did not accept the steer');
      }

      emit({
        type: 'session.prompt_result',
        sessionId,
        clientMessageId: prompt.clientMessageId,
        result: { type: 'steer', turnId: publicId },
      });
      return;
    }

    const turnId = randomUUID();
    active.set(sessionId, turnId);
    emit({
      type: "session.prompt_result",
      sessionId,
      clientMessageId: prompt.clientMessageId,
      result: { type: "turn", turnId },
    });
    emit({ type: "session.turn", sessionId, turnId, state: "started" });
    // A single host turn covers both the switch and its optional follow-up.
    async function execute(): Promise<void> {
      let target = session;
      try {
        const first = content[0];
        const prefix = (first?.type === 'text' ? /^\/clear[ \t]*(?:\r?\n|$)/u.exec(first.text) : null);
        if (first?.type === 'text' && prefix) {
          const switchThread = switchers.get(sessionId);
          if (!switchThread) {
            throw new Error('Session is not ready for /clear');
          }

          const controller = new AbortController();
          switching.set(sessionId, controller);
          try {
            target = await switchThread(session, controller.signal);
          } finally {
            switching.delete(sessionId);
          }

          const text = first.text.slice(prefix[0].length);
          if (text.trim()) {
            content[0] = { type: 'text', text };
          } else {
            content.shift();
          }
        }

        if (sessions.get(sessionId) !== target) {
          return;
        }

        let isCanceled = false;
        if (!prefix || content.length) {
          const result = await target.run(content, {
            outputSchema: prompt.outputSchema,
            clientMessageId: prompt.clientMessageId,
          });
          isCanceled = Boolean(result.canceled);
        }

        if (sessions.get(sessionId) !== target) {
          return;
        }

        const saved = target.describePersistence();
        if (saved) {
          save(sessionId, saved.sessionId);
        }

        emit({ type: 'session.turn', sessionId, turnId, state: (isCanceled ? 'canceled' : 'completed') });
      } catch (error) {
        if (sessions.get(sessionId) === target) {
          emit({ type: 'session.turn', sessionId, turnId, state: 'failed', error: { message: String(error) } });
        }
      } finally {
        active.delete(sessionId);
      }
    }

    void execute();
    return;
  }
  /** Forward configuration, permission responses and lifecycle calls. */
  async function control(
    input: Extract<ProviderInput, { sessionId: string }>,
    session: AgentSession,
  ) {
    const { sessionId } = input;
    if (input.type === "session.permission") {
      await session.respondToPermission(input.permissionId, input.response);
      return;
    }
    if (input.type === "session.can_stop_runtime") {
      emit({
        type: input.type,
        sessionId,
        requestId: input.requestId,
        canStop: !active.has(sessionId) && (await session.canStopRuntime?.()) === true,
      });
      return;
    }
    if (input.type === "session.configure") {
      if (switching.has(sessionId)) {
        throw new Error('Wait for Codex to switch sessions before changing settings');
      }

      const changes = input.changes;
      if (changes.mode) await session.setMode?.(changes.mode);
      if (changes.model !== undefined) await session.setModel?.(changes.model);
      if (changes.thinkingOption !== undefined)
        await session.setThinkingOption?.(changes.thinkingOption);
      if (changes.providerOptions) await session.applyOptions?.(changes.providerOptions);
      await config(sessionId, session);
    } else if (input.type === "session.interrupt") {
      switching.get(sessionId)?.abort();
      await session.interrupt();
    } else if (input.type === "session.close") {
      await close(sessionId);
      emit({ type: "session.closed", sessionId });
    } else {
      throw new Error("Unsupported request: " + input.type);
    }
    emit({ type: "request.completed", requestId: input.requestId });
  }

  return {
    version: 1,
    capabilities,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(input) {
      try {
        await dispatch(input);
      } catch (cause) {
        const error = { message: String(cause) };
        if (input.type === "session.prompt") {
          emit({
            type: "session.prompt_result",
            sessionId: input.sessionId,
            clientMessageId: input.prompt.clientMessageId,
            result: { type: "failed", error },
          });
        } else if ("requestId" in input) {
          emit({ type: "request.failed", requestId: input.requestId, error });
        } else throw cause;
      }
    },
    async close() {
      disposed = true;
      listeners.clear();
      await Promise.all([...sessions.keys()].map(close));
    },
  };
}

/** Keep the provider ID independent of the stock Codex registration. */
export function createProvider(): ProviderRegistration {
  return {
    id: 'codex-custom',
    label: 'Codex (Custom)',
    command: ["codex"],
    // Resolve every operation against the custom launch, including command and environment overrides.
    installation: {
      installUrl: client().installation.installUrl,
      updateUrl: client().installation.updateUrl,
      inspect: (context) => client(context.launch).installation.inspect!(context),
      checkForUpdates: (context) => client(context.launch).installation.checkForUpdates!(context),
      update: (context) => client(context.launch).installation.update!(context),
    },
    async status({ launch }) {
      return (await client(launch).isAvailable())
        ? { available: true }
        : { available: false, diagnostic: "Codex CLI not found" };
    },
    async connect(request) {
      if (!request.versions.includes(1)) throw new Error("Unsupported provider protocol");
      return connect(
        client(request.launch),
        negotiateProviderCapabilities(request.capabilities, supported),
      );
    },
  };
}
