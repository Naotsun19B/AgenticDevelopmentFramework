// The turn-ending guard from end to end, on the path the shared settings select
// today: the stop arrives, the closing sentence goes to the local classifier
// over HTTP, the label is gated by its token probability, and the stop is
// blocked or let through. Everything beneath the plugin is answered here, so no
// model and no network is needed.

import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';

const HOME = 'D:/Profiles/Someone';
const CONFIG_PATH = `${HOME}/.adf/config/lightweight-router.json`;
const STATUS_PATH = `${HOME}/.adf/state/lightweight-router/sessions/session-1.json`;
const NOW_MS = 1_700_000_000_000;
const GUARD_TIME_LIMIT_MS = 4000;

/** A reply that ends in a question put to the person in prose. */
const QUESTION_REPLY = '実装しました。\n\nこのまま進めますか。';

/** A reply that ends in a declaration of the next action. */
const DECLARATION_REPLY = 'テストを直しました。\n\n続けてビルドを実行します。';

/** A reply that ends in a report. */
const REPORT_REPLY = '原因を調べました。\n\nテストは全件通りました。';

/** The next-command block in the agreed form. */
const RECOMMENDATION_BLOCK = '【次の推奨コマンド】\n```\n/clear\n/workflow:test "F:\\Projects\\Foo" B-1\n```';

/** A reply that declares the next step, then ends with the next-command block. */
const DECLARATION_WITH_BLOCK_REPLY = `直しました。\n\nテストに進みます。\n\n${RECOMMENDATION_BLOCK}\n`;

/** A reply that asks whether to go on, then ends with the next-command block. */
const QUESTION_WITH_BLOCK_REPLY = `実装しました。\n\nこのまま進めますか。\n\n${RECOMMENDATION_BLOCK}\n`;

/** A reply whose recommendation heading is not in the agreed form. */
const BROKEN_BLOCK_REPLY = '実装しました。\n\n## 次の推奨コマンド\n```\n/workflow:test B-1\n```';

/** A reply that recommends a command in prose. */
const PROSE_RECOMMENDATION_REPLY = '実装しました。次は `/workflow:test B-1` を実行してください。';

/** The session's commands, as the engine lists them. */
const SESSION_COMMANDS = [
  { name: 'clear', description: 'Clear', source: 'builtin' },
  { name: 'workflow:test', description: 'Test', source: 'plugin' },
] as const;

/** One request the plugin sent to the classifier. */
interface SentRequest {
  /** Where it was sent. */
  url: string;

  /** The body, parsed. */
  body: any;
}

/** How the classifier beneath the plugin answers. */
type ClassifierAnswer =
  | { kind: 'label'; label: string; probability: number }
  | { kind: 'refused' }
  | { kind: 'silent' };

/** What the plugin did to the machine beneath it. */
interface World {
  /** File contents by path, forward slashes. */
  files: Map<string, string>;

  /** The requests sent to the classifier. */
  requests: SentRequest[];

  /** The plugin's store, by key. */
  stored: Map<string, unknown>;

  /** How the classifier answers the next request. */
  answer: ClassifierAnswer;

  /** What the settings hooks beneath the plugin answer a stop with. */
  beneath: { block?: string };

  /** Moves the clock, which lets a wait on the classifier run out. */
  advance: (ms: number) => Promise<void>;

  /** Lets a classifier that never answered go, so that the test can end. */
  release: () => void;
}

/** An Ollama chat reply that chose `label` with the given probability at the label's first token. */
function chatReplyText(label: string, probability: number): string {
  const otherLabel = (label === 'report_or_other' ? 'conditional_or_wait' : 'report_or_other');
  const logprobs = [
    { token: '{"schema_version":1,"', logprob: 0 },
    { token: 'kind', logprob: 0 },
    { token: '":"', logprob: 0 },
    {
      token: label,
      logprob: Math.log(probability),
      top_logprobs: [
        { token: label, logprob: Math.log(probability) },
        { token: otherLabel, logprob: Math.log(1 - probability) },
      ],
    },
  ];

  return JSON.stringify({
    // The model's own confidence is high whatever it chose; the guard must not read it.
    message: { content: JSON.stringify({ schema_version: 1, kind: label, confidence: 0.95 }) },
    logprobs,
    prompt_eval_count: 420,
    eval_count: 20,
  });
}

