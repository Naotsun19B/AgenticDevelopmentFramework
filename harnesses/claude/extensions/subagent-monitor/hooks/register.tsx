// subagent-monitor: shows whether this session's subagents are at work, and what each one is
// thinking, writing and calling as it streams.
//
// VS Code's Claude Code panel gives no sign of a subagent at work in its usual view, so a long
// subagent run looks the same as a stalled one. In VS Code this mod draws one row per working
// subagent in the band above the prompt (type, task, elapsed time, tokens, what it is doing now).
// A press on a row opens a pane that follows that subagent's response live, laid out as the main
// conversation is: its task, its thinking, its text and its tool calls. `/subagents` opens the pane
// on any surface.
//
// Everything is observed, never changed: the `turn.step` hook forwards every chunk as it came, and
// the spawn, tool and turn hooks hand their results back untouched. The live trace is module state,
// so a reload of the module loses it; the pane then rebuilds what the transcript kept (the
// transcript keeps no thinking).

import type {
  AgentInfo,
  ElementTable,
  EngineInterface,
  Register,
  RenderElement,
  Timer,
  TurnStepChunk,
} from 'claude-code';

import {
  applyChunk,
  createTrace,
  describeActivity,
  entriesFromMessages,
  formatElapsed,
  formatTokens,
  isActiveStatus,
  mergeBackfill,
  setToolState,
  statusLabel,
  summarizeToolInput,
  tailLines,
} from './helpers/trace';
import type { AgentTrace, ToolState, TraceEntry } from './helpers/trace';

/** The pane's id, under which `$.ui.open` and the Pane render hook meet. */
const PANE_ID = 'subagent-monitor';

/** The pane's tab label. */
const PANE_TITLE = 'サブエージェント';

/** The slash command that opens the pane. */
const COMMAND_NAME = 'subagents';

/** How often the agent list is read while some agent is at work or a finished one lingers. */
const POLL_MS = 1000;

/** The shortest gap between two redraws a stream asks for. */
const REDRAW_THROTTLE_MS = 250;

/** How long a finished agent stays in the band, so its end is seen. */
const FINISHED_LINGER_MS = 15_000;

/** How many lines of a thinking block show while thinking is folded. */
const FOLDED_THINKING_LINES = 4;

/** How many lines of the task show while it is folded. */
const FOLDED_PROMPT_LINES = 3;

/** How many of the newest blocks the pane draws at most. */
const MAX_DRAWN_ENTRIES = 150;

/** How many characters of blocks the pane draws at most; one drawing takes 100,000 in all. */
const MAX_DRAWN_CHARS = 60_000;

/** How many transcript rows a backfill reads. */
const BACKFILL_ROWS = 300;

/** The color of a tool call's mark per state. */
const TOOL_STATE_COLORS: Readonly<Record<ToolState, string>> = {
  writing: 'warning',
  running: 'warning',
  done: 'success',
  error: 'error',
} as const;

/** The live trace of each subagent this module saw, by agent id. */
const traces = new Map<string, AgentTrace>();

/** The agent list as last read. */
let knownAgents: readonly AgentInfo[] = [];

/** When each agent was seen to finish, by id; 0 for one that had finished before it was first seen. */
const finishedAtMs = new Map<string, number>();

/** The timer that reads the agent list, while one runs. */
let pollTimer: Timer | undefined;

/** The pending throttled redraw, while one is due. */
let redrawTimer: Timer | undefined;

/** The agent the pane follows; empty to let the pane pick the newest. */
let selectedAgentId = '';

/** Whether thinking blocks show whole rather than their last lines. */
let isThinkingExpanded = false;

/** Whether the task shows whole rather than its first lines. */
let isPromptExpanded = false;

/** Whether the pane scrolls to its end as the followed agent streams. */
let isFollowing = true;

/** Whether the followed agent changed since the last redraw, so the pane should scroll. */
let hasSelectedChanged = false;

/** The agents whose transcript is being read for a backfill. */
const backfillsInFlight = new Set<string>();

/** Answers the agent's trace, starting one when there is none. */
function ensureTrace(agentId: string, prompt: string, isFromStart: boolean): AgentTrace {
  const existing = traces.get(agentId);
  if (existing !== undefined) {
    return existing;
  }

  const created = createTrace(prompt, isFromStart);
  traces.set(agentId, created);

  return created;
}

