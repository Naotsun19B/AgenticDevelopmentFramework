// The mod end to end on an in-memory project: the one-time refusal of a thin
// question, the pane while a question is open and closing it afterwards, and
// the Q&A log.

import type { On } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

const ROOT = 'D:/Projects/Sample';
const SESSION = { surface: 'terminal' as const, isInteractive: true, cwd: ROOT };
const SESSION_ID = 'e3cd3871-a3ac-4de3-920f-2a7c9f81fab9';
const LOG_PATH = `${ROOT}/.agents/question-assist/log/2026-10-05-e3cd3871.jsonl`;
const HOME = 'D:/Profiles/Someone';
const MODEL_SETTING_PATH = `${HOME}/.adf/config/question-assist.json`;

const TBD = '## D-140 保存形式の移行方針（P2）\n- 状態: 未決\n';
const TASKS = '- [ ] T-101: 新モジュールの骨格を作る\n';

/** The in-memory project and what the plugin did to it. */
interface World {
  /** File contents by path, forward slashes. */
  files: Map<string, string>;

  /** AskUserQuestion calls that reached the dialog. */
  shownQuestions: unknown[];

  /** Model calls the plugin made. */
  modelCalls: number;

  /** What each model call was sent, in order. */
  modelRequests: { model: string; system: string; prompt: string; isContextCached: boolean }[];

  /** The text the model answers with. */
  replyText: string;

  /** How many times the plugin opened the pane. */
  paneOpens: number;

  /** How many times the plugin closed the pane. */
  paneCloses: number;

  /** The ids of the panes open now, as `$.ui.panes()` reports them. */
  openPanes: string[];

  /** Lets the open dialog answer; set while a question is open. */
  answer?: (answers: Record<string, string>) => void;

  /** Resolves once the next question reaches the dialog. */
  nextShown: () => Promise<void>;
}

/** Answers the engine beneath the plugin. */
function installWorld(on: On, files: Record<string, string>): World {
  let onShown: (() => void) | undefined;
  const world: World = {
    files: new Map(Object.entries(files)),
    shownQuestions: [],
    modelCalls: 0,
    modelRequests: [],
    replyText: '### 何を決めるのか',
    paneOpens: 0,
    paneCloses: 0,
    openPanes: [],
    nextShown: () => new Promise((resolve) => {
      onShown = resolve;
    }),
  };
  const normalize = (path: string): string => path.replace(/\\/g, '/');
  const isDirectory = (path: string): boolean => [...world.files.keys()].some((file) => file.startsWith(`${path}/`));

  mock.env(on, { USERPROFILE: HOME });
  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('session.root', () => ({ value: ROOT }));
  on('session.id', () => ({ value: SESSION_ID }));
  on('session.messages', () => ({
    value: [
      { role: 'user' as const, text: 'T-101 から実装して', toolUses: [] },
      { role: 'assistant' as const, text: 'T-101 の前に D-140 を決める必要があります。', toolUses: [] },
    ],
  }));
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('ui.open', (_$, event) => {
    world.paneOpens += 1;
    if (!world.openPanes.includes(event.id)) {
      world.openPanes.push(event.id);
    }

    return { value: { isPlaced: true as const } };
  });
  on('ui.close', (_$, event) => {
    world.paneCloses += 1;
    world.openPanes = world.openPanes.filter((id) => id !== event.id);

    return { value: undefined };
  });
  on('ui.panes', () => ({
    value: world.openPanes.map((id) => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }));
  on('ui.scroll', () => ({}));
  on('ui.toast', () => ({ value: undefined }));
  on('ui.log', () => ({ value: undefined }));
  on('model.complete', (_$, event) => {
    world.modelCalls += 1;
    world.modelRequests.push({
      model: event.model,
      system: event.system ?? '',
      prompt: event.prompt,
      isContextCached: event.promptBlocks?.[0]?.cache === true,
    });

    return { value: { isAnswered: true as const, text: world.replyText, usage: usage() } };
  });

  on('fs.read', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (text === undefined ? { deny: `ENOENT: ${event.path}` } : { value: text });
  });
  on('fs.write', (_$, event) => {
    world.files.set(normalize(event.path), event.text);

    return { value: undefined };
  });
  on('fs.exists', (_$, event) => {
    const path = normalize(event.path);

    return { value: world.files.has(path) || isDirectory(path) };
  });
  on('fs.stat', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (
      text === undefined ?
      { deny: `ENOENT: ${event.path}` } :
      { value: { kind: 'file' as const, size: text.length, mtimeMs: 1, isLink: false } }
    );
  });
  on('fs.list', (_$, event) => {
    const path = normalize(event.path ?? ROOT);
    const names = new Set<string>();
    for (const file of world.files.keys()) {
      if (file.startsWith(`${path}/`)) {
        const parts = file.slice(path.length + 1).split('/');
        if (parts.length > 1) {
          names.add(parts[0] ?? '');
        }
      }
    }

    return { value: [...names].map((name) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })) };
  });

  on('tool.call', (_$, event) => {
    if (event.tool !== 'AskUserQuestion') {
      return { result: undefined as never, text: '' };
    }

    world.shownQuestions.push(event.questions);

    return new Promise((resolve) => {
      world.answer = (answers) => resolve({ result: { questions: event.questions, answers } as never, text: 'answered' });
      onShown?.();
    });
  });

  return world;
}

