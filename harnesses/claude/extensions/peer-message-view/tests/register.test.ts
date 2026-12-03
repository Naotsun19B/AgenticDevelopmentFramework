// The rows as each surface draws them: a SendMessage row gets the summary, any other row is
// left to the engine.

import type { RenderElement } from 'claude-code';
import { describe, expect, test } from 'claude-code/testing';

/** A finished SendMessage row's props. */
const SEND_PROPS = {
  tool_use_id: 'toolu_1',
  tool: 'SendMessage',
  input: { to: 'alice', summary: 'ビルド開始を返信', message: 'ビルドを開始しました。\n2\n3\n4' },
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
  output: { success: true, message: '"x" → alice (another Claude session on this machine; in that session\'s inbox, not yet read)' },
};

/** Every piece of text in a drawn tree, joined. */
function textOf(element: unknown): string {
  if (typeof element === 'string' || typeof element === 'number') {
    return String(element);
  }

  if (Array.isArray(element)) {
    return element.map(textOf).join('');
  }

  if (element === null || typeof element !== 'object') {
    return '';
  }

  const node = element as { children?: unknown; props?: { label?: unknown; children?: unknown } };
  const label = (typeof node.props?.label === 'string' ? node.props.label : '');

  return label + textOf(node.children) + textOf(node.props?.children);
}

/** Draws a ToolUse row on a surface through the engine, with the plugin's hooks above it. */
async function drawRow($: { ui: { render: (input: never) => Promise<RenderElement> } }, surface: string, props: object) {
  return $.ui.render({ surface, component: 'ToolUse', requestId: 'toolu_1', props } as never);
}

describe('SendMessage rows', () => {
  for (const surface of ['desktop', 'vscode'] as const) {
    test(`${surface}: the row shows recipient, delivery and the message`, async ($) => {
      const text = textOf(await drawRow($, surface, SEND_PROPS));

      expect(text).toContain('SendMessage → alice');
      expect(text).toContain('ビルド開始を返信');
      expect(text).toContain('Delivered');
      expect(text).toContain('in that session\'s inbox, not yet read');
      expect(text).toContain('ビルドを開始しました。');
      expect(text).toContain('Full message (1 more lines)');
    });
  }

  test('terminal: the call row leaves the delivery to the result row', async ($) => {
    const text = textOf(await drawRow($, 'terminal', SEND_PROPS));

    expect(text).toContain('SendMessage → alice');
    expect(text).not.toContain('Delivered');
  });

  test('a running send says so', async ($) => {
    const text = textOf(await drawRow($, 'desktop', { ...SEND_PROPS, isRunning: true, output: undefined }));

    expect(text).toContain('sending…');
  });
});
