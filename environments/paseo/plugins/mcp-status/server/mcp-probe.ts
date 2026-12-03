// Checks one MCP server the way any MCP client connects: a stdio server is
// started and sent `initialize`, an HTTP server is sent `initialize` in a POST,
// and an SSE server's stream is opened. A server that answers counts as
// connected. Nothing here depends on the kind of agent that loads the server.

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import { spawnProcess, terminateProcess } from '@getpaseo/plugin/server';

import type { McpServerView } from '../shared/contracts';
import type { McpServerSpec } from './mcp-sources';

/** How long a stdio server may take to answer `initialize`; some start through npx or uvx. */
const STDIO_TIMEOUT_MS = 30_000;

/** How long an HTTP or SSE server may take to answer. */
const HTTP_TIMEOUT_MS = 15_000;

/** The protocol version the check asks for; servers answer with the one they speak. */
const PROTOCOL_VERSION = '2025-06-18';

/** The longest piece of a server's error output shown. */
const ERROR_TAIL_LENGTH = 200;

/** The `initialize` request the check sends. */
const INITIALIZE_REQUEST = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'paseo-mcp-status', version: '0.1.0' },
  },
} as const;

/** The outcome of one check. */
type ProbeResult = Pick<McpServerView, 'state' | 'detail'>;

/** "name 1.2.3" from an `initialize` result's serverInfo, or null. */
function serverInfoOf(result: unknown): string | null {
  const info = (result as { serverInfo?: { name?: unknown; version?: unknown } } | null)?.serverInfo;
  if (typeof info?.name !== 'string') {
    return null;
  }

  return (typeof info.version === 'string' ? `${info.name} ${info.version}` : info.name);
}

/** The last part of a server's error output, on one line. */
function tailOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return (flat.length > ERROR_TAIL_LENGTH ? `...${flat.slice(-ERROR_TAIL_LENGTH)}` : flat);
}

/** Starts a stdio server, sends `initialize` and waits for its answer; the server is stopped afterwards. */
async function probeStdio(spec: McpServerSpec, cwd: string): Promise<ProbeResult> {
  if (spec.command === '') {
    return { state: 'failed', detail: 'No command is set' };
  }

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawnProcess(spec.command, spec.args, {
      stdio: 'pipe',
      cwd,
      env: { ...process.env, ...spec.env },
      windowsHide: true,
    });
  } catch (error: unknown) {
    return { state: 'failed', detail: (error instanceof Error ? error.message : String(error)) };
  }

  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-ERROR_TAIL_LENGTH * 4);
  });

  const result = await new Promise<ProbeResult>((resolveResult) => {
    let buffered = '';
    const timer = setTimeout(() => {
      resolveResult({ state: 'failed', detail: `No answer within ${STDIO_TIMEOUT_MS / 1000} s` });
    }, STDIO_TIMEOUT_MS);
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

        if (message.id !== INITIALIZE_REQUEST.id) {
          continue;
        }

        finish(
          message.error === undefined ?
          { state: 'connected', detail: serverInfoOf(message.result) } :
          { state: 'failed', detail: `Refused initialize: ${String(message.error.message ?? 'unknown error')}` },
        );
        return;
      }
    });
    child.on('error', (error) => finish({ state: 'failed', detail: error.message }));
    child.on('close', (code) => {
      const output = tailOf(stderr);
      finish({ state: 'failed', detail: (output === '' ? `Exited with code ${code ?? 'unknown'}` : output) });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.write(`${JSON.stringify(INITIALIZE_REQUEST)}\n`);
  });

  void terminateProcess(child).catch(() => undefined);
  return result;
}

/** Sends `initialize` to an HTTP server, or opens an SSE server's stream. */
async function probeHttp(spec: McpServerSpec): Promise<ProbeResult> {
  if (spec.url === '') {
    return { state: 'failed', detail: 'No URL is set' };
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), HTTP_TIMEOUT_MS);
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
    const message = (error instanceof Error ? error.message : String(error));
    return {
      state: 'failed',
      detail: (abort.signal.aborted ? `No answer within ${HTTP_TIMEOUT_MS / 1000} s` : message),
    };
  } finally {
    clearTimeout(timer);
    // The answer's body, an event stream for SSE, is not read; dropping the request closes it.
    abort.abort();
  }
}

/** Checks one server; a server the agent does not load, or one with a fixed state, is not contacted. */
export async function probeServer(spec: McpServerSpec, cwd: string): Promise<ProbeResult> {
  if (spec.disabledReason !== null) {
    return { state: 'disabled', detail: spec.disabledReason };
  }

  if (spec.fixedDetail !== null) {
    return { state: 'connected', detail: spec.fixedDetail };
  }

  return (spec.transport === 'stdio' ? probeStdio(spec, cwd) : probeHttp(spec));
}