/** Zero usage. */
function usage(): { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number } {
  return { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
}

/** An AskUserQuestion call. */
function ask(question: string, options: [string, string][]): { tool: 'AskUserQuestion'; questions: unknown[] } {
  return {
    tool: 'AskUserQuestion',
    questions: [{
      question,
      header: '方針',
      multiSelect: false,
      options: options.map(([label, description]) => ({ label, description })),
    }],
  };
}

const GOOD = ask('T-101 は D-140 を決める前に進めますか？', [
  ['D-140 を先に決める (推奨)', 'トラックの扱いを決めてから骨格を作るので、作り直しが出ません。'],
  ['T-101 を先に進める', '骨格は先にできますが、D-140 の結論次第で一部を作り直します。'],
]);

const THIN = ask('どうしますか？', [['A', 'a'], ['B', 'b']]);

/** The plain text of a drawn tree. */
function textOf(node: unknown): string {
  if (typeof node === 'string') {
    return node;
  }

  if (typeof node !== 'object' || node === null) {
    return '';
  }

  const children = (node as { children?: readonly unknown[] }).children ?? [];

  return children.map((child) => textOf(child)).join('\n');
}

const PANE = {
  component: 'Pane' as const,
  surface: 'terminal' as const,
  requestId: 'question-assist',
  viewport: { columns: 160, rows: 40, isFullscreen: true },
  props: {
    title: '質問アシスト',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock' as const,
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
};

/** The text of a refusal, whichever shape the kit hands it back in. */
function refusalOf(result: unknown): string {
  const record = (result ?? {}) as { deny?: string; text?: string };

  return record.deny ?? record.text ?? '';
}

describe('checking questions', () => {
  test('a thin question is refused once; the rewrite passes unchecked', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    const refused = await $.tool.call(THIN as never);
    expect(refusalOf(refused)).toContain('対象');
    expect(world.shownQuestions).toHaveLength(0);

    const shown = world.nextShown();
    const pending = $.tool.call(THIN as never);
    await shown;
    expect(world.shownQuestions).toHaveLength(1);
    world.answer?.({ 'どうしますか？': 'A' });
    await pending;

    const again = await $.tool.call(THIN as never);
    expect(refusalOf(again)).toContain('対象');
  });

  test('a well-formed question is shown at once and spends no tokens', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    expect(world.shownQuestions).toHaveLength(1);
    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'D-140 を先に決める (推奨)' });
    await pending;
    expect(world.modelCalls).toBe(0);
  });
});

