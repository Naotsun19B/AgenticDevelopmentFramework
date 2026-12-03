// The trace helpers: folding streamed chunks, summarizing tool calls, rebuilding from the transcript.

import type { SessionMessage, TurnStepChunk } from 'claude-code';
import { describe, expect, test } from 'claude-code/testing';

import {
  applyChunk,
  createTrace,
  CUT_MARK,
  describeActivity,
  entriesFromMessages,
  formatElapsed,
  formatTokens,
  MAX_ENTRY_CHARS,
  mergeBackfill,
  setToolState,
  summarizeToolInput,
  tailLines,
} from '../hooks/helpers/trace';

/** Builds a chunk as the stream carries it; `ref` is the engine's and never read here. */
function chunkOf(fields: object): TurnStepChunk {
  return { ref: 0, ...fields } as TurnStepChunk;
}

describe('applyChunk', () => {
  test('thinking, text and a tool call fold into blocks in streamed order', () => {
    const trace = createTrace('task', true);

    applyChunk(trace, 't1', 0, chunkOf({ kind: 'thinking', index: 0, text: 'Let me ' }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'thinking', index: 0, text: 'look.' }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'text', index: 1, text: 'Reading.' }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'tool', index: 2, id: 'toolu_1', name: 'Read' }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'input', index: 2, json: '{"file_path":' }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'input', index: 2, json: '"a.ts"}' }));

    expect(trace.entries.map((entry) => entry.kind)).toEqual(['thinking', 'text', 'tool']);
    expect(trace.entries[0]?.text).toBe('Let me look.');
    expect(trace.entries[2]?.text).toBe('{"file_path":"a.ts"}');
    expect(trace.entries[2]?.toolState).toBe('writing');
  });

  test('the stop chunk starts the step\'s tool calls running, and only that step\'s', () => {
    const trace = createTrace('task', true);
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'tool', index: 0, id: 'toolu_1', name: 'Read' }));
    applyChunk(trace, 't1', 1, chunkOf({ kind: 'tool', index: 0, id: 'toolu_2', name: 'Grep' }));

    expect(applyChunk(trace, 't1', 0, chunkOf({ kind: 'stop', stopReason: 'tool_use', usage: null }))).toBe(true);
    expect(trace.entries[0]?.toolState).toBe('running');
    expect(trace.entries[1]?.toolState).toBe('writing');
  });

  test('a block past the size limit is cut once with a mark', () => {
    const trace = createTrace('task', true);
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'text', index: 0, text: 'x'.repeat(MAX_ENTRY_CHARS + 10) }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'text', index: 0, text: 'more' }));

    expect(trace.entries[0]?.text.endsWith(CUT_MARK)).toBe(true);
    expect(trace.entries[0]?.text.length).toBe(MAX_ENTRY_CHARS + CUT_MARK.length);
  });

  test('a finished call is marked by its tool_use_id', () => {
    const trace = createTrace('task', true);
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'tool', index: 0, id: 'toolu_1', name: 'Bash' }));

    expect(setToolState(trace, 'toolu_1', 'error')).toBe(true);
    expect(setToolState(trace, 'toolu_missing', 'done')).toBe(false);
    expect(trace.entries[0]?.toolState).toBe('error');
  });
});

describe('summarizeToolInput', () => {
  test('a whole call names its most telling argument', () => {
    expect(summarizeToolInput('{"pattern":"foo","path":"src"}')).toBe('src');
    expect(summarizeToolInput('{"command":"ls -la","description":"List files"}')).toBe('List files');
  });

  test('a call still streaming is read for its first complete argument', () => {
    expect(summarizeToolInput('{"file_path":"C:\\\\a\\\\b.ts","off')).toBe('C:\\a\\b.ts');
    expect(summarizeToolInput('{"file_pa')).toBe('');
  });

  test('a long argument is cut to one line', () => {
    const summary = summarizeToolInput(JSON.stringify({ command: `echo ${'y'.repeat(300)}\nnext` }));

    expect(summary.length).toBe(120);
    expect(summary.endsWith('…')).toBe(true);
  });
});

describe('the transcript backfill', () => {
  const messages: SessionMessage[] = [
    { role: 'user', text: 'Find the bug', toolUses: [] },
    {
      role: 'assistant',
      text: 'Looking.',
      toolUses: [
        { tool_use_id: 'toolu_1', tool: 'Read', input: { file_path: 'a.ts' }, text: 'ok' },
        { tool_use_id: 'toolu_2', tool: 'Bash', input: { command: 'false' }, text: 'exit 1', isError: true },
      ],
    },
  ];

  test('text and tool calls come back, the first user row as the prompt', () => {
    const transcript = entriesFromMessages(messages);

    expect(transcript.prompt).toBe('Find the bug');
    expect(transcript.entries.map((entry) => entry.kind)).toEqual(['text', 'tool', 'tool']);
    expect(transcript.entries[1]?.toolState).toBe('done');
    expect(transcript.entries[2]?.toolState).toBe('error');
  });

  test('a merge puts history first and keeps the live copy of a call', () => {
    const trace = createTrace('', false);
    applyChunk(trace, 't9', 0, chunkOf({ kind: 'tool', index: 0, id: 'toolu_2', name: 'Bash' }));

    mergeBackfill(trace, entriesFromMessages(messages));

    expect(trace.prompt).toBe('Find the bug');
    expect(trace.needsBackfill).toBe(false);
    expect(trace.entries.map((entry) => entry.toolUseId ?? entry.kind)).toEqual(['text', 'toolu_1', 'toolu_2']);
    expect(trace.entries[2]?.key).toBe('t9:0:0');
  });
});

describe('the words drawn', () => {
  test('activity follows the newest block', () => {
    const trace = createTrace('task', true);
    expect(describeActivity(trace)).toBe('');

    applyChunk(trace, 't1', 0, chunkOf({ kind: 'thinking', index: 0, text: 'hm' }));
    expect(describeActivity(trace)).toBe('思考中…');

    applyChunk(trace, 't1', 0, chunkOf({ kind: 'tool', index: 1, id: 'toolu_1', name: 'Grep' }));
    applyChunk(trace, 't1', 0, chunkOf({ kind: 'input', index: 1, json: '{"pattern":"TODO"}' }));
    expect(describeActivity(trace)).toBe('Grep: TODO');
  });

  test('elapsed times and token counts are short', () => {
    expect(formatElapsed(42_400)).toBe('42s');
    expect(formatElapsed(184_000)).toBe('3m04s');
    expect(formatElapsed(3_720_000)).toBe('1h02m');
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(12_345)).toBe('12.3k');
    expect(formatTokens(1_250_000)).toBe('1.3M');
  });

  test('folded thinking keeps its last lines and counts the rest', () => {
    expect(tailLines('a\nb\nc\nd\ne\n', 2)).toEqual({ text: 'd\ne', hiddenLineCount: 3 });
    expect(tailLines('a\nb', 4)).toEqual({ text: 'a\nb', hiddenLineCount: 0 });
  });
});
