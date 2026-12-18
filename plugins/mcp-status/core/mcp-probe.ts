// Checks one MCP server the way any MCP client connects: a stdio server is
// started and sent `initialize`, an HTTP server is sent `initialize` in a POST,
// and an SSE server's stream is opened. A server that answers counts as
// connected. Nothing here depends on the kind of agent that loads the server,
// nor on the display that shows the result.
//
// Starting and stopping a stdio server can be handed in by the caller: a
// display that knows how to start a command script on Windows (such as `npx`)
// or to stop a process with its descendants passes its own. Without them, the
// runtime's plain `spawn` and `kill` are used.

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';

import type { McpServerSpec } from './server-spec';

/** How long a stdio server may take to answer `initialize`; some start through npx or uvx. */
export const STDIO_TIMEOUT_MS = 30_000;

/** How long an HTTP or SSE server may take to answer. */
export const HTTP_TIMEOUT_MS = 15_000;

/** The protocol version the check asks for; servers answer with the one they speak. */
export const PROTOCOL_VERSION = '2025-06-18';

/** The longest piece of a server's error output shown. */
export const ERROR_TAIL_LENGTH = 200;

/** The `initialize` request the check sends. */
export const INITIALIZE_REQUEST = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'adf-mcp-status', version: '0.1.0' },
  },
} as const;

/** Where a server stands after one check. */
export type ProbeState = 'connected' | 'needs-auth' | 'failed' | 'disabled';

/** The outcome of one check. */
export interface ProbeResult {
  /** First page of tool names from the independent stdio check. */
  tools?: string[];

  /** Where the server stands. */
  state: ProbeState;

  /** More about the state: the server's own name and version, or why it failed. */
  detail: string | null;
}

/** Environment variables as a process receives them. */
export type ProcessEnvironment = Readonly<Record<string, string | undefined>>;

/** Starts a stdio server's program with all three streams piped. */
export type StartProcess = (
  command: string,
  args: readonly string[],
  options: {
    // The folder the program starts in.
    cwd: string;

    // The program's whole environment.
    env: ProcessEnvironment;
  },
) => ChildProcessWithoutNullStreams;

/** Stops a started program once its answer is known. */
export type StopProcess = (child: ChildProcessWithoutNullStreams) => Promise<void>;

/** What one check needs besides the server. */
export interface ProbeOptions {
  /** Ask for tools only when the person requests a probe. */
  includeTools?: boolean;

  /** The folder a stdio server starts in: the agent's working folder. */
  cwd: string;

  /** The environment a stdio server's own variables are added to; the runtime's when omitted. */
  environment?: ProcessEnvironment;

  /** Starts a stdio server; the runtime's `spawn` when omitted. */
  startProcess?: StartProcess;

  /** Stops a stdio server; the child's `kill` when omitted. */
  stopProcess?: StopProcess;

  /** How long a stdio server may take; `STDIO_TIMEOUT_MS` when omitted. */
  stdioTimeoutMs?: number;

  /** How long an HTTP or SSE server may take; `HTTP_TIMEOUT_MS` when omitted. */
  httpTimeoutMs?: number;
}

/** Starts a program with the runtime's own `spawn`. */
const spawnPiped: StartProcess = (command, args, options) => spawn(command, [...args], {
  stdio: 'pipe',
  cwd: options.cwd,
  env: options.env,
  windowsHide: true,
});

/** Stops a program with the child's own `kill`. */
const killChild: StopProcess = async (child) => {
  child.kill();
};

/** The message of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** "name 1.2.3" from an `initialize` result's serverInfo, or null when it names no server. */
export function serverInfoOf(result: unknown): string | null {
  const info = (result as { serverInfo?: { name?: unknown; version?: unknown } } | null)?.serverInfo;
  if (typeof info?.name !== 'string') {
    return null;
  }

  return (typeof info.version === 'string' ? `${info.name} ${info.version}` : info.name);
}

/** The last part of a server's error output, on one line. */
export function tailOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return (flat.length > ERROR_TAIL_LENGTH ? `...${flat.slice(-ERROR_TAIL_LENGTH)}` : flat);
}

/** How a timeout reads to a person, in seconds. */
function noAnswerWithin(timeoutMs: number): string {
  return `No answer within ${timeoutMs / 1000} s`;
}

