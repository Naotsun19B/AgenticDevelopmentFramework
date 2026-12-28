// Estimates where the shell's cursor sits on the input line. The plugin API returns the
// terminal's text but not its cursor, and it drops spaces at the end of a line. So the plugin
// keeps a copy of what was typed on the current input line and follows the keys sent: the
// copy places the cursor, and its trailing spaces restore the ones the API dropped.

import type { KeyPress } from './keys';

export interface LineCursor {
  /** Characters between the cursor and the end of the line. */
  readonly offset: number;
  /** What was typed on this input line, or null after an edit the plugin cannot follow. */
  readonly text: readonly string[] | null;
}

export const LINE_START: LineCursor = { offset: 0, text: [] };

function unknownText(offset: number): LineCursor {
  return { offset, text: null };
}

/** After text is typed or pasted at the cursor. A line break starts a new input line. */
export function afterText(cursor: LineCursor, typed: string): LineCursor {
  const breakAt = Math.max(typed.lastIndexOf('\r'), typed.lastIndexOf('\n'));
  if (breakAt >= 0) {
    return { offset: 0, text: Array.from(typed.slice(breakAt + 1)) };
  }
  if (cursor.text === null) {
    return cursor;
  }
  const at = cursor.text.length - cursor.offset;
  return { offset: cursor.offset, text: [...cursor.text.slice(0, at), ...Array.from(typed), ...cursor.text.slice(at)] };
}

/** After a key that the plugin sent as terminal bytes. */
export function afterKey(cursor: LineCursor, press: KeyPress): LineCursor {
  const { offset, text } = cursor;
  const length = text?.length ?? null;
  const at = length === null ? null : length - offset;
  const key = press.ctrlKey === true && press.key.length === 1 ? `Ctrl+${press.key.toLowerCase()}` : press.key;

  switch (key) {
    case 'Enter':
    case 'Ctrl+c':
    case 'Ctrl+d':
      return LINE_START;
    case 'Escape':
    case 'ArrowUp':
    case 'ArrowDown':
    case 'Tab':
      return unknownText(0);
    case 'ArrowLeft':
    case 'Ctrl+b':
      return { offset: length === null ? offset + 1 : Math.min(offset + 1, length), text };
    case 'ArrowRight':
    case 'Ctrl+f':
      return { offset: Math.max(offset - 1, 0), text };
    case 'Home':
    case 'Ctrl+a':
      return { offset: length ?? Number.MAX_SAFE_INTEGER, text };
    case 'End':
    case 'Ctrl+e':
      return { offset: 0, text };
    case 'Backspace':
    case 'Ctrl+h':
      if (text === null || at === null || at === 0) {
        return cursor;
      }
      return { offset, text: [...text.slice(0, at - 1), ...text.slice(at)] };
    case 'Delete':
      if (offset === 0) {
        return cursor;
      }
      return text === null || at === null
        ? unknownText(offset - 1)
        : { offset: offset - 1, text: [...text.slice(0, at), ...text.slice(at + 1)] };
    case 'Ctrl+k':
      return text === null || at === null ? unknownText(0) : { offset: 0, text: text.slice(0, at) };
    case 'Ctrl+u':
      return text === null || at === null ? unknownText(offset) : { offset, text: text.slice(at) };
    case 'Ctrl+w':
      return unknownText(offset);
    default:
      return cursor;
  }
}

/** Spaces at the end of the typed text, which the terminal shows but the API leaves out. */
export function trailingSpaces(cursor: LineCursor): number {
  if (cursor.text === null) {
    return 0;
  }
  let count = 0;
  for (let index = cursor.text.length - 1; index >= 0 && cursor.text[index] === ' '; index--) {
    count++;
  }
  return count;
}

/** The cursor's index in a line of `lineLength` characters, kept at or after the input's start. */
export function cursorColumn(cursor: LineCursor, lineLength: number, inputStart: number): number {
  const column = lineLength - cursor.offset;
  return Math.min(lineLength, Math.max(column, Math.min(inputStart, lineLength), 0));
}
