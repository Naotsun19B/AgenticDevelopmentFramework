// A subagent's stream as the band and the pane draw it, and the stream itself left as it came.

import type { AgentInfo, TurnStepChunk } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

/** The plugin's name, as the mount calls take it. */
const PLUGIN = 'subagent-monitor';

/** The id the agent under test runs under. */
const AGENT_ID = 'agent-1';

/** The band's props as VS Code hands them. */
const BAND_PROPS = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: true,
  maxRows: 10,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 10 },
  view: {},
} as const;

/** The pane's props as a dock hands them. */
const PANE_PROPS = {
  title: 'サブエージェント',
  isFocused: false,
  bodyColumns: 80,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
} as const;

/** The agent as `$.agent.list()` lists it; the fields the mod does not read are left out. */
function agentInfo(status: AgentInfo['status'], startTime: number): AgentInfo {
  return {
    id: AGENT_ID,
    description: 'バグの原因調査',
    type: 'Explore',
    status,
    kind: 'local_agent',
    taskStatus: (status === 'running' ? 'running' : 'completed'),
    label: 'バグの原因調査',
    startTime,
    cwd: '/repo',
    model: 'claude-sonnet-5-5',
    tokenCount: 12_345,
    tokenSamples: [],
    hasRow: true,
  };
}

/** Builds a chunk as the stream carries it; `ref` is the engine's. */
function chunkOf(fields: object): TurnStepChunk {
  return { ref: 0, ...fields } as TurnStepChunk;
}

/** One subagent step: thinking, text, then a Read call. */
const STEP_CHUNKS: readonly TurnStepChunk[] = [
  chunkOf({ kind: 'thinking', index: 0, text: 'The bug is probably in the parser.' }),
  chunkOf({ kind: 'text', index: 1, text: 'Reading the parser first.' }),
  chunkOf({ kind: 'tool', index: 2, id: 'toolu_1', name: 'Read' }),
  chunkOf({ kind: 'input', index: 2, json: '{"file_path":"src/parser.ts"}' }),
  chunkOf({ kind: 'stop', stopReason: 'tool_use', usage: null }),
];

describe('a subagent at work', () => {
  test('its stream passes through whole, and the band and the pane show it', async ($, on) => {
    const clock = mock.clock(on, { now: 100_000 });
    let listedStatus: AgentInfo['status'] = 'running';

    on('command.register', () => ({ value: { command: 'subagents' } }));
    on('session.start', (_, event) => ({ cwd: event.cwd }));
    on('agent.list', () => ({ value: [agentInfo(listedStatus, 58_000)] }));
    on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: AGENT_ID }));
    on('ui.open', () => ({ value: { isPlaced: true } }));
    on('ui.scroll', () => ({}));
    on('tool.call', () => ({ result: {}, text: 'file text' }));
    on('turn.step', async function* () {
      for (const chunk of STEP_CHUNKS) {
        yield chunk;
      }

      return {
        turnId: 'turn-1',
        index: 0,
        answer: 'Reading the parser first.',
        toolUses: [],
        stopReason: 'tool_use',
        usage: null,
      };
    });

    await $.session.start({ cwd: '/repo', surface: 'vscode', isInteractive: true });
    // The engine stamps the rest of a spawn's input; the mod reads only the prompt.
    const spawnInput = { prompt: 'Find why parsing fails.\nCheck src/parser.ts.', description: 'バグの原因調査' };
    await $.agent.spawn(spawnInput as never);

    // Read by hand: the step's result is the value the stream ends with.
    const stepInput = {
      turnId: 'turn-1',
      index: 0,
      model: 'claude-sonnet-5-5',
      messageCount: 1,
      agentId: AGENT_ID,
    };
    const stream = $.turn.step(stepInput);
    const forwarded: TurnStepChunk[] = [];
    let step = await stream.next();
    while (step.done !== true) {
      forwarded.push(step.value);
      step = await stream.next();
    }

    expect(forwarded.map((chunk) => chunk.kind)).toEqual(STEP_CHUNKS.map((chunk) => chunk.kind));
    expect(step.value.answer).toBe('Reading the parser first.');

    await $.tool.call({ tool: 'Read', file_path: 'src/parser.ts', tool_use_id: 'toolu_1', agentId: AGENT_ID });
    await clock.advance(1000);

    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'vscode', component: 'AbovePrompt', props: BAND_PROPS });
    const row = await band.find({ type: 'Button', key: `agent-${AGENT_ID}` });
    expect(row?.text).toContain('Explore');
    expect(row?.text).toContain('バグの原因調査');
    expect(row?.text).toContain('43s');
    expect(row?.text).toContain('12.3k tok');
    expect(row?.text).toContain('Read: src/parser.ts');

    await band.press({ key: `agent-${AGENT_ID}` });
    await band.unmount();

    const pane = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'vscode',
      component: 'Pane',
      requestId: 'subagent-monitor',
      props: PANE_PROPS,
    });
    expect(await pane.find({ type: 'Markdown', text: /Find why parsing fails/ })).toBeDefined();
    expect(await pane.find({ type: 'Markdown', text: /probably in the parser/ })).toBeDefined();
    expect(await pane.find({ type: 'Markdown', text: /Reading the parser first/ })).toBeDefined();
    expect(await pane.find({ type: 'Text', text: 'src/parser.ts' })).toBeDefined();
    await pane.unmount();

    listedStatus = 'completed';
    await clock.advance(1000);
    const lingering = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'vscode',
      component: 'AbovePrompt',
      props: BAND_PROPS,
    });
    expect((await lingering.find({ type: 'Button', key: `agent-${AGENT_ID}` }))?.text).toContain('完了');
    await lingering.unmount();
  });

  test('the main loop\'s stream is not traced, and the band stays out of other surfaces', async ($, on) => {
    mock.clock(on, { now: 100_000 });
    on('command.register', () => ({ value: { command: 'subagents' } }));
    on('session.start', (_, event) => ({ cwd: event.cwd }));
    on('agent.list', () => ({ value: [] }));
    on('ui.render', ($engine, event) => {
      const { Text } = $engine.ui.resolve(event);

      return <Text>engine</Text>;
    });
    on('turn.step', async function* () {
      yield chunkOf({ kind: 'text', index: 0, text: 'main reply' });

      return { turnId: 'turn-main', index: 0, answer: 'main reply', toolUses: [], stopReason: 'end_turn', usage: null };
    });

    await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });
    const stream = $.turn.step({ turnId: 'turn-main', index: 0, model: 'claude-opus-5-5', messageCount: 1 });
    for await (const _chunk of stream) {
      // Drain the stream.
    }

    const band = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND_PROPS });
    expect((await band.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine');
    await band.unmount();

    const pane = await $.ui.mount({
      plugin: PLUGIN,
      surface: 'vscode',
      component: 'Pane',
      requestId: 'subagent-monitor',
      props: PANE_PROPS,
    });
    const emptyNote = await pane.find({ type: 'Text', text: /まだサブエージェントが動いていません/ });
    expect(emptyNote).toBeDefined();
    await pane.unmount();
  });
});