/** Starts a stdio server, sends `initialize` and waits for its answer; the server is stopped afterwards. */
async function probeStdio(spec: McpServerSpec, options: ProbeOptions): Promise<ProbeResult> {
  if (spec.command === '') {
    return { state: 'failed', detail: 'No command is set' };
  }

  const startProcess = options.startProcess ?? spawnPiped;
  const stopProcess = options.stopProcess ?? killChild;
  const timeoutMs = options.stdioTimeoutMs ?? STDIO_TIMEOUT_MS;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = startProcess(spec.command, spec.args, {
      cwd: options.cwd,
      env: { ...(options.environment ?? process.env), ...spec.env },
    });
  } catch (error: unknown) {
    return { state: 'failed', detail: messageOf(error) };
  }

  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-ERROR_TAIL_LENGTH * 4);
  });

  const result = await new Promise<ProbeResult>((resolveResult) => {
    let buffered = '';
    let handshake: ProbeResult | undefined;
    const timer = setTimeout(() => {
      resolveResult(handshake ?? { state: 'failed', detail: noAnswerWithin(timeoutMs) });
    }, timeoutMs);
    const finish = (outcome: ProbeResult): void => {
      clearTimeout(timer);
      resolveResult(outcome);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        let message: { id?: unknown; result?: unknown; error?: { message?: unknown } };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          // Servers may log to stdout before answering; only JSON-RPC lines count.
          continue;
        }

        if (handshake && message?.id === 2) {
          const inventory = message.result as { tools?: unknown };
          if (Array.isArray(inventory?.tools)) {
            handshake.tools = inventory.tools.flatMap((tool) => (typeof tool?.name === 'string' ? [tool.name] : []));
          }

          finish(handshake);
          return;
        }

        if (handshake || message?.id !== INITIALIZE_REQUEST.id) {
          continue;
        }

        if (options.includeTools && message.error === undefined) {
          handshake = { state: 'connected', detail: serverInfoOf(message.result) };
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
          continue;
        }

        finish(
          (
            message.error === undefined ?
            { state: 'connected', detail: serverInfoOf(message.result) } :
            { state: 'failed', detail: `Refused initialize: ${String(message.error?.message ?? 'unknown error')}` }
          ),
        );
        return;
      }
    });
    child.on('error', (error) => finish({ state: 'failed', detail: error.message }));
    child.on('close', (code) => {
      const output = tailOf(stderr);
      finish(handshake ?? { state: 'failed', detail: (output === '' ? `Exited with code ${code ?? 'unknown'}` : output) });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.write(`${JSON.stringify(INITIALIZE_REQUEST)}\n`);
  });

  // A stdio server exits on EOF even when the host cannot enumerate its process tree.
  child.stdin.end();
  await stopProcess(child).catch(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  });
  return result;
}

/** Sends `initialize` to an HTTP server, or opens an SSE server's stream. */
async function probeHttp(spec: McpServerSpec, options: ProbeOptions): Promise<ProbeResult> {
  if (spec.url === '') {
    return { state: 'failed', detail: 'No URL is set' };
  }

  const timeoutMs = options.httpTimeoutMs ?? HTTP_TIMEOUT_MS;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await fetch(spec.url, (
      spec.transport === 'sse' ?
      { method: 'GET', headers: { accept: 'text/event-stream', ...spec.headers }, signal: abort.signal } :
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept': 'application/json, text/event-stream',
          ...spec.headers,
        },
        body: JSON.stringify(INITIALIZE_REQUEST),
        signal: abort.signal,
      }
    ));
    if (response.status === 401 || response.status === 403) {
      return { state: 'needs-auth', detail: `HTTP ${response.status}: sign-in needed` };
    }

    if (!response.ok) {
      return { state: 'failed', detail: `HTTP ${response.status} ${response.statusText}`.trim() };
    }

    return { state: 'connected', detail: null };
  } catch (error: unknown) {
    return { state: 'failed', detail: (abort.signal.aborted ? noAnswerWithin(timeoutMs) : messageOf(error)) };
  } finally {
    clearTimeout(timer);
    // The answer's body, an event stream for SSE, is not read; dropping the request closes it.
    abort.abort();
  }
}

/** Checks one server; a server the agent does not load, or one with a fixed state, is not contacted. */
export async function probeServer(spec: McpServerSpec, options: ProbeOptions): Promise<ProbeResult> {
  if (spec.disabledReason !== null) {
    return { state: 'disabled', detail: spec.disabledReason };
  }

  if (spec.fixedDetail !== null) {
    return { state: 'connected', detail: spec.fixedDetail };
  }

  if (spec.unavailableDetail !== undefined) {
    return { state: 'needs-auth', detail: spec.unavailableDetail };
  }

  return (
    spec.transport === 'stdio' ?
    probeStdio(spec, { ...options, cwd: spec.cwd ?? options.cwd }) :
    probeHttp(spec, options)
  );
}
