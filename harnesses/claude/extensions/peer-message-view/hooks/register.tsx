import { atom, memberOf, read, update } from 'claude-code';
import type { ElementTable, Register } from 'claude-code';

import { SEND_MESSAGE_TOOL, summarizeDelivery, summarizeSend } from './vendored-modules/peer-message-view/summary';
import type { DeliverySummary, SendSummary } from './vendored-modules/peer-message-view/summary';

// Redraws the transcript rows of SendMessage calls so a person following the session sees whom
// the message went to, what it said and whether it arrived, instead of the first characters of
// the raw input and result. Only the drawing changes; the model sends and reads exactly what it did.

// Per call: whether the person opened the full message.
const IS_EXPANDED = atom({ plugin: 'peer-message-view', key: 'isExpanded' } as const, false);

export const register: Register = (on) => {
  on('ui.render', { component: 'ToolUse' }, async ($, event, next) => {
    if (event.props.tool !== SEND_MESSAGE_TOOL) {
      return next(event);
    }

    const { Box, Text, Button } = $.ui.resolve(event);
    const sendSummary = summarizeSend(event.props.input);
    const isExpanded = await read($, memberOf(IS_EXPANDED, event));
    const onToggle = () => update($, memberOf(IS_EXPANDED, event), (value) => !value);
    const messageBlock = drawMessage({ Box, Text, Button }, sendSummary, isExpanded, onToggle);
    const callLine = drawCallLine(Text, sendSummary);

    // The terminal draws a standalone call's result in its own ToolResult row; the other
    // surfaces draw the result inside the call's row, so the delivery line goes here.
    if (event.surface === 'terminal') {
      return (
        <Box flexDirection="column">
          {callLine}
          {messageBlock}
        </Box>
      );
    }

    let deliveryLine: JSX.Element;
    if (event.props.isRunning) {
      deliveryLine = <Text dimColor>  sending…</Text>;
    } else if (event.props.isInterrupted) {
      deliveryLine = <Text color="yellow">  Interrupted</Text>;
    } else {
      deliveryLine = drawDelivery(Text, summarizeDelivery(event.props.output, event.props.isErrored));
    }

    return (
      <Box flexDirection="column">
        {callLine}
        {deliveryLine}
        {messageBlock}
      </Box>
    );
  });

  on('ui.render', { component: 'ToolResult' }, async ($, event, next) => {
    if (event.props.tool !== SEND_MESSAGE_TOOL || event.surface !== 'terminal') {
      return next(event);
    }

    const { Text } = $.ui.resolve(event);

    return drawDelivery(Text, summarizeDelivery(event.props.output, event.props.isErrored));
  });
};

/** The elements the message block is drawn with; every surface's table carries them. */
interface MessageElements {
  /** Column container. */
  Box: ElementOf<'Box'>;

  /** Styled text run. */
  Text: ElementOf<'Text'>;

  /** The full-text toggle. */
  Button: ElementOf<'Button'>;
}

/** The constructor of one element the surface table provides. */
type ElementOf<TName extends 'Box' | 'Text' | 'Button'> = ElementTable[TName];

/** `✉ SendMessage → recipient  label  · notify when idle` */
function drawCallLine(Text: ElementOf<'Text'>, sendSummary: SendSummary): JSX.Element {
  return (
    <Text>
      <Text color="magenta" bold>✉ SendMessage → {sendSummary.recipient}</Text>
      {(sendSummary.label === '' ? '' : `  ${sendSummary.label}`)}
      {(sendSummary.isIdleNoticeRequested ? <Text dimColor>  · notify when idle</Text> : '')}
    </Text>
  );
}

/** `✓ Delivered · in that session's inbox, not yet read`, or why it was not. */
function drawDelivery(Text: ElementOf<'Text'>, deliverySummary: DeliverySummary): JSX.Element {
  const isDelivered = (deliverySummary.state === 'delivered');
  const isFailed = (deliverySummary.state === 'failed');
  const marker = (isDelivered ? '✓' : (isFailed ? '✗' : '?'));
  const color = (isDelivered ? 'green' : (isFailed ? 'red' : 'yellow'));

  return (
    <Text>
      <Text color={color}>  {marker} {deliverySummary.headline}</Text>
      {(deliverySummary.detail === '' ? '' : <Text dimColor>  · {deliverySummary.detail}</Text>)}
    </Text>
  );
}

/** The first lines of the message, and the rest behind a toggle when there is more. */
function drawMessage(
  elements: MessageElements,
  sendSummary: SendSummary,
  isExpanded: boolean,
  onToggle: () => unknown,
): JSX.Element {
  const { Box, Text, Button } = elements;
  if (sendSummary.isSubscriptionOnly) {
    return <Text dimColor>    (no message: asks to be told when the recipient goes idle)</Text>;
  }

  const remainingCount = sendSummary.remainingLines.length;
  const toggleLabel = (isExpanded ? '▾ Hide full message' : `▸ Full message (${remainingCount} more lines)`);

  return (
    <Box flexDirection="column">
      {sendSummary.previewLines.map((line) => <Text>    {line}</Text>)}
      {isExpanded && sendSummary.remainingLines.map((line) => <Text>    {line}</Text>)}
      {remainingCount > 0 && (
        <Box>
          <Text>    </Text>
          <Button key="message" plain label={toggleLabel} onPress={onToggle} />
        </Box>
      )}
    </Box>
  );
}