/** Notes that an agent's trace changed, so the pane follows it if it is the one in view. */
function noteChanged(agentId: string): void {
  if (agentId === selectedAgentId) {
    hasSelectedChanged = true;
  }
}

/**
 * Asks for one redraw at most every REDRAW_THROTTLE_MS. A stream raises a chunk every few
 * milliseconds; redrawing on each would cost far more than the eye gains.
 */
function scheduleRedraw($: EngineInterface): void {
  if (redrawTimer !== undefined) {
    return;
  }

  redrawTimer = $.clock.after(REDRAW_THROTTLE_MS, () => {
    redrawTimer = undefined;
    $.ui.invalidate('ui.render');

    if (isFollowing && hasSelectedChanged) {
      hasSelectedChanged = false;
      // The pane may be closed; a refused scroll is fine.
      void $.ui.scroll({ in: PANE_ID, to: 'end' }).catch(() => undefined);
    }
  });
}

/** Whether a finished agent still lingers in the band. */
function isLingering(agentId: string, nowMs: number): boolean {
  const finishedMs = finishedAtMs.get(agentId);

  return (finishedMs !== undefined && finishedMs > 0 && nowMs - finishedMs < FINISHED_LINGER_MS);
}

/** Stops reading the agent list. */
function stopPolling(): void {
  pollTimer?.cancel();
  pollTimer = undefined;
}

/** Reads the agent list, notes who finished, and stops polling once nothing is at work or lingers. */
async function refreshAgents($: EngineInterface): Promise<void> {
  const listedAgents = await $.agent.list();
  const nowMs = await $.clock.now();

  for (const agent of listedAgents) {
    if (isActiveStatus(agent.status)) {
      finishedAtMs.delete(agent.id);
    } else if (!finishedAtMs.has(agent.id)) {
      const previous = knownAgents.find((known) => known.id === agent.id);
      const wasSeenActive = (previous !== undefined && isActiveStatus(previous.status));
      finishedAtMs.set(agent.id, (wasSeenActive ? nowMs : 0));
    }
  }

  knownAgents = listedAgents;

  const hasActive = listedAgents.some((agent) => isActiveStatus(agent.status));
  const hasLingering = listedAgents.some((agent) => isLingering(agent.id, nowMs));
  if (!hasActive && !hasLingering) {
    stopPolling();
  }

  scheduleRedraw($);
}

/** Starts reading the agent list every POLL_MS, unless it already runs. */
function ensurePolling($: EngineInterface): void {
  if (pollTimer !== undefined) {
    return;
  }

  pollTimer = $.clock.every(POLL_MS, () => {
    refreshAgents($).catch(() => undefined);
  });
}

/** Reads what the transcript kept of an agent's run into a trace that began late. */
async function backfillTrace($: EngineInterface, agentId: string): Promise<void> {
  if (backfillsInFlight.has(agentId)) {
    return;
  }

  backfillsInFlight.add(agentId);
  try {
    const found = await $.session.messages({ agentId, last: BACKFILL_ROWS });
    const trace = ensureTrace(agentId, '', false);
    if ('deny' in found) {
      // The session cannot read this agent's transcript: show what was streamed and stop asking.
      trace.needsBackfill = false;
    } else {
      mergeBackfill(trace, entriesFromMessages(found));
    }

    noteChanged(agentId);
    scheduleRedraw($);
  } finally {
    backfillsInFlight.delete(agentId);
  }
}

/** Folds one chunk of a subagent's step into its trace. */
function recordChunk(
  $: EngineInterface,
  agentId: string,
  turnId: string,
  stepIndex: number,
  chunk: TurnStepChunk,
): void {
  const trace = ensureTrace(agentId, '', false);
  if (applyChunk(trace, turnId, stepIndex, chunk)) {
    noteChanged(agentId);
    scheduleRedraw($);
  }
}

/** Marks a subagent's tool call and redraws. */
function recordToolState($: EngineInterface, agentId: string, toolUseId: string, toolState: ToolState): void {
  const trace = traces.get(agentId);
  if (trace !== undefined && setToolState(trace, toolUseId, toolState)) {
    noteChanged(agentId);
    scheduleRedraw($);
  }
}

