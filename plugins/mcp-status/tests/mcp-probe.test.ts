// The check of one MCP server: what a stdio server is sent and how its answer,
// refusal, exit or silence reads; what an HTTP server is sent and how its
// status reads; that an SSE stream counts once it opens; and that a server the
// agent does not load is not contacted.
//
// The servers are made here: a stdio server is a Node child process running a
// small script, and an HTTP server listens on the loopback address. Nothing
// leaves the machine.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/mcp-status/tests/mcp-probe.test.ts

import assert from 'node:assert/strict';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  ERROR_TAIL_LENGTH,
  INITIALIZE_REQUEST,
  PROTOCOL_VERSION,
  probeServer,
  serverInfoOf,
  tailOf,
} from '../core/mcp-probe.ts';
import type { McpServerSpec } from '../core/server-spec.ts';

/**
 * A stdio MCP server whose behaviour `PROBE_MODE` picks. It answers
 * `initialize` with the request's method and protocol version as its name and
 * version, so a test can see what was sent.
 */
const STDIO_SERVER_SCRIPT = `
const mode = process.env.PROBE_MODE;
if (mode === 'exit-with-error') {
  process.stderr.write('boom:\\n  the token is missing\\n');
  process.exit(2);
}
if (mode === 'exit-silently') {
  process.exit(3);
}
let buffered = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  if (mode === 'tools' && buffered.includes('tools/list')) {
    const tools = [{ name: 'read' }, { name: 'write' }];
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools } }) + '\\n');
    return;
  }
  const lineEnd = buffered.indexOf('\\n');
  if (lineEnd === -1 || mode === 'silent') {
    return;
  }
  const request = JSON.parse(buffered.slice(0, lineEnd));
  if (mode === 'refuse') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32602, message: 'unsupported version' } }) + '\\n');
    return;
  }
  process.stdout.write('starting up, not JSON\\n');
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: {} }) + '\\n');
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 99, result: {} }) + '\\n');
  const serverInfo = { name: request.method, version: request.params.protocolVersion };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { serverInfo } }) + '\\n');
});
`;

/** A server entry with nothing set, to be filled in by each test. */
function specOf(fields: Partial<McpServerSpec>): McpServerSpec {
  return {
    name: 'example',
    scope: 'User',
    transport: 'stdio',
    command: '',
    args: [],
    env: {},
    url: '',
    headers: {},
    disabledReason: null,
    fixedDetail: null,
    ...fields,
  };
}

describe('serverInfoOf', () => {
  test('the name and version of the server are joined', () => {
    assert.equal(serverInfoOf({ serverInfo: { name: 'plantuml', version: '1.2.3' } }), 'plantuml 1.2.3');
  });

  test('a server without a version is shown by its name', () => {
    assert.equal(serverInfoOf({ serverInfo: { name: 'plantuml' } }), 'plantuml');
  });

  test('a result without a server name gives nothing', () => {
    assert.equal(serverInfoOf({}), null);
    assert.equal(serverInfoOf(null), null);
    assert.equal(serverInfoOf({ serverInfo: { name: 7 } }), null);
  });
});

describe('tailOf', () => {
  test('error output is put on one line', () => {
    assert.equal(tailOf('  first\n\tsecond  \r\n'), 'first second');
  });

  test('only the end of long output is kept', () => {
    const tail = tailOf(`${'a'.repeat(ERROR_TAIL_LENGTH)}END`);
    assert.equal(tail, `...${'a'.repeat(ERROR_TAIL_LENGTH - 3)}END`);
  });
});

describe('probeServer without contacting the server', () => {
  test('a server the agent does not load is shown with the reason', async () => {
    const spec = specOf({ command: 'never-started', disabledReason: 'Turned off for this project' });
    assert.deepEqual(
      await probeServer(spec, { cwd: tmpdir() }),
      { state: 'disabled', detail: 'Turned off for this project' },
    );
  });

  test('a server with a fixed state is shown as connected with its detail', async () => {
    const spec = specOf({ transport: 'http', fixedDetail: 'Served by the host itself' });
    assert.deepEqual(
      await probeServer(spec, { cwd: tmpdir() }),
      { state: 'connected', detail: 'Served by the host itself' },
    );
  });

  test('a stdio server without a command fails', async () => {
    assert.deepEqual(await probeServer(specOf({}), { cwd: tmpdir() }), { state: 'failed', detail: 'No command is set' });
  });

  test('an HTTP server without a URL fails', async () => {
    assert.deepEqual(
      await probeServer(specOf({ transport: 'http' }), { cwd: tmpdir() }),
      { state: 'failed', detail: 'No URL is set' },
    );
  });
});

