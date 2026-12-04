import { expect, test } from 'claude-code/testing';

const REPLY_TEXT = '```\n/workflow:status B-1\n/help\n/not-installed\n```';

const MESSAGE = {
  plugin: 'command-buttons',
  component: 'AssistantMessage',
  requestId: 'reply-1',
  surface: 'desktop',
  props: { text: REPLY_TEXT, isFirstOfReply: true },
} as const;

const SESSION_COMMANDS = [
  { name: 'clear', description: 'Clear', source: 'builtin' },
  { name: 'help', description: 'Help', source: 'builtin' },
  { name: 'workflow:status', description: 'Status', source: 'plugin' },
  { name: 'workflow:test', description: 'Test', source: 'plugin' },
] as const;

const BUTTON_KEY = '▶ /workflow:status B-1';

const CLEAR_MESSAGE = {
  ...MESSAGE,
  props: { text: '```\n/clear\n/workflow:status B-1\n```', isFirstOfReply: true },
} as const;

const CLEAR_BUTTON_KEY = '▶ /clear → /workflow:status B-1';

test('a press runs the listed command, and built-in or unknown names draw no button', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', (_, event) => {
    commandRuns.push({ command: event.command, args: event.args });

    return { text: '' };
  });
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount(MESSAGE);

  expect(await message.find({ key: '▶ /help' })).toBeUndefined();
  expect(await message.find({ key: '▶ /not-installed' })).toBeUndefined();

  await message.press({ key: BUTTON_KEY });

  expect(commandRuns).toEqual([{ command: 'workflow:status', args: 'B-1' }]);
  await message.unmount();
});

test('a press after /clear clears first, then runs the command', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', (_, event) => {
    commandRuns.push(event.command);

    return { text: '' };
  });
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount(CLEAR_MESSAGE);

  await message.press({ key: CLEAR_BUTTON_KEY });

  expect(commandRuns).toEqual(['clear', 'workflow:status']);
  await message.unmount();
});

test('a recommendation block runs every line in order on one press', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', (_, event) => {
    commandRuns.push({ command: event.command, args: event.args });

    return { text: '' };
  });
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount({
    ...MESSAGE,
    props: {
      text: '【次の推奨コマンド】\n```\n/clear\n/workflow:status B-1\n/workflow:test B-1\n```',
      isFirstOfReply: true,
    },
  });

  await message.press({ key: '▶ /clear → /workflow:status B-1 → /workflow:test B-1' });

  expect(commandRuns).toEqual([
    { command: 'clear', args: '' },
    { command: 'workflow:status', args: 'B-1' },
    { command: 'workflow:test', args: 'B-1' },
  ]);
  await message.unmount();
});

test('a recommendation block with an unknown line draws no button at all', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  const message = await $.ui.mount({
    ...MESSAGE,
    props: { text: '【次の推奨コマンド】\n```\n/workflow:status\n/not-installed\n```', isFirstOfReply: true },
  });

  expect(await message.find({ type: 'Button' })).toBeUndefined();
  await message.unmount();
});

test('a failed step stops the steps after it', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('ui.toast', () => ({ value: undefined }));
  on('command.run', (_, event) => {
    commandRuns.push(event.command);
    throw new Error('stopped here');
  });
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount({
    ...MESSAGE,
    props: { text: '【次の推奨コマンド】\n```\n/workflow:status\n/workflow:test\n```', isFirstOfReply: true },
  });

  await message.press({ key: '▶ /workflow:status → /workflow:test' });

  expect(commandRuns).toEqual(['workflow:status']);
  await message.unmount();
});

test('a session without /clear runs the command alone', async ($, on) => {
  on('command.list', () => ({ value: SESSION_COMMANDS.filter((command) => command.name !== 'clear') }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount(CLEAR_MESSAGE);

  expect(await message.find({ key: CLEAR_BUTTON_KEY })).toBeUndefined();
  expect(await message.find({ key: BUTTON_KEY })).toBeDefined();
  await message.unmount();
});

test('a failed /clear stops the press before the command', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('ui.toast', () => ({ value: undefined }));
  on('command.run', (_, event) => {
    commandRuns.push(event.command);
    throw new Error('no clear here');
  });
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount(CLEAR_MESSAGE);

  await message.press({ key: CLEAR_BUTTON_KEY });

  expect(commandRuns).toEqual(['clear']);
  await message.unmount();
});

test('no button is drawn during a turn, and it returns when the turn ends', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('turn.start', () => ({ turnId: 'turn-1' }));
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  await $.turn.start({ text: '', turnId: 'turn-1' });
  const runningMessage = await $.ui.mount(MESSAGE);
  expect(await runningMessage.find({ key: BUTTON_KEY })).toBeUndefined();
  await runningMessage.unmount();

  await $.turn.complete({ turnId: 'turn-1', reason: 'answer', answer: '', durationMs: 1, isAborted: false });
  const idleMessage = await $.ui.mount(MESSAGE);
  expect(await idleMessage.find({ key: BUTTON_KEY })).toBeDefined();
  await idleMessage.unmount();
});

