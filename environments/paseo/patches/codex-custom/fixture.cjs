const { createInterface } = require("node:readline");
const { appendFileSync, existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
// Keep update tests isolated from the real CLI.
if (process.argv[3] === 'update') {
  appendFileSync(process.argv[2] + '.update', 'update');
  process.exit(0);
}

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.177.4");
  process.exit(0);
}
appendFileSync(process.argv[2] + '.args', JSON.stringify(process.argv.slice(3)) + '\n');
let id = "00000000-0000-4000-8000-000000000001";
const message = { type: "agentMessage", id: "m1", text: "fixture reply" };
const childId = '00000000-0000-4000-8000-000000000002';
const childMessage = { type: 'agentMessage', id: 'child-message', text: 'child reply' };
const spawn = {
  type: 'collabAgentToolCall', id: 'worker-call', tool: 'spawnAgent', status: 'completed',
  prompt: 'Report findings.', receiverThreadIds: [childId],
  agentsStates: { [childId]: { status: 'pendingInit', message: null } },
};
const turn = { id: "turn-1", status: "completed", items: [message], error: null };
const thread = {
  id,
  createdAt: 1781000000,
  updatedAt: 1781000000,
  cwd: process.cwd(),
  preview: "fixture",
  turns: [turn],
};
function send(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const req = JSON.parse(line);
  appendFileSync(process.argv[2], req.method + "\n");
  if (req.id === undefined) return;
  if (req.method === 'thread/read' && req.params.threadId === childId) {
    const child = { ...thread, id: childId, turns: [{ ...turn, items: [childMessage] }] };
    send({ id: req.id, result: { thread: child } });
    return;
  }
  if (req.method === 'thread/start') {
    if (existsSync(process.argv[2] + '.fail')) {
      send({ id: req.id, error: { code: -32603, message: 'fixture start failure' } });
      return;
    }
    id = randomUUID();
  } else if (req.method === 'thread/resume' || req.method === 'thread/read') {
    id = req.params.threadId;
  }
  thread.id = id;
  if (existsSync(process.argv[2] + '.' + id)) {
    turn.items = [spawn, message];
  }
  if (['thread/start', 'turn/start', 'turn/steer', 'thread/inject_items'].includes(req.method)) {
    appendFileSync(process.argv[2] + '.jsonl', JSON.stringify({ id, method: req.method, params: req.params }) + '\n');
  }
  const result = {
    initialize: { userAgent: "codex_cli_rs/0.177.4 (Windows)" },
    "thread/list": { data: [thread] },
    'skills/list': {
      data: [{ skills: [{ name: 'fixture:check', path: '/fixture/SKILL.md', description: 'Test command' }] }],
    },
    "thread/read": { thread },
    "thread/start": { thread },
    "thread/resume": { thread },
    "thread/turns/list": { data: [turn] },
    "config/read": { config: {} },
    "model/list": { data: [{ id: "test", displayName: "test", isDefault: true }] },
    "turn/start": { turn: { ...turn, items: [], status: "inProgress" } },
    'turn/steer': { turnId: turn.id },
  }[req.method] ?? { data: [] };
  send({ id: req.id, result });
  if (req.method === "turn/start") {
    setTimeout(() => {
      send({
        method: "turn/started",
        params: { threadId: id, turn: { ...turn, status: "inProgress", items: [] } },
      });
      if (req.params.input[0]?.text === 'hold for steer') {
        appendFileSync(process.argv[2] + '.ready', id);
        return;
      }
      if (req.params.input[0]?.text === 'fixture question') {
        appendFileSync(process.argv[2] + '.' + id, 'spawned');
        send({ method: 'item/completed', params: { threadId: id, turnId: turn.id, item: spawn } });
        send({ method: 'item/completed', params: { threadId: childId, turnId: 'child-turn', item: childMessage } });
        send({ method: 'turn/completed', params: { threadId: childId, turn: { ...turn, id: 'child-turn' } } });
        const busyId = '00000000-0000-4000-8000-000000000003';
        const busy = {
          ...spawn, id: 'busy-call', receiverThreadIds: [busyId],
          agentsStates: { [busyId]: { status: 'running', message: null } },
        };
        send({ method: 'item/completed', params: { threadId: id, turnId: turn.id, item: busy } });
      }
      send({ method: "item/completed", params: { threadId: id, turnId: turn.id, item: message } });
      send({ method: "turn/completed", params: { threadId: id, turn } });
    }, 40);
  }
  if (req.method === 'turn/steer') {
    send({ method: 'turn/completed', params: { threadId: id, turn } });
  }
});
