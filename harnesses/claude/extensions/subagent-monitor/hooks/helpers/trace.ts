// What subagent-monitor knows of one subagent's run, kept as plain data: the prompt it was given and
// the blocks of its responses (thinking, visible text, tool calls) in the order they streamed.
// Nothing here touches `$`; register.tsx feeds the stream and the transcript in and draws the result.

import type { AgentStatus, SessionMessage, TurnStepChunk } from 'claude-code';

/** The longest stretch of one block kept; a longer one is cut with a mark. */
export const MAX_ENTRY_CHARS = 12_000;

/** How many blocks one agent's trace keeps; the oldest go first. */
export const MAX_ENTRIES = 400;

/** The mark that ends a block cut at MAX_ENTRY_CHARS. */
export const CUT_MARK = '\n…(省略)';

/** The argument keys a tool call is summarized by, most telling first. */
const SUMMARY_KEYS = [
  'description',
  'command',
  'file_path',
  'path',
  'pattern',
  'query',
  'url',
  'skill',
  'subject',
  'prompt',
] as const;

/** How long a tool call's summary may run, in characters. */
const SUMMARY_MAX_CHARS = 120;

/** What one block of a response holds. */
export type TraceEntryKind = 'thinking' | 'text' | 'tool';

/** Where a tool call stands: its arguments still streaming, running, or finished. */
export type ToolState = 'writing' | 'running' | 'done' | 'error';

/** One block of a subagent's response. */
export interface TraceEntry {
  /** Which block this is: the turn, the step and the block index, or a history row's position. */
  key: string;

  /** What the block holds. */
  kind: TraceEntryKind;

  /** The thinking or visible text so far; for a tool call, its arguments' JSON so far. */
  text: string;

  /** The tool's name, on a tool call. */
  toolName?: string;

  /** The call's tool_use_id, on a tool call. */
  toolUseId?: string;

  /** Where the call stands, on a tool call. */
  toolState?: ToolState;
}

/** Everything known of one subagent's run. */
export interface AgentTrace {
  /** The task the subagent was given; empty until a spawn, a turn start or the transcript tells it. */
  prompt: string;

  /** The response blocks in the order they streamed. */
  entries: TraceEntry[];

  /** Whether the trace began after the run did, so the transcript holds blocks it is missing. */
  needsBackfill: boolean;
}

/** What the transcript gives back for a run: its prompt and the blocks it kept. */
export interface TranscriptBlocks {
  /** The run's first user text: the task it was given. */
  prompt: string;

  /** The text and tool-call blocks, oldest first. */
  entries: TraceEntry[];
}

/** Starts a trace; `isFromStart` is false when it begins partway through a run. */
export function createTrace(prompt: string, isFromStart: boolean): AgentTrace {
  return { prompt, entries: [], needsBackfill: !isFromStart };
}

/** Appends text to a block, cutting it once at MAX_ENTRY_CHARS. */
function appendText(entry: TraceEntry, text: string): void {
  if (entry.text.length >= MAX_ENTRY_CHARS) {
    return;
  }

  const joined = entry.text + text;
  entry.text = (joined.length > MAX_ENTRY_CHARS ? joined.slice(0, MAX_ENTRY_CHARS) + CUT_MARK : joined);
}

/** Drops the oldest blocks past MAX_ENTRIES. */
function trimEntries(trace: AgentTrace): void {
  if (trace.entries.length > MAX_ENTRIES) {
    trace.entries.splice(0, trace.entries.length - MAX_ENTRIES);
  }
}

/** Finds a block by key, searching from the newest, since a chunk nearly always extends one of the last. */
function findEntry(trace: AgentTrace, key: string): TraceEntry | undefined {
  for (let index = trace.entries.length - 1; index >= 0; index -= 1) {
    const entry = trace.entries[index];
    if (entry?.key === key) {
      return entry;
    }
  }

  return undefined;
}

