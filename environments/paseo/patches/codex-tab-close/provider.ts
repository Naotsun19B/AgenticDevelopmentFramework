import { randomUUID } from "node:crypto";
import { CodexAppServerAgentClient } from "../packages/server/src/server/agent/providers/codex-app-server-agent.js";
import type { AgentSession } from "../packages/server/src/server/agent/agent-sdk-types.js";
import type {
  ProviderInput,
  ProviderLaunch,
  ProviderRegistration,
  ProviderEvent,
  ProviderConnection,
} from "@getpaseo/plugin/server/provider";
import {
  negotiateProviderCapabilities,
  parseProviderEvent,
} from "@getpaseo/plugin/server/provider";
import pino from "pino";

const supported = [
  "prompt.message",
  "prompt.image",
  "prompt.output_schema",
  "session.configure",
  "session.list",
  "session.persistence",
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

/** Translate the core agent interface to the public Paseo provider protocol. */
function connect(
  native: CodexAppServerAgentClient,
  capabilities: readonly string[],
): ProviderConnection {
  const listeners = new Set<(event: ProviderEvent) => void>();
  const sessions = new Map<string, AgentSession>();
  const active = new Set<string>();
  const subscriptions = new Map<string, () => void>();
  let disposed = false;

  function emit(event: unknown) {
    const parsed = parseProviderEvent(JSON.parse(JSON.stringify(event)));
    if (parsed && !disposed) {
      for (const listener of listeners) listener(parsed);
    }
  }

  async function close(sessionId: string) {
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
    const launch = { env: c.env };
    const saved = input.persistence?.data;
    if (
      input.persistence &&
      (typeof saved !== "string" || input.persistence.version !== 1 || !saved)
    ) {
      throw new Error("Invalid Codex thread handle");
    }

    const session =
      typeof saved === "string"
        ? await native.resumeSession({ sessionId: saved }, settings, launch)
        : await native.createSession(settings, launch, { persistSession: c.persist });
    if (disposed) {
      await session.close();
      return;
    }

    sessions.set(sessionId, session);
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
        persistence: info.sessionId ? handle(info.sessionId) : undefined,
      });

      const timeline = (item: object, timestamp?: string) => {
        const data = { id: randomUUID(), ...item };
        emit({ type: "timeline.item", sessionId, item: data, timestamp });
      };
      if (saved && input.history === "replay") {
        for await (const event of session.streamHistory()) {
          if (event.type === "timeline") timeline(event.item, event.timestamp);
        }
      }
      subscriptions.set(
        sessionId,
        session.subscribe((event) => {
          if (event.type === "timeline") timeline(event.item, event.timestamp);
          if (event.type === "thread_started" && c.persist) {
            emit({
              type: "session.persistence",
              sessionId,
              persistence: handle(event.sessionId),
            });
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
        }),
      );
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
  function sendPrompt(
    input: Extract<ProviderInput, { type: "session.prompt" }>,
    session: AgentSession,
  ) {
    const { sessionId } = input;
    const prompt = input.prompt;
    if (active.has(sessionId) || prompt.delivery === "steer" || prompt.input.type !== "message") {
      throw new Error("Send a message after the current turn finishes");
    }
    const content = prompt.input.content.map((block) => {
      if (block.type === "forge_change_request" || block.type === "forge_issue") {
        if (!block.forge) throw new Error("Missing forge for attachment");
        return { ...block, forge: block.forge };
      }
      return block;
    });
    const turnId = randomUUID();
    active.add(sessionId);
    emit({
      type: "session.prompt_result",
      sessionId,
      clientMessageId: prompt.clientMessageId,
      result: { type: "turn", turnId },
    });
    emit({ type: "session.turn", sessionId, turnId, state: "started" });
    // Leave the connection free for interrupts and permission responses.
    void session
      .run(content, { outputSchema: prompt.outputSchema, clientMessageId: prompt.clientMessageId })
      .then((result) => {
        if (sessions.get(sessionId) !== session) return false;
        const saved = session.describePersistence();
        if (saved)
          emit({ type: "session.persistence", sessionId, persistence: handle(saved.sessionId) });
        emit({
          type: "session.turn",
          sessionId,
          turnId,
          state: result.canceled ? "canceled" : "completed",
        });
        return true;
      })
      .catch((error) => {
        if (sessions.get(sessionId) === session) {
          emit({
            type: "session.turn",
            sessionId,
            turnId,
            state: "failed",
            error: { message: String(error) },
          });
        }
      })
      .finally(() => active.delete(sessionId));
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
      const changes = input.changes;
      if (changes.mode) await session.setMode?.(changes.mode);
      if (changes.model !== undefined) await session.setModel?.(changes.model);
      if (changes.thinkingOption !== undefined)
        await session.setThinkingOption?.(changes.thinkingOption);
      if (changes.providerOptions) await session.applyOptions?.(changes.providerOptions);
      await config(sessionId, session);
    } else if (input.type === "session.interrupt") {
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
    id: 'codex-custom-keep-history',
    label: "Codex (Keep History)",
    command: ["codex"],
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