/** Answers the engine beneath the plugin, with the given shared settings on disk. */
function installWorld(on: On, settings: Record<string, unknown> = { mode: 'off', provider: 'local', guard: true }): World {
  const clock = mock.clock(on, { now: NOW_MS });
  let releaseSilent: () => void = () => undefined;
  const world: World = {
    files: new Map([[CONFIG_PATH, JSON.stringify(settings)]]),
    requests: [],
    stored: new Map(),
    answer: { kind: 'label', label: 'report_or_other', probability: 0.99 },
    beneath: {},
    advance: (ms) => clock.advance(ms),
    release: () => releaseSilent(),
  };
  const normalize = (path: string): string => path.replace(/\\/g, '/');

  // The store is answered here instead of by `mock.store`, so that a test can read what was written.
  on('store.get', (_$, event) => ({ value: world.stored.get(event.key) }));
  on('store.set', (_$, event) => {
    world.stored.set(event.key, event.value);

    return { value: undefined };
  });
  on('store.delete', (_$, event) => {
    world.stored.delete(event.key);

    return { value: undefined };
  });
  mock.env(on, { USERPROFILE: HOME });
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('ui.status', () => ({ value: undefined }));
  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('session.id', () => ({ value: 'session-1' }));
  on('fs.exists', (_$, event) => ({ value: world.files.has(normalize(event.path)) }));
  on('fs.read', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (text === undefined ? { deny: `ENOENT: ${event.path}` } : { value: text });
  });
  on('fs.stat', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (
      text === undefined ?
      { deny: `ENOENT: ${event.path}` } :
      { value: { kind: 'file' as const, size: text.length, mtimeMs: NOW_MS, isLink: false } }
    );
  });
  on('fs.write', (_$, event) => {
    world.files.set(normalize(event.path), event.text);

    return { value: undefined };
  });
  on('fs.list', () => ({ value: [] }));
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('prompt.submit', (_$, event) => ({ text: event.text }));
  on('turn.start', (_$, event) => ({ turnId: event.turnId }));
  on('tool.call', () => ({ result: {}, text: '' }));
  on('classic.Stop', () => ({ ...world.beneath }));
  on('http.fetch', async (_$, event) => {
    world.requests.push({ url: event.url, body: JSON.parse(String(event.init?.body ?? '{}')) });
    const answer = world.answer;
    if (answer.kind === 'refused') {
      return { deny: 'ECONNREFUSED 127.0.0.1:11434' };
    }

    if (answer.kind === 'silent') {
      await new Promise<void>((resolve) => {
        releaseSilent = resolve;
      });

      return { deny: 'released' };
    }

    return { value: { status: 200, ok: true, headers: {}, text: chatReplyText(answer.label, answer.probability) } };
  });

  return world;
}

/** Starts the session. */
async function start($: any, world: World): Promise<void> {
  await $.session.start({ cwd: '/work', surface: null, isInteractive: true });
  await world.advance(0);
}

/** Raises a stop with the given final text and returns what the plugin answers. */
function stop($: any, text: string, fields: Record<string, unknown> = {}): Promise<{ block?: string }> {
  return $.classic.Stop({
    stop_hook_active: false,
    last_assistant_message: text,
    background_tasks: [],
    session_crons: [],
    ...fields,
  });
}

/** The guard's newest record in the plugin's store. */
function lastRecord(world: World): Record<string, unknown> {
  const records = (world.stored.get('guard') ?? []) as Record<string, unknown>[];

  return records[records.length - 1] ?? {};
}

/** The records of replies that broke the next-command form. */
function nextCommandRecords(world: World): Record<string, unknown>[] {
  return (world.stored.get('next-commands') ?? []) as Record<string, unknown>[];
}

test('a question in prose is blocked on the local classifier\'s label', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.93 };

  const result = await stop($, QUESTION_REPLY);

  expect(result.block).toContain('このまま進めますか');
  expect(result.block).toContain('asks the user to decide');
  expect(world.requests.length).toBe(1);
  expect(world.requests[0]?.url).toBe('http://127.0.0.1:11434/api/chat');
  expect(world.requests[0]?.body.model).toBe('qwen3.5:2b');
  expect(world.requests[0]?.body.logprobs).toBe(true);
  expect(world.requests[0]?.body.messages[1].content).toContain('<closing>このまま進めますか</closing>');
  expect(world.requests[0]?.body.messages[1].content).toContain('<previous>実装しました</previous>');
});

test('a label above the gate overrides the regexes, and the record says who decided', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'report_or_other', probability: 0.9 };

  // The regexes read this as a question; the classifier is sure that it is not.
  const result = await stop($, QUESTION_REPLY);
  await world.advance(0);

  expect(result.block).toBeUndefined();
  const record = lastRecord(world);
  expect(record.provider).toBe('local');
  expect(record.source).toBe('model');
  expect(record.kind).toBe('report_or_other');
  expect(record.regex).toBe('ask');
  expect(record.block).toBeNull();
  expect(record.regex_block).toBe('ask');
  expect(Math.abs(Number(record.confidence) - 0.9) < 1e-9).toBe(true);
  // The sentence is kept only when the classifier and the regexes disagree.
  expect(record.sentence).toBe('このまま進めますか');

  const status = JSON.parse(world.files.get(STATUS_PATH) ?? '{}');
  expect(status.guard?.source).toBe('model');
  expect(status.guard?.block).toBeNull();
});