/** Finds a block by key, adding an empty one built by `create` when there is none. */
function findOrAddEntry(trace: AgentTrace, key: string, create: () => TraceEntry): TraceEntry {
  const existing = findEntry(trace, key);
  if (existing !== undefined) {
    return existing;
  }

  const created = create();
  trace.entries.push(created);
  trimEntries(trace);

  return created;
}

/**
 * Folds one streamed chunk of a step into the trace. Answers whether anything a drawing shows changed.
 * The `stop` chunk ends the step: its tool calls are written whole and start running.
 */
export function applyChunk(trace: AgentTrace, turnId: string, stepIndex: number, chunk: TurnStepChunk): boolean {
  const stepKey = `${turnId}:${stepIndex}`;

  switch (chunk.kind) {
    case 'thinking':
    case 'text': {
      const key = `${stepKey}:${chunk.index}`;
      const entry = findOrAddEntry(trace, key, () => ({ key, kind: chunk.kind, text: '' }));
      appendText(entry, chunk.text);

      return true;
    }
    case 'tool': {
      const key = `${stepKey}:${chunk.index}`;
      findOrAddEntry(trace, key, () => ({
        key,
        kind: 'tool',
        text: '',
        toolName: chunk.name,
        toolUseId: chunk.id,
        toolState: 'writing',
      }));

      return true;
    }
    case 'input': {
      const entry = findEntry(trace, `${stepKey}:${chunk.index}`);
      if (entry === undefined) {
        return false;
      }

      appendText(entry, chunk.json);

      return true;
    }
    case 'stop': {
      let hasChanged = false;
      for (const entry of trace.entries) {
        if (entry.key.startsWith(`${stepKey}:`) && entry.toolState === 'writing') {
          entry.toolState = 'running';
          hasChanged = true;
        }
      }

      return hasChanged;
    }
    default: {
      return false;
    }
  }
}

/** Marks a tool call as running or finished. Answers whether the call was in the trace. */
export function setToolState(trace: AgentTrace, toolUseId: string, toolState: ToolState): boolean {
  for (let index = trace.entries.length - 1; index >= 0; index -= 1) {
    const entry = trace.entries[index];
    if (entry?.toolUseId === toolUseId) {
      entry.toolState = toolState;

      return true;
    }
  }

  return false;
}

/** Makes one line of at most SUMMARY_MAX_CHARS from a value's text. */
function toSummaryLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();

  return (line.length > SUMMARY_MAX_CHARS ? `${line.slice(0, SUMMARY_MAX_CHARS - 1)}…` : line);
}

/** Summarizes a tool call's parsed arguments in one line: the first telling argument there is. */
export function summarizeToolArguments(toolArguments: Readonly<Record<string, unknown>>): string {
  for (const key of SUMMARY_KEYS) {
    const value = toolArguments[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return toSummaryLine(value);
    }
  }

  return '';
}

/**
 * Summarizes a tool call's arguments' JSON in one line, as summarizeToolArguments does. The JSON may
 * still be streaming, so an unparsable text is read for its first complete string argument instead.
 */
export function summarizeToolInput(json: string): string {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed !== null && typeof parsed === 'object') {
      return summarizeToolArguments(parsed as Record<string, unknown>);
    }
  } catch {
    // Still streaming: fall through to the partial read.
  }

  for (const key of SUMMARY_KEYS) {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(json);
    if (match?.[1] !== undefined) {
      return toSummaryLine(match[1].replace(/\\n/g, ' ').replace(/\\(.)/g, '$1'));
    }
  }

  return '';
}

/**
 * Builds the blocks of a run from what the transcript holds, for a trace that began late or was lost
 * to a reload. The transcript keeps no thinking, so only text and tool calls come back. The first
 * user row is the prompt.
 */
