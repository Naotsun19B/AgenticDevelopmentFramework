// Fitting text into a pane measured in terminal cells. CJK and other
// full-width glyphs take two cells, so string length is not the width.

/** Cells one character takes on a monospace surface. */
export function cellWidth(character: string): number {
  const codePoint = character.codePointAt(0) ?? 0;
  if (/\p{Mark}/u.test(character) || codePoint === 0x200d || codePoint < 0x20 || codePoint === 0x7f) {
    return 0;
  }

  const isWide = (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );

  return (isWide ? 2 : 1);
}

/** Cells a whole string takes. */
export function displayWidth(text: string): number {
  return [...text].reduce((cells, character) => cells + cellWidth(character), 0);
}

/** Cuts `text` to `columns` cells, ending in an ellipsis when it was cut. */
export function truncateCells(text: string, columns: number): string {
  if (displayWidth(text) <= columns) {
    return text;
  }

  let result = '';
  let cells = 0;
  for (const character of text) {
    const size = cellWidth(character);
    if (cells + size > columns - 1) {
      break;
    }
    result += character;
    cells += size;
  }

  return `${result}…`;
}

/**
 * Wraps `text` into lines of at most `columns` cells. Latin words stay whole
 * where they can; CJK text, which has no spaces, breaks anywhere.
 */
export function wrapLines(text: string, columns: number): string[] {
  const width = Math.max(1, columns);

  return text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n').flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    let cells = 0;

    for (const character of paragraph) {
      const size = cellWidth(character);
      if (cells + size > width && line !== '') {
        if (character === ' ') {
          lines.push(line.trimEnd());
          line = '';
          cells = 0;
          continue;
        }

        const space = line.lastIndexOf(' ');
        const carry = (space > 0 ? line.slice(space + 1) : '');
        const canCarryWord = (
          space > 0 &&
          size === 1 &&
          !/[^\x00-\x7f]/.test(carry) &&
          displayWidth(carry) < width / 2
        );
        if (canCarryWord) {
          lines.push(line.slice(0, space).trimEnd());
          line = carry;
          cells = displayWidth(carry);
        } else {
          lines.push(line);
          line = '';
          cells = 0;
        }
      }

      line += (size > width ? '…' : character);
      cells += Math.min(size, width);
    }

    lines.push(line);

    return lines;
  });
}

/** Collapses every run of whitespace into one space. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The first `maximum` characters of `text`, with an ellipsis when cut. */
export function clipText(text: string, maximum: number): string {
  return (text.length <= maximum ? text : `${text.slice(0, maximum)}…`);
}

/** The last `maximum` characters of `text`, with an ellipsis when cut. */
export function tailText(text: string, maximum: number): string {
  return (text.length <= maximum ? text : `…${text.slice(-maximum)}`);
}