/** The agent the pane shows: the selected one, else the newest at work, else the newest. */
function resolveShownAgent(): AgentInfo | undefined {
  const selected = knownAgents.find((agent) => agent.id === selectedAgentId);
  if (selected !== undefined) {
    return selected;
  }

  const byNewest = [...knownAgents].sort((left, right) => right.startTime - left.startTime);

  return byNewest.find((agent) => isActiveStatus(agent.status)) ?? byNewest[0];
}

/** Opens the pane on one agent, following its end. */
async function openPaneFor($: EngineInterface, agentId: string): Promise<void> {
  selectedAgentId = agentId;
  isFollowing = true;
  hasSelectedChanged = true;
  await $.ui.open({ id: PANE_ID, title: PANE_TITLE, focus: true });
  scheduleRedraw($);
}

/** The agent's name as rows show it: its type, and its SendMessage name when it has one. */
function agentName(agent: AgentInfo): string {
  return (agent.name === undefined || agent.name === agent.type ? agent.type : `${agent.type} (${agent.name})`);
}

/** How long the agent has run, or ran until it was seen to finish. */
function agentElapsed(agent: AgentInfo, nowMs: number): string {
  const finishedMs = finishedAtMs.get(agent.id);
  const endMs = (finishedMs !== undefined && finishedMs > 0 ? finishedMs : nowMs);

  return formatElapsed(endMs - agent.startTime);
}

/** Draws the band's rows: one per working or lingering agent, or nothing. */
function drawBand(
  $: EngineInterface,
  elements: ElementTable,
  nowMs: number,
): RenderElement | undefined {
  const { Box, Button, Text } = elements;
  const shownAgents = knownAgents
    .filter((agent) => isActiveStatus(agent.status) || isLingering(agent.id, nowMs))
    .sort((left, right) => left.startTime - right.startTime);

  if (shownAgents.length === 0) {
    return undefined;
  }

  return (
    <Box flexDirection="column" paddingRight={5}>
      {shownAgents.map((agent) => {
        const isActive = isActiveStatus(agent.status);
        const activity = (isActive ? describeActivity(traces.get(agent.id)) : statusLabel(agent.status));

        return (
          <Button
            key={`agent-${agent.id}`}
            onPress={() => {
              void openPaneFor($, agent.id);
            }}
          >
            <Text color={(isActive ? 'warning' : 'success')}>●</Text>
            {` ${agentName(agent)} `}
            <Text dimColor>{agent.description}</Text>
            {` · ${agentElapsed(agent, nowMs)} · ${formatTokens(agent.tokenCount)} tok `}
            <Text dimColor>{activity}</Text>
          </Button>
        );
      })}
    </Box>
  );
}

/** Draws one tool call as a row: a state mark, the tool's name and its arguments in one line. */
function drawToolEntry(elements: ElementTable, entry: TraceEntry): RenderElement {
  const { Box, Text } = elements;
  const toolState = entry.toolState ?? 'running';

  return (
    <Box key={entry.key} flexDirection="row" gap={1}>
      <Text color={TOOL_STATE_COLORS[toolState]}>●</Text>
      <Text weight="semibold">{entry.toolName ?? 'tool'}</Text>
      <Text dimColor wrap="truncate-end">{summarizeToolInput(entry.text)}</Text>
    </Box>
  );
}

/** Draws one thinking block dim, folded to its last lines unless thinking is expanded. */
function drawThinkingEntry(elements: ElementTable, entry: TraceEntry): RenderElement {
  const { Box, Markdown, Text } = elements;
  const shown = (
    isThinkingExpanded ?
    { text: entry.text.trimEnd(), hiddenLineCount: 0 } :
    tailLines(entry.text, FOLDED_THINKING_LINES)
  );

  return (
    <Box key={entry.key} flexDirection="column" paddingLeft={2}>
      <Text dimColor italic>
        {(shown.hiddenLineCount > 0 ? `∴ 思考（前の ${shown.hiddenLineCount} 行を省略）` : '∴ 思考')}
      </Text>
      <Markdown text={shown.text} dimColor />
    </Box>
  );
}

/** Draws one block of the trace. */
function drawEntry(elements: ElementTable, entry: TraceEntry): RenderElement {
  switch (entry.kind) {
    case 'thinking': {
      return drawThinkingEntry(elements, entry);
    }
    case 'text': {
      const { Markdown } = elements;

      return <Markdown key={entry.key} text={entry.text} />;
    }
    default: {
      return drawToolEntry(elements, entry);
    }
  }
}

