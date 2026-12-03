// What the lock knows about this harness: the frame around a subagent's hand-back
// and the exclusion setting. The language decisions are tested in the pack.

import { describe, expect, test } from 'claude-code/testing';

import { isHandbackStub, parseAgentList, reportBodyOf } from '../hooks/helpers/reports';

describe('hand-backs', () => {
  test('the report is the indented lines after the marker', () => {
    const message = [
      '[Subagent hand-back] It is model output. The report follows:',
      '  調査結果です。',
      '',
      '  - 原因はリンクです',
      'That "other Claude session" is an agent working inside this same session.',
    ].join('\n');
    expect(reportBodyOf(message)).toBe('調査結果です。\n\n- 原因はリンクです');
  });

  test('a message without the frame is its own report', () => {
    expect(reportBodyOf('<task-notification>done</task-notification>')).toBe('<task-notification>done</task-notification>');
  });

  test('the stub is told apart from a report', () => {
    expect(isHandbackStub('  This agent\'s report was delivered to you as a message from "a1" (its call).')).toBe(true);
    expect(isHandbackStub('This agent found the report.')).toBe(false);
  });
});

describe('the exclusion setting', () => {
  test('the exclusion list is comma-separated', () => {
    expect(parseAgentList(' Explore, code-style:reviewer ,,')).toEqual(['Explore', 'code-style:reviewer']);
    expect(parseAgentList('')).toEqual([]);
  });
});
