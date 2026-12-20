import type { PluginClientContext } from '@getpaseo/plugin/client';

import { IS_ANTIGRAVITY_ENABLED, IS_CLAUDE_ENABLED } from './client/features';

import {
  SEND_MESSAGE_ROW_KIND,
  SEND_MESSAGE_ROW_VERSION,
  SendMessageRowView,
  buildSendMessageRow,
  sendMessageRowSchema,
} from './client/send-message-row';
import { ANTIGRAVITY_SEND_MESSAGE_TOOL, SEND_MESSAGE_TOOL } from './client/vendored-modules/peer-message-view/summary';

/**
 * Replaces each finished SendMessage call in Claude's timeline with a row saying
 * whom it went to, whether it arrived and what it said; Paseo otherwise shows the
 * raw input and result. A call still running keeps Paseo's own row, since its
 * result is not known yet. Only the drawing changes: the agent's transcript is
 * untouched.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removeRenderer = client.addTimelineRenderer({
    kind: SEND_MESSAGE_ROW_KIND,
    version: SEND_MESSAGE_ROW_VERSION,
    schema: sendMessageRowSchema,
    Component: SendMessageRowView,
  });

  const removeTransformer = client.addTimelineTransformer({
    id: 'send-message',
    query: { itemType: 'tool_call' },
    transform({ item, phase }) {
      if (
        (!(IS_CLAUDE_ENABLED && item.name === SEND_MESSAGE_TOOL) &&
          !(IS_ANTIGRAVITY_ENABLED && item.name === ANTIGRAVITY_SEND_MESSAGE_TOOL)) ||
        phase !== 'complete' || item.status === 'running'
      ) {
        return undefined;
      }

      const detail = item.detail;
      const input = (detail.type === 'unknown' ? detail.input : undefined);
      const output = (detail.type === 'unknown' ? detail.output : undefined);
      if (input === undefined) {
        return undefined;
      }

      const row = buildSendMessageRow(input, output, item.status === 'failed');
      return {
        items: [{ type: 'plugin', kind: SEND_MESSAGE_ROW_KIND, version: SEND_MESSAGE_ROW_VERSION, data: row }],
      };
    },
  });

  return () => {
    void removeTransformer();
    void removeRenderer();
  };
}