test('a label below the gate is ignored and the regexes decide', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'report_or_other', probability: 0.79 };

  const result = await stop($, DECLARATION_REPLY);

  expect(result.block).toContain('続けてビルドを実行します');
  expect(result.block).toContain('declares what you will do next');
  const record = lastRecord(world);
  expect(record.source).toBe('regex');
  expect(record.block).toBe('declare');
  expect(record.sentence).toBeUndefined();
});

test('a declaration is let through while background work will wake the session', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'declares_next_action', probability: 0.97 };

  expect((await stop($, DECLARATION_REPLY, { background_tasks: [{ id: 'task-1' }] })).block).toBeUndefined();
  expect((await stop($, DECLARATION_REPLY, { session_crons: [{ id: 'cron-1' }] })).block).toBeUndefined();
  expect((await stop($, DECLARATION_REPLY)).block).toContain('続けてビルドを実行します');
});

test('a classifier that cannot be reached leaves the decision to the regexes', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'refused' };

  expect((await stop($, QUESTION_REPLY)).block).toContain('このまま進めますか');
  expect(lastRecord(world).failure).toBe('unavailable');
  expect((await stop($, REPORT_REPLY)).block).toBeUndefined();
});

test('a classifier that does not answer in time leaves the decision to the regexes', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'silent' };

  const stopping = stop($, DECLARATION_REPLY);
  await world.advance(GUARD_TIME_LIMIT_MS);
  const result = await stopping;
  world.release();

  expect(result.block).toContain('続けてビルドを実行します');
  const record = lastRecord(world);
  expect(record.failure).toBe('timeout');
  expect(record.source).toBe('regex');
});

test('stops the guard does not judge never reach the classifier', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.99 };

  // Already sent back once, a subagent's stop, and a turn that wrote nothing.
  expect((await stop($, QUESTION_REPLY, { stop_hook_active: true })).block).toBeUndefined();
  expect((await stop($, QUESTION_REPLY, { agent_id: 'agent-1' })).block).toBeUndefined();
  expect((await stop($, '  ')).block).toBeUndefined();
  expect((await stop($, '```\ncode only\n```')).block).toBeUndefined();
  expect(world.requests.length).toBe(0);
});

test('a guard turned off in the shared settings judges nothing', async ($, on) => {
  const world = installWorld(on, { mode: 'off', provider: 'local', guard: false });
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.99 };

  expect((await stop($, QUESTION_REPLY)).block).toBeUndefined();
  expect(world.requests.length).toBe(0);
});

test('a stop the hooks beneath also refuse is answered once, with both reasons', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.99 };
  world.beneath = { block: 'blocked beneath' };

  const result = await stop($, QUESTION_REPLY);

  expect(result.block?.startsWith('blocked beneath\n\n')).toBe(true);
  expect(result.block).toContain('このまま進めますか');
  expect(result.block).toContain('asks the user to decide');
  expect(lastRecord(world).block).toBe('ask');
});

test('a block from the hooks beneath is kept as it is when the guard has nothing to add', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'report_or_other', probability: 0.99 };
  world.beneath = { block: 'blocked beneath' };

  expect((await stop($, REPORT_REPLY)).block).toBe('blocked beneath');
  // A stop already sent back is not judged, whoever sent it back.
  expect((await stop($, QUESTION_REPLY, { stop_hook_active: true })).block).toBe('blocked beneath');
});

test('a reply that ends with the next-command block is judged by the sentence before it', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'declares_next_action', probability: 0.97 };

  // The block is the next step: the person presses it, so nothing has to wake the session.
  expect((await stop($, DECLARATION_WITH_BLOCK_REPLY)).block).toBeUndefined();
  expect(world.requests[0]?.body.messages[1].content).toContain('<closing>テストに進みます</closing>');
  expect(lastRecord(world).ends_with_recommendation).toBe(true);
  expect(lastRecord(world).block).toBeNull();
  expect(nextCommandRecords(world).length).toBe(0);
});

test('a question before the next-command block is sent back, keeping the block', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.93 };

  const result = await stop($, QUESTION_WITH_BLOCK_REPLY);

  expect(result.block).toContain('このまま進めますか');
  expect(result.block).toContain('Drop the question');
  expect(result.block).not.toContain('Re-ask with the tool');
});

test('the turn-ending messages ask for the block to be kept', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.93 };
  expect((await stop($, QUESTION_REPLY)).block).toContain('keep it unchanged');

  world.answer = { kind: 'label', label: 'declares_next_action', probability: 0.97 };
  expect((await stop($, DECLARATION_REPLY)).block).toContain('Do not run a command you recommended yourself');
});

