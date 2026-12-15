const { createInterface } = require("node:readline");
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.177.4");
  process.exit(0);
}
const id = "00000000-0000-4000-8000-000000000001";
const message = { type: "agentMessage", id: "m1", text: "fixture reply" };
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
  const result = {
    initialize: { userAgent: "codex_cli_rs/0.177.4 (Windows)" },
    "thread/list": { data: [thread] },
    "thread/read": { thread },
    "thread/start": { thread },
    "thread/resume": { thread },
    "thread/turns/list": { data: [turn] },
    "config/read": { config: {} },
    "model/list": { data: [{ id: "test", displayName: "test", isDefault: true }] },
    "turn/start": { turn: { ...turn, items: [], status: "inProgress" } },
  }[req.method] ?? { data: [] };
  send({ id: req.id, result });
  if (req.method === "turn/start") {
    setTimeout(() => {
      send({
        method: "turn/started",
        params: { threadId: id, turn: { ...turn, status: "inProgress", items: [] } },
      });
      send({ method: "item/completed", params: { threadId: id, turnId: turn.id, item: message } });
      send({ method: "turn/completed", params: { threadId: id, turn } });
    }, 40);
  }
});