describe('probeServer on a stdio server', () => {
  // The folder holding the server's script.
  let scriptDirectory = '';

  // The server's script.
  let scriptPath = '';

  before(() => {
    scriptDirectory = mkdtempSync(path.join(tmpdir(), 'mcp-probe-test-'));
    scriptPath = path.join(scriptDirectory, 'server.cjs');
    writeFileSync(scriptPath, STDIO_SERVER_SCRIPT);
  });

  after(() => {
    rmSync(scriptDirectory, { recursive: true, force: true });
  });

  const serverSpec = (mode: string): McpServerSpec => specOf({
    command: process.execPath,
    args: [scriptPath],
    env: { PROBE_MODE: mode },
  });

  test('a requested probe lists tools on its own stdio connection', async () => {
    const result = await probeServer(serverSpec('tools'), { cwd: scriptDirectory, includeTools: true });
    assert.deepEqual(result.tools, ['read', 'write']);
  });

  test('a server that answers initialize is connected, past log lines and other messages', async () => {
    assert.deepEqual(
      await probeServer(serverSpec('answer'), { cwd: scriptDirectory }),
      { state: 'connected', detail: `initialize ${PROTOCOL_VERSION}` },
    );
  });

  test('a server that refuses initialize fails with its reason', async () => {
    assert.deepEqual(
      await probeServer(serverSpec('refuse'), { cwd: scriptDirectory }),
      { state: 'failed', detail: 'Refused initialize: unsupported version' },
    );
  });

  test('a server that exits shows the end of its error output', async () => {
    assert.deepEqual(
      await probeServer(serverSpec('exit-with-error'), { cwd: scriptDirectory }),
      { state: 'failed', detail: 'boom: the token is missing' },
    );
  });

  test('a server that exits without error output shows its exit code', async () => {
    assert.deepEqual(
      await probeServer(serverSpec('exit-silently'), { cwd: scriptDirectory }),
      { state: 'failed', detail: 'Exited with code 3' },
    );
  });

  test('a server that does not answer in time fails and is stopped', async () => {
    const stopped: ChildProcessWithoutNullStreams[] = [];
    const result = await probeServer(serverSpec('silent'), {
      cwd: scriptDirectory,
      stdioTimeoutMs: 300,
      stopProcess: async (child) => {
        stopped.push(child);
        child.kill();
      },
    });
    assert.deepEqual(result, { state: 'failed', detail: 'No answer within 0.3 s' });
    assert.equal(stopped.length, 1);
  });

  test('the given way of starting is used, with the folder and the server variables over the environment', async () => {
    const started: { command: string; args: readonly string[]; cwd: string; env: Record<string, unknown> }[] = [];
    const result = await probeServer(serverSpec('answer'), {
      cwd: scriptDirectory,
      environment: { BASE_ONLY: 'base', PROBE_MODE: 'overridden' },
      startProcess: (command, args, options) => {
        started.push({ command, args, cwd: options.cwd, env: { ...options.env } });
        return spawn(command, [...args], { stdio: 'pipe', cwd: options.cwd, env: options.env });
      },
    });
    assert.equal(result.state, 'connected');
    assert.equal(started.length, 1);
    assert.equal(started[0].command, process.execPath);
    assert.deepEqual(started[0].args, [scriptPath]);
    assert.equal(started[0].cwd, scriptDirectory);
    assert.equal(started[0].env.BASE_ONLY, 'base');
    assert.equal(started[0].env.PROBE_MODE, 'answer');
  });

  test('a way of starting that throws fails with its message', async () => {
    const result = await probeServer(serverSpec('answer'), {
      cwd: scriptDirectory,
      startProcess: () => {
        throw new Error('cannot start here');
      },
    });
    assert.deepEqual(result, { state: 'failed', detail: 'cannot start here' });
  });

  test('a program that does not exist fails', async () => {
    const result = await probeServer(
      specOf({ command: 'mcp-probe-test-program-that-does-not-exist' }),
      { cwd: scriptDirectory },
    );
    assert.equal(result.state, 'failed');
    assert.match(result.detail ?? '', /ENOENT/);
  });
});