test('a broken next-command block is sent back once, with the agreed form, and recorded', async ($, on) => {
  const world = installWorld(on);
  await start($, world);

  const result = await stop($, BROKEN_BLOCK_REPLY);
  await world.advance(0);

  expect(result.block).toContain('not in the form the command buttons read');
  expect(result.block).toContain('## 次の推奨コマンド');
  expect(result.block).toContain('【ほかの候補】');
  expect(nextCommandRecords(world)).toEqual([
    { timestamp: new Date(NOW_MS).toISOString(), violation: 'broken-block', action: 'block', is_skill_turn: false },
  ]);

  // The rewrite is let through whatever it holds.
  expect((await stop($, BROKEN_BLOCK_REPLY, { stop_hook_active: true })).block).toBeUndefined();
});

test('a broken block and a question are answered once, with both reasons', async ($, on) => {
  const world = installWorld(on);
  await start($, world);
  world.answer = { kind: 'label', label: 'asks_user_decision', probability: 0.99 };
  world.beneath = { block: 'blocked beneath' };

  const result = await stop($, BROKEN_BLOCK_REPLY);

  expect(result.block?.startsWith('blocked beneath\n\n')).toBe(true);
  expect(result.block).toContain('asks the user to decide');
  expect(result.block).toContain('not in the form the command buttons read');
});

test('the next-command check can record without sending back, with the turn-ending guard off', async ($, on) => {
  const guardOptions = { nextCommands: 'record' };
  const world = installWorld(on, { mode: 'off', provider: 'local', guard: false, guardOptions });
  await start($, world);

  expect((await stop($, BROKEN_BLOCK_REPLY)).block).toBeUndefined();
  await world.advance(0);
  expect(nextCommandRecords(world).map((record) => record.action)).toEqual(['record']);
  expect(world.requests.length).toBe(0);
});

test('a next-command check turned off checks nothing', async ($, on) => {
  const guardOptions = { nextCommands: 'off' };
  const world = installWorld(on, { mode: 'off', provider: 'local', guard: true, guardOptions });
  await start($, world);

  expect((await stop($, BROKEN_BLOCK_REPLY)).block).toBeUndefined();
  await world.advance(0);
  expect(nextCommandRecords(world).length).toBe(0);
});

test('a command recommended in prose is sent back only in a turn where a plugin skill ran', async ($, on) => {
  const world = installWorld(on);
  await start($, world);

  expect((await stop($, PROSE_RECOMMENDATION_REPLY)).block).toBeUndefined();

  await $.turn.start({ text: '', turnId: 'turn-1' });
  await $.tool.call({ tool: 'Skill', skill: 'workflow:implement', tool_use_id: 'toolu_1' } as never);
  const result = await stop($, PROSE_RECOMMENDATION_REPLY);
  expect(result.block).toContain('ran a plugin skill');
  expect(result.block).toContain('/workflow:test');

  // A slash command the person submits marks the turn it starts; the turn after it is unmarked.
  const statusCommand = { name: 'workflow:status', args: '' };
  const statusPrompt = { text: '/workflow:status', command: statusCommand, wait: false, origin: { kind: 'composer' } };
  await $.prompt.submit(statusPrompt as never);
  await $.turn.start({ text: '', turnId: 'turn-2' });
  expect((await stop($, PROSE_RECOMMENDATION_REPLY)).block).toContain('ran a plugin skill');

  await $.turn.start({ text: '', turnId: 'turn-3' });
  expect((await stop($, PROSE_RECOMMENDATION_REPLY)).block).toBeUndefined();
});

test('the values tuned in the shared settings reach the classifier and the gate', async ($, on) => {
  const guardOptions = {
    timeoutMs: 1000,
    local: { url: 'http://127.0.0.1:9000/api/chat', model: 'another-model', labelProbabilityMin: 0.5 },
  };
  const world = installWorld(on, { mode: 'off', provider: 'local', guard: true, guardOptions });
  await start($, world);

  // 0.6 is below the default gate of 0.8, and above the tuned one.
  world.answer = { kind: 'label', label: 'report_or_other', probability: 0.6 };
  expect((await stop($, QUESTION_REPLY)).block).toBeUndefined();
  expect(lastRecord(world).source).toBe('model');
  expect(world.requests[0]?.url).toBe('http://127.0.0.1:9000/api/chat');
  expect(world.requests[0]?.body.model).toBe('another-model');

  // The wait runs out at the tuned time limit, well before the default one.
  world.answer = { kind: 'silent' };
  const stopping = stop($, DECLARATION_REPLY);
  await world.advance(1000);
  const result = await stopping;
  world.release();
  expect(result.block).toContain('続けてビルドを実行します');
  expect(lastRecord(world).failure).toBe('timeout');
});