export function entriesFromMessages(messages: readonly SessionMessage[]): TranscriptBlocks {
  const entries: TraceEntry[] = [];
  let prompt = '';

  messages.forEach((message, messageIndex) => {
    if (message.role === 'user') {
      if (prompt === '' && message.text !== '') {
        prompt = message.text;
      }

      return;
    }

    if (message.text !== '') {
      entries.push({ key: `history:${messageIndex}:text`, kind: 'text', text: message.text });
    }

    message.toolUses.forEach((toolUse, toolIndex) => {
      let toolState: ToolState = 'running';
      if (toolUse.isError === true) {
        toolState = 'error';
      } else if (toolUse.text !== undefined) {
        toolState = 'done';
      }

      entries.push({
        key: `history:${messageIndex}:tool:${toolIndex}`,
        kind: 'tool',
        text: JSON.stringify(toolUse.input),
        toolName: toolUse.tool,
        toolUseId: toolUse.tool_use_id,
        toolState,
      });
    });
  });

  return { prompt, entries: entries.slice(-MAX_ENTRIES) };
}

/**
 * Puts the transcript's blocks ahead of the live ones, leaving out tool calls the live trace already
 * holds. The live text of a step in flight may repeat once at the seam; that is accepted.
 */
export function mergeBackfill(trace: AgentTrace, transcript: Readonly<TranscriptBlocks>): void {
  const liveToolIds = new Set(trace.entries.map((entry) => entry.toolUseId).filter((id) => id !== undefined));
  const earlierEntries = transcript.entries.filter(
    (entry) => entry.toolUseId === undefined || !liveToolIds.has(entry.toolUseId),
  );

  trace.entries = [...earlierEntries, ...trace.entries];
  trimEntries(trace);

  if (trace.prompt === '') {
    trace.prompt = transcript.prompt;
  }

  trace.needsBackfill = false;
}

/** Says in a few words what the subagent is doing now, from its newest block. */
export function describeActivity(trace: AgentTrace | undefined): string {
  const latest = trace?.entries.at(-1);
  if (latest === undefined) {
    return '';
  }

  switch (latest.kind) {
    case 'thinking': {
      return '思考中…';
    }
    case 'text': {
      return '回答を書いています…';
    }
    default: {
      const toolName = latest.toolName ?? 'tool';
      const summary = summarizeToolInput(latest.text);

      return (summary === '' ? toolName : `${toolName}: ${summary}`);
    }
  }
}

/** Whether an agent in this status is still at work, so the band lists it. */
export function isActiveStatus(status: AgentStatus): boolean {
  return (status === 'running' || status === 'pending' || status === 'waiting');
}

/** The status in the words the band and the pane show. */
export function statusLabel(status: AgentStatus): string {
  switch (status) {
    case 'pending': {
      return '開始待ち';
    }
    case 'running': {
      return '実行中';
    }
    case 'waiting': {
      return '応答待ち';
    }
    case 'idle': {
      return '待機';
    }
    case 'completed': {
      return '完了';
    }
    case 'failed': {
      return '失敗';
    }
    case 'killed': {
      return '停止';
    }
    default: {
      return String(status);
    }
  }
}

/** A short elapsed time: `42s`, `3m04s`, `1h02m`. */
export function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h${String(minutes).padStart(2, '0')}m`;
  }

  if (minutes > 0) {
    return `${minutes}m${String(seconds).padStart(2, '0')}s`;
  }

  return `${seconds}s`;
}

/** A short token count: `850`, `12.3k`, `1.2M`. */
export function formatTokens(tokenCount: number): string {
  if (tokenCount >= 1_000_000) {
    return `${(tokenCount / 1_000_000).toFixed(1)}M`;
  }

  if (tokenCount >= 1000) {
    return `${(tokenCount / 1000).toFixed(1)}k`;
  }

  return String(tokenCount);
}

/** What tailLines answers: the kept lines and how many were left out ahead of them. */
export interface TailedText {
  /** The last lines, joined. */
  text: string;

  /** How many lines were left out ahead of them. */
  hiddenLineCount: number;
}

/** The last `count` lines of a text, saying how many were left out. */
export function tailLines(text: string, count: number): TailedText {
  const lines = text.trimEnd().split('\n');
  if (lines.length <= count) {
    return { text: lines.join('\n'), hiddenLineCount: 0 };
  }

  return { text: lines.slice(-count).join('\n'), hiddenLineCount: lines.length - count };
}
