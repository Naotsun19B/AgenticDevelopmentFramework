// Turns a key press into the bytes a terminal expects.

const SPECIAL_KEYS: Readonly<Record<string, string>> = {
  Enter: '\r',
  Backspace: '\x7f',
  Tab: '\t',
  Escape: '\x1b',
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Home: '\x1b[H',
  End: '\x1b[F',
  Insert: '\x1b[2~',
  Delete: '\x1b[3~',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
};

export interface KeyPress {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

/**
 * The bytes for a key the input field would not turn into text, or null to leave the key to
 * the field: printable characters, and the shortcuts for paste and copy.
 */
export function terminalBytesOf(press: KeyPress): string | null {
  if (press.metaKey === true) {
    return null;
  }

  if (press.ctrlKey === true && press.key.length === 1) {
    const key = press.key.toLowerCase();
    if (key === 'v') {
      return null;
    }
    const code = key.toUpperCase().charCodeAt(0);
    if (code >= 0x40 && code <= 0x5f) {
      return String.fromCharCode(code & 0x1f);
    }
    return null;
  }

  if (press.key === 'Tab' && press.shiftKey === true) {
    return '\x1b[Z';
  }

  const special = SPECIAL_KEYS[press.key];
  if (special !== undefined) {
    return press.altKey === true ? `\x1b${special}` : special;
  }

  if (press.altKey === true && press.key.length === 1) {
    return `\x1b${press.key}`;
  }

  return null;
}