describe('the pane and the log', () => {
  test('an open question shows its references and lead-up, and the answer is logged', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {
      [`${ROOT}/.ai-work/Knowledge/DecisionsTbd.md`]: TBD,
      [`${ROOT}/.ai-work/Features/SaveFormat/Tasks.md`]: TASKS,
    });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;

    const drawn = textOf(await $.ui.render(PANE as never));
    expect(drawn).toContain('回答待ち');
    expect(drawn).toContain('T-101  新モジュールの骨格を作る');
    expect(drawn).toContain('D-140  保存形式の移行方針（P2）');
    expect(drawn).toContain('T-101 の前に D-140 を決める必要があります。');

    const logFiles = [...world.files.keys()].filter((path) => path.startsWith(`${ROOT}/.agents/question-assist/log/`));
    expect(logFiles.sort()).toEqual([
      `${ROOT}/.agents/question-assist/log/.gitignore`,
      `${ROOT}/.agents/question-assist/log/2026-10-05-e3cd3871.jsonl`,
    ]);
    const logPath = `${ROOT}/.agents/question-assist/log/2026-10-05-e3cd3871.jsonl`;
    expect(JSON.parse(world.files.get(logPath) ?? '{}').status).toBe('open');

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'D-140 を先に決める (推奨)' });
    await pending;

    const lines = (world.files.get(logPath) ?? '').trim().split('\n');
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? '{}');
    expect(record.status).toBe('answered');
    expect(record.feature).toBe('SaveFormat');
    expect(record.answers).toEqual({ 'T-101 は D-140 を決める前に進めますか？': 'D-140 を先に決める (推奨)' });
    expect(record.references.map((reference: { id: string }) => reference.id)).toEqual(['T-101', 'D-140']);

    const answered = textOf(await $.ui.render(PANE as never));
    expect(answered).toContain('回答済み');
    expect(answered).toContain('✔ 1. D-140 を先に決める（推奨）');
  });

  test('the open and the answered views draw on every surface', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [`${ROOT}/.ai-work/Knowledge/DecisionsTbd.md`]: TBD });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    for (const surface of ['terminal', 'desktop'] as const) {
      expect(textOf(await $.ui.render({ ...PANE, surface } as never))).toContain('D-140');
    }

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
    for (const surface of ['terminal', 'desktop'] as const) {
      expect(textOf(await $.ui.render({ ...PANE, surface } as never))).toContain('✔ 2. T-101 を先に進める');
    }
  });

  test('a project without .ai-work logs to the same folder, kept out of commits', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;

    // Nothing is written outside the project's log folder.
    expect([...world.files.keys()].sort()).toEqual([
      `${ROOT}/.agents/question-assist/log/.gitignore`,
      LOG_PATH,
    ]);
  });

  test('the log can be turned off', { options: { log: 'off' } }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [`${ROOT}/.ai-work/Knowledge/DecisionsTbd.md`]: TBD });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;

    expect([...world.files.keys()].sort()).toEqual([`${ROOT}/.ai-work/Knowledge/DecisionsTbd.md`]);
  });
});

describe('the explanation', () => {
  test('the explain button runs the model once and the log keeps the reply', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [`${ROOT}/.ai-work/Knowledge/DecisionsTbd.md`]: TBD });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    await pane.press({ key: 'explain' });
    expect(world.modelCalls).toBe(1);
    expect(textOf(await $.ui.render(PANE as never))).toContain('何を決めるのか');
    await pane.unmount();

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
    expect(JSON.parse(world.files.get(LOG_PATH) ?? '{}').explanation).toBe('### 何を決めるのか');
  });
});

describe('follow-up questions', () => {
  test('a question typed in the pane is answered from the question, and the thread carries on', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [`${ROOT}/.ai-work/Knowledge/DecisionsTbd.md`]: TBD });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);

    world.replyText = 'D-140 の結論を待つ間、T-101 は止まります。';
    await pane.input({ key: 'ask', text: 'D-140 を先に決めると何が遅れる？' });
    expect(world.modelCalls).toBe(1);
    const first = world.modelRequests[0];
    expect(first?.system).toContain('補助役');
    expect(first?.isContextCached).toBe(true);
    expect(first?.prompt).toContain('T-101 は D-140 を決める前に進めますか？');
    expect(first?.prompt).toContain('D-140 を先に決めると何が遅れる？');
    expect(textOf(await $.ui.render(PANE as never))).toContain('T-101 は止まります');
    // The field is emptied once the question is sent.
    expect((await pane.find({ key: 'ask' }))?.props.value).toBe('');

    world.replyText = '### 何を決めるのか';
    await pane.press({ key: 'explain' });
    world.replyText = '作り直しは骨格の一部だけです。';
    await pane.input({ key: 'ask', text: '作り直しはどのくらい？' });
    const second = world.modelRequests[2];
    expect(second?.prompt).toContain('## 先に作った解説');
    expect(second?.prompt).toContain('ユーザー: D-140 を先に決めると何が遅れる？');
    expect(second?.prompt).toContain('あなた: D-140 の結論を待つ間、T-101 は止まります。');
    await pane.unmount();

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
    const logged = JSON.parse(world.files.get(LOG_PATH) ?? '{}');
    expect(logged.followUps.map((followUp: { question: string }) => followUp.question)).toEqual([
      'D-140 を先に決めると何が遅れる？',
      '作り直しはどのくらい？',
    ]);
  });

  test('a blank question spends nothing', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    await pane.input({ key: 'ask', text: '   ' });
    expect(world.modelCalls).toBe(0);
    await pane.unmount();

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
  });

  // The engine lists Input for every surface and sends an app that draws no
  // field an empty Box instead, so the pane offers the field everywhere.
  test('the mobile app is offered the follow-up field too', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount({ plugin: 'question-assist', ...PANE, surface: 'mobile' } as never);
    expect(await pane.find({ key: 'ask' })).toBeDefined();
    expect(await pane.find({ key: 'explain' })).toBeDefined();
    await pane.unmount();

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
  });
});