/** Picks the newest blocks that fit MAX_DRAWN_ENTRIES and MAX_DRAWN_CHARS, oldest first. */
function pickDrawnEntries(entries: readonly TraceEntry[]): TraceEntry[] {
  const picked: TraceEntry[] = [];
  let drawnChars = 0;

  for (let index = entries.length - 1; index >= 0 && picked.length < MAX_DRAWN_ENTRIES; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) {
      continue;
    }

    drawnChars += entry.text.length;
    if (drawnChars > MAX_DRAWN_CHARS && picked.length > 0) {
      break;
    }

    picked.unshift(entry);
  }

  return picked;
}

/** Draws the task the agent was given, in a frame, folded to its first lines unless expanded. */
function drawPrompt($: EngineInterface, elements: ElementTable, prompt: string): RenderElement {
  const { Box, Button, Markdown, Text } = elements;
  const lines = prompt.trimEnd().split('\n');
  const isFoldable = lines.length > FOLDED_PROMPT_LINES;
  const shownText = (
    isPromptExpanded || !isFoldable ?
    prompt.trimEnd() :
    lines.slice(0, FOLDED_PROMPT_LINES).join('\n')
  );
  const toggleLabel = (
    isPromptExpanded ?
    '依頼を折りたたむ' :
    `依頼の全文を表示（残り ${lines.length - FOLDED_PROMPT_LINES} 行）`
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
      <Text dimColor>依頼</Text>
      <Markdown text={shownText} />
      {isFoldable && (
        <Button
          key="toggle-prompt"
          dimColor
          label={toggleLabel}
          onPress={() => {
            isPromptExpanded = !isPromptExpanded;
            $.ui.invalidate('ui.render');
          }}
        />
      )}
    </Box>
  );
}

/** Draws the row of controls above the trace: the agent picker and the view toggles. */
function drawControls($: EngineInterface, elements: ElementTable, shownAgent: AgentInfo): RenderElement {
  const { Box, Button, Select } = elements;
  const options = [...knownAgents]
    .sort((left, right) => right.startTime - left.startTime)
    .map((agent) => ({
      value: agent.id,
      label: `${(isActiveStatus(agent.status) ? '●' : '○')} ${agentName(agent)}: ${agent.description}`,
    }));

  return (
    <Box flexDirection="row" flexWrap="wrap" gap={1}>
      <Select
        key="agent-picker"
        label="表示中"
        options={options}
        value={shownAgent.id}
        onSelect={(agentId) => {
          void openPaneFor($, agentId);
        }}
      />
      <Button
        key="toggle-thinking"
        label={(isThinkingExpanded ? '思考を折りたたむ' : '思考を全文表示')}
        onPress={() => {
          isThinkingExpanded = !isThinkingExpanded;
          $.ui.invalidate('ui.render');
        }}
      />
      <Button
        key="toggle-follow"
        label={(isFollowing ? '追従: オン' : '追従: オフ')}
        onPress={() => {
          isFollowing = !isFollowing;
          hasSelectedChanged = isFollowing;
          scheduleRedraw($);
        }}
      />
    </Box>
  );
}

/** Draws the pane: the picker, the agent's state line, its task and its blocks as they streamed. */
function drawPane($: EngineInterface, elements: ElementTable, nowMs: number): RenderElement {
  const { Box, Text } = elements;
  const shownAgent = resolveShownAgent();

  if (shownAgent === undefined) {
    return <Text dimColor>このセッションではまだサブエージェントが動いていません。</Text>;
  }

  const trace = traces.get(shownAgent.id);
  if (trace === undefined || trace.needsBackfill) {
    void backfillTrace($, shownAgent.id).catch(() => undefined);
  }

  const isActive = isActiveStatus(shownAgent.status);
  const entries = trace?.entries ?? [];
  const drawnEntries = pickDrawnEntries(entries);
  const stateParts = [
    statusLabel(shownAgent.status),
    shownAgent.model,
    (shownAgent.effort === undefined ? undefined : `effort ${shownAgent.effort}`),
    agentElapsed(shownAgent, nowMs),
    `${formatTokens(shownAgent.tokenCount)} tok`,
  ].filter((part) => part !== undefined);

  return (
    <Box flexDirection="column" gap={1}>
      {drawControls($, elements, shownAgent)}
      <Text>
        <Text color={(isActive ? 'warning' : 'success')}>●</Text>
        <Text weight="semibold">{` ${agentName(shownAgent)} `}</Text>
        <Text dimColor>{stateParts.join(' · ')}</Text>
      </Text>
      {(trace?.prompt ?? '') !== '' && drawPrompt($, elements, trace?.prompt ?? '')}
      {drawnEntries.length < entries.length && (
        <Text dimColor>{`（古いブロック ${entries.length - drawnEntries.length} 件は省略）`}</Text>
      )}
      {drawnEntries.map((entry) => drawEntry(elements, entry))}
      {entries.length === 0 && <Text dimColor>（まだ何も届いていません）</Text>}
      {isActive && <Text dimColor italic>{describeActivity(trace) || '実行中…'}</Text>}
    </Box>
  );
}

