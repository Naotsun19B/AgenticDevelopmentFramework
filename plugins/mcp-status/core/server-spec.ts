// The shape of one MCP server as an agent's settings describe it, and of the
// list one session loads. Each harness's settings are read into this shape by
// a module of that harness's own; the check in `mcp-probe.ts` then treats every
// server alike, whichever kind of agent loads it.

/** How an agent reaches an MCP server. */
export type McpTransport = 'stdio' | 'http' | 'sse';

/** One server as the settings describe it, ready to be checked. */
export interface McpServerSpec {
  /** The name the agent knows it by. */
  name: string;

  /** Where it is configured, in words shown to a person (such as "User" or "Project"). */
  scope: string;

  /** How the agent reaches it. */
  transport: McpTransport;

  /** The program a stdio server runs; empty for an HTTP or SSE server. */
  command: string;

  /** The arguments of that program. */
  args: string[];

  /** The environment variables added for that program. */
  env: Record<string, string>;

  /** The stdio server's working directory, when different from the session's. */
  cwd?: string;

  /** The URL an HTTP or SSE server answers at; empty for a stdio server. */
  url: string;

  /** The headers sent to an HTTP or SSE server. */
  headers: Record<string, string>;

  /** Why the agent does not load it; null when it does. */
  disabledReason: string | null;

  /** Set for a server the check must not start or call itself, with what to show instead. */
  fixedDetail: string | null;

  /** Why a connection must be checked by the harness itself. */
  unavailableDetail?: string;
}

/** The servers of one session and the remarks about what is not in the list. */
export interface SessionServers {
  /** The servers, in the order the settings list them. */
  specs: McpServerSpec[];

  /** Remarks shown under the list, such as servers kept outside this machine. */
  notes: string[];
}