test('a reply without a command is left to the engine', async ($, on) => {
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  const message = await $.ui.mount({
    ...MESSAGE,
    props: { text: 'No commands here.', isFirstOfReply: true },
  });

  expect((await message.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine');
  await message.unmount();
});

const VSCODE_BAND = {
  plugin: 'command-buttons',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  surface: 'vscode',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const;

const RECOMMENDATION_REPLY = '【次の推奨コマンド】\n```\n/workflow:status B-1\n/workflow:test B-1\n```';
const RECOMMENDATION_BUTTON_KEY = '▶ /workflow:status B-1 → /workflow:test B-1';

const FINISHED_TURN = {
  turnId: 'turn-1',
  reason: 'answer',
  answer: RECOMMENDATION_REPLY,
  durationMs: 1,
  isAborted: false,
} as const;

test('VS Code draws no button in the reply, and the band offers the finished reply', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', (_, event) => {
    commandRuns.push(event.command);

    return { text: '' };
  });
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete(FINISHED_TURN);

  const message = await $.ui.mount({ ...MESSAGE, surface: 'vscode' });
  expect(await message.find({ type: 'Button' })).toBeUndefined();
  await message.unmount();

  const band = await $.ui.mount(VSCODE_BAND);
  await band.press({ key: RECOMMENDATION_BUTTON_KEY });
  expect(commandRuns).toEqual(['workflow:status', 'workflow:test']);
  await band.unmount();

  const pressedBand = await $.ui.mount(VSCODE_BAND);
  expect(await pressedBand.find({ type: 'Button' })).toBeUndefined();
  await pressedBand.unmount();
});

test('the band stays empty on another surface, and for an interrupted reply', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete({ ...FINISHED_TURN, reason: 'aborted', isAborted: true });
  const interruptedBand = await $.ui.mount(VSCODE_BAND);
  expect(await interruptedBand.find({ type: 'Button' })).toBeUndefined();
  await interruptedBand.unmount();

  await $.turn.complete(FINISHED_TURN);
  const desktopBand = await $.ui.mount({ ...VSCODE_BAND, surface: 'desktop' });
  expect(await desktopBand.find({ type: 'Button' })).toBeUndefined();
  await desktopBand.unmount();
});

test('the band keeps its offer through a turn with no recommendation, hidden while it runs', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('turn.start', () => ({ turnId: 'turn-2' }));
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete(FINISHED_TURN);
  await $.turn.start({ text: '', turnId: 'turn-2' });

  const runningBand = await $.ui.mount(VSCODE_BAND);
  expect(await runningBand.find({ type: 'Button' })).toBeUndefined();
  await runningBand.unmount();

  await $.turn.complete({ ...FINISHED_TURN, turnId: 'turn-2', answer: 'Got the message from the other session.' });

  const keptBand = await $.ui.mount(VSCODE_BAND);
  expect(await keptBand.find({ key: RECOMMENDATION_BUTTON_KEY })).toBeDefined();
  await keptBand.unmount();

  await $.turn.complete({ ...FINISHED_TURN, answer: '【次の推奨コマンド】\n```\n/workflow:test B-2\n```' });

  const replacedBand = await $.ui.mount(VSCODE_BAND);
  expect(await replacedBand.find({ key: RECOMMENDATION_BUTTON_KEY })).toBeUndefined();
  expect(await replacedBand.find({ key: '▶ /workflow:test B-2' })).toBeDefined();
  await replacedBand.unmount();
});

test('a command outside the agreed form does not replace the band', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete(FINISHED_TURN);
  await $.turn.complete({ ...FINISHED_TURN, answer: 'Rewritten: next is `/workflow:test` without arguments.' });
  await $.turn.complete({ ...FINISHED_TURN, answer: '## 次の推奨コマンド\n```\n/workflow:test\n```' });

  const keptBand = await $.ui.mount(VSCODE_BAND);
  expect(await keptBand.find({ key: RECOMMENDATION_BUTTON_KEY })).toBeDefined();
  expect(await keptBand.find({ key: '▶ /workflow:test' })).toBeUndefined();
  await keptBand.unmount();
});