export const register: Register = (on) => {
  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        name: COMMAND_NAME,
        description: 'Open a pane that follows a subagent\'s thinking, text and tool calls live',
      });
    } catch {
      // The band still works without the command.
    }

    try {
      await refreshAgents($);
      if (knownAgents.some((agent) => isActiveStatus(agent.status))) {
        ensurePolling($);
      }
    } catch {
      // The next spawn starts polling.
    }

    return next(event);
  });

  on('session.end', async (_$, event, next) => {
    stopPolling();
    redrawTimer?.cancel();
    redrawTimer = undefined;

    if (event.reason === 'clear') {
      traces.clear();
      finishedAtMs.clear();
      knownAgents = [];
      selectedAgentId = '';
    }

    return next(event);
  });

  on('agent.spawn', async ($, event, next) => {
    const started = await next(event);
    try {
      if ('agentId' in started && started.agentId !== undefined) {
        ensureTrace(started.agentId, event.prompt, true);
        ensurePolling($);
        void refreshAgents($).catch(() => undefined);
      }
    } catch {
      // Watching must never stand in the way of the spawn.
    }

    return started;
  });

  on('turn.start', async ($, event, next) => {
    if (event.agentId !== undefined) {
      // No spawn was seen for an agent whose trace starts here: it began before this module loaded.
      ensureTrace(event.agentId, '', false);
      ensurePolling($);
      scheduleRedraw($);
    }

    return next(event);
  });

  on('turn.step', async function* ($, event, next) {
    const agentId = event.agentId;
    if (agentId === undefined) {
      return yield* next(event);
    }

    const stream = next(event);
    for await (const chunk of stream) {
      try {
        recordChunk($, agentId, event.turnId, event.index, chunk);
      } catch {
        // Watching must never cost the stream a chunk.
      }

      yield chunk;
    }

    return await stream.result;
  });

  on('tool.call', async ($, event, next) => {
    const agentId = event.agentId;
    const toolUseId = event.tool_use_id;
    if (agentId === undefined || toolUseId === undefined) {
      return next(event);
    }

    try {
      recordToolState($, agentId, toolUseId, 'running');
    } catch {
      // Watching must never stand in the way of the call.
    }

    const ran = await next(event);
    try {
      const isFailed = ('deny' in ran && ran.deny !== undefined) || ran.isError === true;
      recordToolState($, agentId, toolUseId, (isFailed ? 'error' : 'done'));
    } catch {
      // As above: the result goes back whatever the trace makes of it.
    }

    return ran;
  });

  on('turn.complete', async ($, event, next) => {
    if (event.agentId !== undefined) {
      void refreshAgents($).catch(() => undefined);
    }

    return next(event);
  });

  on('command.run', { command: COMMAND_NAME }, async ($) => {
    await refreshAgents($);
    const shownAgent = resolveShownAgent();
    if (shownAgent === undefined) {
      return { text: 'このセッションではまだサブエージェントが動いていません。' };
    }

    await openPaneFor($, shownAgent.id);

    const agentLabel = `${agentName(shownAgent)}: ${shownAgent.description}`;

    return { text: `サブエージェントのペインを開きました（${agentLabel}）。` };
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, event, next) => {
    if (event.surface !== 'vscode' || event.props.hasSurvey) {
      return next(event);
    }

    const band = drawBand($, $.ui.resolve(event), await $.clock.now());

    return band ?? next(event);
  });

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, event) => {
    return drawPane($, $.ui.resolve(event), await $.clock.now());
  });
};