describe('probeServer on an HTTP or SSE server', () => {
  // The server, and what it does with each request.
  let server: Server;
  let respond: (request: IncomingMessage, body: string, response: ServerResponse) => void = () => undefined;

  // The requests it received, with their bodies.
  const received: { method: string; headers: IncomingMessage['headers']; body: string }[] = [];

  // The base URL of the server.
  let baseUrl = '';

  before(async () => {
    server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        received.push({ method: request.method ?? '', headers: request.headers, body });
        respond(request, body, response);
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  const answerWith = (
    handler: (request: IncomingMessage, body: string, response: ServerResponse) => void,
  ): void => {
    received.length = 0;
    respond = handler;
  };

  test('an HTTP server is sent initialize in a POST with the configured headers, and connects on 200', async () => {
    answerWith((_request, _body, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
    });
    const spec = specOf({ transport: 'http', url: `${baseUrl}/mcp`, headers: { 'x-api-key': 'secret' } });
    assert.deepEqual(await probeServer(spec, { cwd: tmpdir() }), { state: 'connected', detail: null });
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].headers['content-type'], 'application/json');
    assert.equal(received[0].headers.accept, 'application/json, text/event-stream');
    assert.equal(received[0].headers['x-api-key'], 'secret');
    assert.deepEqual(JSON.parse(received[0].body), INITIALIZE_REQUEST);
  });

  test('a refusal for missing sign-in needs authentication', async () => {
    for (const status of [401, 403]) {
      answerWith((_request, _body, response) => {
        response.writeHead(status);
        response.end();
      });
      assert.deepEqual(
        await probeServer(specOf({ transport: 'http', url: baseUrl }), { cwd: tmpdir() }),
        { state: 'needs-auth', detail: `HTTP ${status}: sign-in needed` },
      );
    }
  });

  test('another error status fails with the status', async () => {
    answerWith((_request, _body, response) => {
      response.writeHead(500);
      response.end();
    });
    assert.deepEqual(
      await probeServer(specOf({ transport: 'http', url: baseUrl }), { cwd: tmpdir() }),
      { state: 'failed', detail: 'HTTP 500 Internal Server Error' },
    );
  });

  test('an SSE server is asked for its stream, connects once it opens, and the stream is closed', async () => {
    const isStreamClosed = new Promise<boolean>((resolveClosed) => {
      answerWith((_request, _body, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('event: endpoint\ndata: /messages\n\n');
        response.on('close', () => resolveClosed(true));
      });
    });
    const spec = specOf({ transport: 'sse', url: `${baseUrl}/sse`, headers: { authorization: 'Bearer token' } });
    assert.deepEqual(await probeServer(spec, { cwd: tmpdir() }), { state: 'connected', detail: null });
    assert.equal(received[0].method, 'GET');
    assert.equal(received[0].headers.accept, 'text/event-stream');
    assert.equal(received[0].headers.authorization, 'Bearer token');
    assert.equal(await isStreamClosed, true);
  });

  test('a server that does not answer in time fails', async () => {
    answerWith(() => undefined);
    const result = await probeServer(specOf({ transport: 'http', url: baseUrl }), { cwd: tmpdir(), httpTimeoutMs: 200 });
    assert.deepEqual(result, { state: 'failed', detail: 'No answer within 0.2 s' });
  });

  test('a server that cannot be reached fails', async () => {
    const closedServer = createServer();
    await new Promise<void>((resolveListen) => closedServer.listen(0, '127.0.0.1', resolveListen));
    const closedPort = (closedServer.address() as AddressInfo).port;
    await new Promise<void>((resolveClose) => closedServer.close(() => resolveClose()));

    const result = await probeServer(specOf({ transport: 'http', url: `http://127.0.0.1:${closedPort}` }), {
      cwd: tmpdir(),
    });
    assert.equal(result.state, 'failed');
    assert.notEqual(result.detail, null);
  });
});