describe('the model setting', () => {
  test('without a setting file both calls go to Haiku', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    expect((await pane.find({ key: 'explain' }))?.props.label).toBe('AI で解説（Haiku）');
    await pane.press({ key: 'explain' });
    await pane.input({ key: 'ask', text: 'D-140 を先に決めると何が遅れる？' });
    await pane.unmount();
    expect(world.modelRequests.map((request) => request.model)).toEqual(['haiku', 'haiku']);

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
    expect(JSON.parse(world.files.get(LOG_PATH) ?? '{}').followUps[0].model).toBe('haiku');
  });

  test('the model the file names is used and shown, and a change applies to the next call', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [MODEL_SETTING_PATH]: '{ "model": "sonnet", "other": true }\n' });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    expect((await pane.find({ key: 'explain' }))?.props.label).toBe('AI で解説（Sonnet）');
    expect((await pane.find({ key: 'ask' }))?.props.placeholder).toContain('Sonnet に聞く');
    await pane.press({ key: 'explain' });

    world.files.set(MODEL_SETTING_PATH, '{ "model": "claude-opus-4-1" }\n');
    await pane.input({ key: 'ask', text: 'D-140 を先に決めると何が遅れる？' });
    expect(textOf(await $.ui.render(PANE as never))).toContain('claude-opus-4-1 への質問');
    await pane.unmount();
    expect(world.modelRequests.map((request) => request.model)).toEqual(['sonnet', 'claude-opus-4-1']);

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
    expect(JSON.parse(world.files.get(LOG_PATH) ?? '{}').followUps[0].model).toBe('claude-opus-4-1');
  });

  test('a setting file that names no usable model falls back to Haiku', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [MODEL_SETTING_PATH]: '{ "model": "--bad" }' });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    await pane.press({ key: 'explain' });
    await pane.unmount();
    expect(world.modelRequests.map((request) => request.model)).toEqual(['haiku']);

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
  });

  test('a model of another provider, which only Paseo can call, falls back to Haiku here', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [MODEL_SETTING_PATH]: '{ "provider": "codex", "model": "gpt-6.2-sol" }' });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    expect((await pane.find({ key: 'explain' }))?.props.label).toBe('AI で解説（Haiku）');
    await pane.press({ key: 'explain' });
    await pane.unmount();
    expect(world.modelRequests.map((request) => request.model)).toEqual(['haiku']);

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
  });

  test('a Claude model named with its provider is used as it is', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, { [MODEL_SETTING_PATH]: '{ "provider": "claude", "model": "claude-opus-5-5" }' });
    await $.session.start(SESSION);

    const shown = world.nextShown();
    const pending = $.tool.call(GOOD as never);
    await shown;
    const pane = await $.ui.mount<'terminal', 'Pane'>({ plugin: 'question-assist', ...PANE } as never);
    await pane.press({ key: 'explain' });
    await pane.unmount();
    expect(world.modelRequests.map((request) => request.model)).toEqual(['claude-opus-5-5']);

    world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'T-101 を先に進める' });
    await pending;
  });
});

/** Asks GOOD once and answers it, returning how many times the pane was opened meanwhile. */
async function askAndAnswer($: { tool: { call: (input: never) => Promise<unknown> } }, world: World): Promise<number> {
  const shown = world.nextShown();
  const pending = $.tool.call(GOOD as never);
  await shown;
  world.answer?.({ 'T-101 は D-140 を決める前に進めますか？': 'D-140 を先に決める (推奨)' });
  await pending;

  return world.paneOpens;
}

describe('closing the pane after the answer', () => {
  test('a pane the question opened closes once it is answered', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    expect(await askAndAnswer($, world)).toBe(1);
    expect(world.paneCloses).toBe(1);
    expect(world.openPanes).toEqual([]);
  });

  test('a pane the person opened stays open', async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);
    await $.command.run({ command: 'question-assist', args: '' } as never);

    await askAndAnswer($, world);
    expect(world.paneCloses).toBe(0);
    expect(world.openPanes).toEqual(['question-assist']);
  });

  test('closing can be turned off', { options: { autoClose: 'off' } }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-10-05T10:00:00+09:00') });
    const world = installWorld(on, {});
    await $.session.start(SESSION);

    await askAndAnswer($, world);
    expect(world.paneCloses).toBe(0);
  });
});
