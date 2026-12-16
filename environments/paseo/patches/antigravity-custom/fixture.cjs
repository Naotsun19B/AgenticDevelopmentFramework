const { createInterface } = require('node:readline');
const { appendFileSync, existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const log = process.argv[2];
// Only accept the updater when no ACP options leaked through the wrapper.
if (process.argv[3] === 'update') {
  console.log('fixture update');
  process.exit(process.argv.length === 4 && process.env.AGY_TEST === 'success' ? 0 : 1);
}

if (process.argv.includes('--version')) {
  console.log('1.5.30');
  process.exit(0);
}

function send(message) {
  console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, close: {} } },
    } });
  } else if (method === 'session/list') {
    send({ id, result: { sessions: [{ sessionId: 'old', cwd: '/F:/Epic%20Games/Test', title: 'Test' }] } });
  } else if (method === 'session/new' || method === 'session/load') {
    if (method === 'session/new' && existsSync(log + '.fail')) {
      send({ id, error: { code: -32000, message: 'fixture start failure' } });
      return;
    }
    const sessionId = params.sessionId ?? randomUUID();
    if (params.sessionId) {
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'history ' + sessionId },
      } } });
    }
    const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] };
    send({ id, result: { sessionId, modes } });
    send({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'available_commands_update', availableCommands: [],
    } } });
  } else if (method === 'session/prompt') {
    appendFileSync(log, JSON.stringify([params.sessionId, params.prompt[0].text]) + '\n', 'utf8');
    send({ id, result: { stopReason: 'end_turn' } });
  } else if (id !== undefined) {
    send({ id, result: {} });
  }
});
