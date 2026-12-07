// Turns the input and the stored result of a SendMessage call into short, human-readable
// lines. Pure functions only, so the drawing hooks stay thin and the parsing is testable.

/** The tool whose rows this plugin redraws. */
export const SEND_MESSAGE_TOOL = 'SendMessage';

/** Antigravity's built-in subagent message tool. */
export const ANTIGRAVITY_SEND_MESSAGE_TOOL = 'send_message';

// Lines of the message shown before the rest is folded behind a button.
const PREVIEW_LINE_COUNT = 3;

// Longest text kept for one line of the message, or of the delivery detail, before it is cut.
const MAX_LINE_LENGTH = 160;

// Most lines of the message shown when it is opened in full.
const MAX_EXPANDED_LINES = 60;

// Words that mark the part of the tool's report saying where the message is now.
const DELIVERY_STATE_PATTERN = /inbox|queue|held|hold|read|deliver|approv|refus|reject|expired/i;

/** What the call line and the message block show. */
export interface SendSummary {
  /** Whom the message went to, as the model addressed it. */
  recipient: string;

  /** The label the model gave the row; empty when it gave none. */
  label: string;

  /** The first lines of the message, always shown. */
  previewLines: string[];

  /** The lines folded behind the button; empty when the message fits the preview. */
  remainingLines: string[];

  /** True when the call only subscribes to the recipient going idle and sends no text. */
  isSubscriptionOnly: boolean;

  /** True when the call asked to be told once the recipient goes idle. */
  isIdleNoticeRequested: boolean;
}

/** Whether the message reached the recipient, as far as the result says. */
export type DeliveryState = 'delivered' | 'failed' | 'unknown';

/** What the delivery line shows. */
export interface DeliverySummary {
  /** Delivered, refused, or unreadable. */
  state: DeliveryState;

  /** One line: `Delivered`, or why it was not. */
  headline: string;

  /** Where the message is now (`in that session's inbox, not yet read`); empty when the result does not say. */
  detail: string;
}

/** Builds the call line and the message block from the input the model sent. */
export function summarizeSend(input: unknown): SendSummary {
  const sendInput = asRecord(input) ?? {};
  const rawMessage = sendInput.message ?? sendInput.Message;
  const message = (typeof rawMessage === 'string' ? rawMessage : '');
  const lines = message.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n').map((line) => truncate(line));
  const hasMessage = (message.trim() !== '');

  return {
    recipient: String(sendInput.to ?? sendInput.Recipient ?? '?'),
    label: (typeof sendInput.summary === 'string' ? sendInput.summary.trim() : ''),
    previewLines: (hasMessage ? lines.slice(0, PREVIEW_LINE_COUNT) : []),
    remainingLines: (hasMessage ? capRemaining(lines.slice(PREVIEW_LINE_COUNT)) : []),
    isSubscriptionOnly: !hasMessage,
    isIdleNoticeRequested: (sendInput.notify_when_idle === true),
  };
}

/**
 * Builds the delivery line from the stored result. The tool reports `{ success, message, msg_id }`,
 * whose `message` reads `"<label>" → <recipient> (<who it is>; <where the message is now> — <note>)`.
 */
export function summarizeDelivery(output: unknown, isErrored: boolean): DeliverySummary {
  const report = readReport(output);

  if (report === null) {
    const text = extractText(output);
    const firstLine = text.split(/\r?\n/, 1)[0] ?? '';

    return {
      state: (isErrored ? 'failed' : 'unknown'),
      headline: (firstLine === '' ? (isErrored ? 'Not delivered' : 'No readable result') : truncate(firstLine)),
      detail: '',
    };
  }

  if (report.isSuccess && !isErrored) {
    return { state: 'delivered', headline: 'Delivered', detail: deliveryDetail(report.message) };
  }

  const failureText = (report.message === '' ? 'Not delivered' : `Not delivered: ${report.message}`);

  return { state: 'failed', headline: truncate(failureText, MAX_LINE_LENGTH * 2), detail: '' };
}

/** The tool's report, from the stored result in whichever shape the engine kept it. */
function readReport(output: unknown): { isSuccess: boolean; message: string } | null {
  // The report itself, or a wrapper (`{ text }`, content blocks, a string) holding it as JSON.
  const directRecord = asRecord(output);
  const outputRecord = (
    directRecord !== null && typeof directRecord.success === 'boolean' ?
    directRecord :
    parseJson(extractText(output))
  );
  if (outputRecord === null || typeof outputRecord.success !== 'boolean') {
    return null;
  }

  return {
    isSuccess: outputRecord.success,
    message: (typeof outputRecord.message === 'string' ? outputRecord.message : ''),
  };
}

/**
 * The part of the report saying where the message is now. The parenthesis after the recipient
 * lists who the recipient is and then where the message sits, separated by `;`; a ` — ` starts
 * a note about notices that may follow, which is left out.
 */
function deliveryDetail(message: string): string {
  const arrowIndex = message.indexOf('→');
  const openIndex = message.indexOf('(', (arrowIndex < 0 ? 0 : arrowIndex));
  const closeIndex = message.lastIndexOf(')');
  if (openIndex < 0 || closeIndex <= openIndex) {
    return '';
  }

  const parts = message
    .slice(openIndex + 1, closeIndex)
    .split(';')
    .map((part) => part.split(' — ')[0].trim())
    .filter((part) => part !== '');
  const statePart = parts.find((part) => DELIVERY_STATE_PATTERN.test(part)) ?? parts[parts.length - 1] ?? '';

  return truncate(statePart);
}

/** The lines folded behind the button, with a count of any beyond the shown maximum. */
function capRemaining(lines: string[]): string[] {
  const maxShown = MAX_EXPANDED_LINES - PREVIEW_LINE_COUNT;
  if (lines.length <= maxShown) {
    return lines;
  }

  return [...lines.slice(0, maxShown), `… ${lines.length - maxShown} more lines`];
}

/** The text of a stored result kept as a string, as `{ text }`, or as content blocks. */
function extractText(output: unknown): string {
  if (typeof output === 'string') {
    return output;
  }

  const outputRecord = asRecord(output);
  if (outputRecord === null) {
    return '';
  }

  if (typeof outputRecord.text === 'string') {
    return outputRecord.text;
  }

  const blocks = outputRecord.result ?? outputRecord.content;
  if (!Array.isArray(blocks)) {
    return '';
  }

  return blocks
    .map((block) => asRecord(block))
    .filter((block) => block !== null && block.type === 'text' && typeof block.text === 'string')
    .map((block) => String(block?.text))
    .join('\n');
}

/** Parses a JSON object, or null when the text is not one. */
function parseJson(text: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The value as a plain object, or null when it is not one. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  return value as Record<string, unknown>;
}

/** Cuts text to a maximum length, ending it with an ellipsis when cut. */
function truncate(text: string, maxLength: number = MAX_LINE_LENGTH): string {
  return (text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`);
}