test('a recommendation a rewrite left behind in the turn still reaches the band', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('turn.start', () => ({ turnId: 'turn-3' }));
  on('turn.complete', () => ({ text: '' }));
  on('turn.step', async function* (_, event) {
    const answer = (event.index === 0 ? `Ready.\n\n${RECOMMENDATION_REPLY}` : '書き直しました。');

    return { turnId: 'turn-3', index: event.index, answer, toolUses: [], stopReason: 'end_turn', usage: null };
  });
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.start({ text: '', turnId: 'turn-3' });
  for (const index of [0, 1]) {
    for await (const _chunk of $.turn.step({ turnId: 'turn-3', index, model: 'claude-opus-5-5', messageCount: 1 })) {
      // Drain the stream.
    }
  }

  await $.turn.complete({ ...FINISHED_TURN, turnId: 'turn-3', answer: '書き直しました。' });

  const band = await $.ui.mount(VSCODE_BAND);
  expect(await band.find({ key: RECOMMENDATION_BUTTON_KEY })).toBeDefined();
  await band.unmount();
});

test('the person\'s message empties the band, and a peer\'s message keeps it', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('turn.complete', () => ({ text: '' }));
  on('prompt.submit', (_, event) => ({ text: event.text }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete(FINISHED_TURN);
  await $.prompt.submit({ text: 'Another session says hello.', wait: false, origin: { kind: 'peer' } });
  await $.prompt.submit({ text: 'Task done.', wait: false, origin: { kind: 'task-notification' } });

  const keptBand = await $.ui.mount(VSCODE_BAND);
  expect(await keptBand.find({ key: RECOMMENDATION_BUTTON_KEY })).toBeDefined();
  await keptBand.unmount();

  await $.prompt.submit({ text: 'Wait, check the log first.', wait: false, origin: { kind: 'composer' } });

  const emptiedBand = await $.ui.mount(VSCODE_BAND);
  expect(await emptiedBand.find({ type: 'Button' })).toBeUndefined();
  await emptiedBand.unmount();
});

test('under a reply in the agreed form, a loose mention draws no extra button', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>reply</Text>;
  });

  const message = await $.ui.mount({
    ...MESSAGE,
    props: { text: `\`/workflow:test\` comes after the status.\n\n${RECOMMENDATION_REPLY}`, isFirstOfReply: true },
  });

  expect(await message.find({ key: RECOMMENDATION_BUTTON_KEY })).toBeDefined();
  expect(await message.find({ key: '▶ /workflow:test' })).toBeUndefined();
  await message.unmount();
});

test('the dismiss button empties the band and runs nothing', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', (_, event) => {
    commandRuns.push(event.command);

    return { text: '' };
  });
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete(FINISHED_TURN);

  const band = await $.ui.mount(VSCODE_BAND);
  await band.press({ key: 'dismiss-offer' });
  await band.unmount();

  const dismissedBand = await $.ui.mount(VSCODE_BAND);
  expect(await dismissedBand.find({ type: 'Button' })).toBeUndefined();
  await dismissedBand.unmount();
  expect(commandRuns).toEqual([]);
});

test('a press on an alternative keeps the recommended block in the band', async ($, on) => {
  const commandRuns: unknown[] = [];

  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', (_, event) => {
    commandRuns.push(event.command);

    return { text: '' };
  });
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete({
    ...FINISHED_TURN,
    answer: '【次の推奨コマンド】\n```\n/clear\n/workflow:status B-1\n```\n【ほかの候補】\n```\n/workflow:test B-1\n```',
  });

  const band = await $.ui.mount(VSCODE_BAND);
  await band.press({ key: '▶ /workflow:test B-1' });
  await band.unmount();
  expect(commandRuns).toEqual(['workflow:test']);

  // The alternative's own turn ends with no recommendation, which leaves the offer as it was.
  await $.turn.complete({ ...FINISHED_TURN, answer: 'Committed.' });

  const keptBand = await $.ui.mount(VSCODE_BAND);
  expect(await keptBand.find({ key: '▶ /workflow:test B-1' })).toBeUndefined();
  await keptBand.press({ key: CLEAR_BUTTON_KEY });
  await keptBand.unmount();
  expect(commandRuns).toEqual(['workflow:test', 'clear', 'workflow:status']);

  const emptiedBand = await $.ui.mount(VSCODE_BAND);
  expect(await emptiedBand.find({ type: 'Button' })).toBeUndefined();
  await emptiedBand.unmount();
});

test('the band empties when the conversation is cleared', async ($, on) => {
  on('command.list', () => ({ value: [...SESSION_COMMANDS] }));
  on('command.run', () => ({ text: '' }));
  on('turn.complete', () => ({ text: '' }));
  on('ui.render', ($, event) => {
    const { Text } = $.ui.resolve(event);

    return <Text>engine</Text>;
  });

  await $.turn.complete(FINISHED_TURN);

  await $.command.run({
    command: 'clear',
    args: '',
    origin: { kind: 'plugin', name: 'command-buttons' },
    presentation: { isFullscreen: false, columns: 80 },
  });
  const clearedBand = await $.ui.mount(VSCODE_BAND);
  expect(await clearedBand.find({ type: 'Button' })).toBeUndefined();
  await clearedBand.unmount();
});
