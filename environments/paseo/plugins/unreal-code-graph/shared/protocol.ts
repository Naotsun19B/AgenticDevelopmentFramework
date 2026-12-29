/** JSON record received from an untrusted frame or process. */
export type Fields = Record<string, unknown>;

/** Reject arrays, null and primitives on both sides of the bridge. */
export function record(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid');
  }
  return value as Fields;
}

const OPERATIONS = new Set(['init', 'search', 'neighbors', 'preview', 'pair', 'reference', 'clear', 'check', 'activity']);

/** Preserve correlation while stripping transport fields the frame cannot control. */
export function requestLine(value: unknown, label: string): string {
  const message = record(value);
  const command = record(message.command);
  if (
    message.type !== 'request' ||
    !Number.isSafeInteger(message.id) ||
    Number(message.id) < 1 ||
    typeof command.op !== 'string' ||
    !OPERATIONS.has(command.op) ||
    (command.label !== undefined && command.label !== label)
  ) {
    throw new Error('invalid');
  }

  const line = JSON.stringify({ type: 'request', id: message.id, command }) + '\n';
  if (encodeURIComponent(line).replace(/%[\da-f]{2}/gi, '.').length > 32768) {
    throw new Error('invalid');
  }
  return line;
}

/** Handle arbitrary UTF-8 chunks including splits within a character or between several replies. */
export function lines(receive: (message: Fields) => void): (chunk: Uint8Array | string) => void {
  let decoder: TextDecoder | undefined;
  let pending = '';
  return (chunk) => {
    const text = (typeof chunk === 'string' ? chunk : (decoder ??= new TextDecoder('utf-8', { fatal: true })).decode(chunk, { stream: true }));
    const parts = text.split('\n');
    for (const [index, part] of parts.entries()) {
      pending += part;
      if (pending.length > 8 * 1024 * 1024) {
        throw new Error('overflow');
      }

      if (index < parts.length - 1) {
        const line = pending;
        pending = '';
        receive(record(JSON.parse(line)));
      }
    }
  };
}
