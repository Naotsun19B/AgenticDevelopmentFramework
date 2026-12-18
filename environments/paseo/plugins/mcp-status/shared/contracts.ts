import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** Where a server stands after the latest check. */
export type McpState = 'unchecked' | 'checking' | 'connected' | 'needs-auth' | 'failed' | 'disabled';

/** One MCP server the session loads. */
export interface McpServerView {
  /** Tool names from the provider or an explicit stdio check. */
  tools?: string[];
  /** Operations currently available for this registration. */
  canToggle: boolean;

  /** Whether a unique supervisor belongs to this agent. */
  canRestart: boolean;

  /** Effective configuration before probing. */
  isEnabled: boolean;

  /** Status reported directly by the loaded provider. */
  runtime?: string;

  /** Provider supports a targeted reconnect. */
  canReconnect?: boolean;

  /** Last probe for this row. */
  checkedAt?: string;
  /** The server's name as the agent knows it, such as `plantuml` or `plugin:uaip:uaip`. */
  name: string;

  /** Where it is configured, such as "User", "Project", "Local", "Plugin uaip" or "Codex". */
  scope: string;

  /** How the agent reaches it. */
  transport: 'stdio' | 'http' | 'sse';

  /** The command it runs or the URL it connects to. */
  target: string;

  /** Where it stands. */
  state: McpState;

  /** More about the state: the server's own name and version, or why it failed. */
  detail: string | null;
}

/** The MCP servers of one agent's session, streamed to its pill's popover. */
export interface McpSessionView {
  /** The agent's provider, such as `claude` or `codex`; null until the agent has been read. */
  provider: string | null;

  /** The folder the agent runs in. */
  cwd: string | null;

  /** The servers, in the order the agent's settings list them. */
  servers: McpServerView[];

  /** Remarks about what the list cannot show, such as servers kept outside this machine. */
  notes: string[];

  /** When the latest check finished, as an ISO time; null before the first. */
  checkedAt: string | null;

  /** Whether a check is running now. */
  isChecking: boolean;

  /** Whether the session is being reloaded now. */
  isReloading: boolean;

  /** Why the latest read, check or reload failed; null when it worked. */
  error: string | null;
}

/** One agent that gets the MCP pill above its composer. */
export interface McpPillAgent {
  /** The agent. */
  agentId: string;

  /** The workspace the agent belongs to. */
  workspaceId: string;
}

/** An agent's MCP servers: the latest result when a popover subscribes, then again on each change. */
export const mcpSessionWatch = defineSubscription({
  name: 'mcp-status.session-watch',
  input: z.object({
    agentId: z.string().min(1),
  }),
  event: z.custom<McpSessionView>((value) => typeof value === 'object' && value !== null),
});

/** Run an explicit check or manage an existing registration. Results arrive through the watch. */
export const mcpSessionCheck = defineRpc({
  name: 'mcp-status.session-check',
  input: z.object({
    agentId: z.string().min(1),
    name: z.string().min(1).optional(),
    scope: z.string().min(1).optional(),
    action: z.enum(['probe', 'enable', 'disable', 'restart', 'reconnect', 'refresh']).optional(),
  }),
  output: z.object({
    isStarted: z.boolean(),
  }),
});

/**
 * Reloads the agent's session, as the app's "Reload agent" does, so every MCP
 * server reconnects. Only idle agents can be reloaded. Settings are read again afterwards.
 */
export const mcpSessionReload = defineRpc({
  name: 'mcp-status.session-reload',
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    isStarted: z.boolean(),
  }),
});

/** The agents that get the pill, sent again whenever the list changes. */
export const mcpPillAgentsWatch = defineSubscription({
  name: 'mcp-status.pill-agents-watch',
  input: z.object({}),
  event: z.custom<{ agents: McpPillAgent[] }>((value) => typeof value === 'object' && value !== null),
});
