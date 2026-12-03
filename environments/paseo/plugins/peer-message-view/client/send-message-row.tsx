import type { PluginTimelineItemProps } from '@getpaseo/plugin/client';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';

import {
  type DeliverySummary,
  type SendSummary,
  summarizeDelivery,
  summarizeSend,
} from './vendored-modules/peer-message-view/summary';

/** The plugin row's kind and version, shared by the transformer and the renderer. */
export const SEND_MESSAGE_ROW_KIND = 'send-message';
export const SEND_MESSAGE_ROW_VERSION = 1;

/** What one SendMessage row carries: the call's summary and its delivery. */
export const sendMessageRowSchema = z.object({
  send: z.object({
    recipient: z.string(),
    label: z.string(),
    previewLines: z.array(z.string()),
    remainingLines: z.array(z.string()),
    isSubscriptionOnly: z.boolean(),
    isIdleNoticeRequested: z.boolean(),
  }),
  delivery: z.object({
    state: z.enum(['delivered', 'failed', 'unknown']),
    headline: z.string(),
    detail: z.string(),
  }),
});

/** The data of one SendMessage row. */
export type SendMessageRow = z.infer<typeof sendMessageRowSchema>;

/**
 * Summarizes a finished SendMessage call from its input and stored result. Paseo
 * keeps the tool's report `{ success, message }` under `output.output`; the
 * summary reads either that or the bare report.
 */
export function buildSendMessageRow(input: unknown, output: unknown, isFailed: boolean): SendMessageRow {
  const wrapped = (typeof output === 'object' && output !== null ? (output as { output?: unknown }).output : undefined);
  const send: SendSummary = summarizeSend(input);
  const delivery: DeliverySummary = summarizeDelivery(wrapped ?? output, isFailed);
  return { send, delivery };
}

/**
 * Draws a SendMessage call: the recipient and label, whether it was delivered and
 * where it is now, and the message's first lines with the rest behind a press.
 */
export function SendMessageRowView({ item, theme }: PluginTimelineItemProps<SendMessageRow>): ReactElement {
  const [isExpanded, setIsExpanded] = useState(false);
  const { send, delivery } = item.data;
  const { colors } = theme;

  const deliveryColor = (
    delivery.state === 'delivered' ?
    colors.statusSuccess :
    (delivery.state === 'failed' ? colors.statusDanger : colors.foregroundMuted)
  );
  const deliveryMark = (delivery.state === 'delivered' ? '✓' : (delivery.state === 'failed' ? '✗' : '?'));
  const idleNotice = (send.isIdleNoticeRequested ? ' · notify when idle' : '');
  const messageLines = (isExpanded ? [...send.previewLines, ...send.remainingLines] : send.previewLines);

  return (
    <View style={{ gap: 2, paddingVertical: 4 }}>
      <Text style={{ color: colors.foreground }} numberOfLines={1}>
        <Text style={{ fontWeight: '600' }}>{`✉ SendMessage → ${send.recipient}`}</Text>
        <Text style={{ color: colors.foregroundMuted }}>{`  ${send.label}${idleNotice}`}</Text>
      </Text>
      <Text style={{ color: deliveryColor, paddingLeft: 16 }}>
        {`${deliveryMark} ${delivery.headline}${(delivery.detail === '' ? '' : ` · ${delivery.detail}`)}`}
      </Text>
      {(send.isSubscriptionOnly ?
        <Text style={{ color: colors.foregroundMuted, paddingLeft: 32 }}>(no message: waits for the recipient to go idle)</Text> :
        null
      )}
      {messageLines.map((line, index) => (
        <Text key={index} selectable style={{ color: colors.foregroundMuted, paddingLeft: 32 }}>
          {(line === '' ? ' ' : line)}
        </Text>
      ))}
      {(send.remainingLines.length > 0 ?
        (
          <Pressable
            accessibilityRole="button"
            onPress={() => setIsExpanded((wasExpanded) => !wasExpanded)}
            style={{ paddingLeft: 32 }}
          >
            <Text style={{ color: colors.accent }}>
              {(isExpanded ? '▾ Fold message' : `▸ Full message (${send.remainingLines.length} more lines)`)}
            </Text>
          </Pressable>
        ) :
        null
      )}
    </View>
  );
}
