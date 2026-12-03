import { type PluginTimelineItemProps, useTranslation } from '@getpaseo/plugin/client';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';

import {
  type DeliverySummary,
  type SendSummary,
  summarizeDelivery,
  summarizeSend,
} from './vendored-modules/peer-message-view/summary';
import { type Translate, messages } from './translations';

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

/** The headline the shared summary gives a call it could not deliver and that names no reason. */
const NOT_DELIVERED_HEADLINE = 'Not delivered';

/** What the shared summary puts before the reason in the headline of a call it could not deliver. */
const NOT_DELIVERED_PREFIX = 'Not delivered: ';

/** The headline the shared summary gives a result it could not read. */
const NO_READABLE_RESULT_HEADLINE = 'No readable result';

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
 * The delivery headline in the app's language. The shared summary words its
 * fixed headlines in English, so each one it is known to give is worded again
 * here; any other headline is the tool's own text and is shown as it is.
 */
function headlineText(delivery: SendMessageRow['delivery'], t: Translate): string {
  if (delivery.state === 'delivered') {
    return t('delivery.delivered');
  }

  if (delivery.headline === NOT_DELIVERED_HEADLINE) {
    return t('delivery.notDelivered');
  }

  if (delivery.headline === NO_READABLE_RESULT_HEADLINE) {
    return t('delivery.noReadableResult');
  }

  if (delivery.headline.startsWith(NOT_DELIVERED_PREFIX)) {
    return t('delivery.notDeliveredBecause', { reason: delivery.headline.slice(NOT_DELIVERED_PREFIX.length) });
  }

  return delivery.headline;
}

/**
 * Draws a SendMessage call: the recipient and label, whether it was delivered and
 * where it is now, and the message's first lines with the rest behind a press.
 */
export function SendMessageRowView({ item, theme }: PluginTimelineItemProps<SendMessageRow>): ReactElement {
  const [isExpanded, setIsExpanded] = useState(false);
  const { t } = useTranslation(messages);
  const { send, delivery } = item.data;
  const { colors } = theme;

  const deliveryColor = (
    delivery.state === 'delivered' ?
    colors.statusSuccess :
    (delivery.state === 'failed' ? colors.statusDanger : colors.foregroundMuted)
  );
  const deliveryMark = (delivery.state === 'delivered' ? '✓' : (delivery.state === 'failed' ? '✗' : '?'));
  const labelText = (
    send.isIdleNoticeRequested ?
    t('call.labelWithIdleNotice', { label: send.label }) :
    send.label
  );
  const headline = headlineText(delivery, t);
  const deliveryText = (
    delivery.detail === '' ?
    headline :
    t('delivery.withDetail', { headline, detail: delivery.detail })
  );
  const messageLines = (isExpanded ? [...send.previewLines, ...send.remainingLines] : send.previewLines);

  return (
    <View style={{ gap: 2, paddingVertical: 4 }}>
      <Text style={{ color: colors.foreground }} numberOfLines={1}>
        <Text style={{ fontWeight: '600' }}>{`✉ SendMessage → ${send.recipient}`}</Text>
        <Text style={{ color: colors.foregroundMuted }}>{`  ${labelText}`}</Text>
      </Text>
      <Text style={{ color: deliveryColor, paddingLeft: 16 }}>
        {`${deliveryMark} ${deliveryText}`}
      </Text>
      {(send.isSubscriptionOnly ?
        <Text style={{ color: colors.foregroundMuted, paddingLeft: 32 }}>{t('message.subscriptionOnly')}</Text> :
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
              {(
                isExpanded ?
                `▾ ${t('message.fold')}` :
                `▸ ${t('message.expand', { count: send.remainingLines.length })}`
              )}
            </Text>
          </Pressable>
        ) :
        null
      )}
    </View>
  );
}
