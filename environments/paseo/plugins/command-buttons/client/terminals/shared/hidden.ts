// Characters that the terminal acts on, or that change how text reads, but that a rendered
// code block does not show: C0 and C1 control characters other than tab and line feed, DEL,
// Unicode format characters (zero-width characters, bidirectional controls, the BOM, the soft
// hyphen), and the Unicode line and paragraph separators. A block holding one of them can run
// something other than what the user reads, so the plugin does not type it.
//
// The patterns are built from escaped strings: a literal line separator in a regular
// expression literal would end the line in JavaScript source.

const CONTROLS = String.raw`\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F`;
const SEPARATORS = String.raw`\u2028\u2029`;
const FORMAT = String.raw`\p{Cf}`;

const HIDDEN = new RegExp(String.raw`[${CONTROLS}\r${SEPARATORS}${FORMAT}]`, 'u');
const HIDDEN_IN_PASTE = new RegExp(`[${CONTROLS}${SEPARATORS}${FORMAT}]`, 'gu');

export function hasHiddenCharacters(text: string): boolean {
  return HIDDEN.test(text);
}

/** Removes hidden characters from pasted text, keeping tabs and line breaks. */
export function withoutHiddenCharacters(text: string): string {
  return text.replace(HIDDEN_IN_PASTE, '');
}
