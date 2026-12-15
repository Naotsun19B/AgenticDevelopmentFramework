// The text under one `.ai-work` entry, so the view can show what a D-### or T-###
// says without opening its whole document. The workflow plugin writes entries as
// headings ("## D-140 <title>", "### DEC-012: <title>") or checklist items
// ("- [ ] T-101: <text>" with indented notes), and the section ends where the
// next entry of the same rank starts.

import { readFileSync } from 'node:fs';
import { containsDocument, itemEndOf } from '../ai-work-parser.js';

/** The most lines one excerpt keeps. */
const MAX_EXCERPT_LINES = 60;

/** The most characters one excerpt keeps. */
const MAX_EXCERPT_LENGTH = 6000;

/** An excerpt and whether it was cut. */
export interface SectionExcerpt {
  /** The entry's section as Markdown; empty when it could not be read. */
  text: string;

  /** True when the section was longer than the excerpt. */
  isTruncated: boolean;
}

/** How far `line` is indented, tabs counted as two spaces. */
function indentOf(line: string): number {
  const leading = /^[ \t]*/.exec(line)?.[0] ?? '';
  return leading.replace(/\t/g, '  ').length;
}

/**
 * The section of `file` that starts at the zero-based `line`. Reading problems
 * give an empty excerpt rather than an error: the rest of the view still helps.
 */
export function readSectionExcerpt(directory: string, file: string, line: number): SectionExcerpt {
  if (file === '' || line < 0 || !containsDocument(directory, file)) {
    return { text: '', isTruncated: false };
  }

  let lines: string[];
  try {
    lines = readFileSync(file, 'utf8').split(/\r?\n/);
  } catch {
    return { text: '', isTruncated: false };
  }
  if (line >= lines.length) {
    return { text: '', isTruncated: false };
  }

  const end = itemEndOf(lines, line) + 1;
  const section = lines.slice(line, end);
  while (section.length > 0 && (section[section.length - 1] ?? '').trim() === '') {
    section.pop();
  }

  // A list item is re-indented to the left edge so Markdown does not read it as code.
  const baseIndent = indentOf(section[0] ?? '');
  const kept = section.slice(0, MAX_EXCERPT_LINES).map((text) => text.slice(Math.min(baseIndent, indentOf(text))));
  let text = kept.join('\n');
  let isTruncated = section.length > MAX_EXCERPT_LINES;
  if (text.length > MAX_EXCERPT_LENGTH) {
    text = text.slice(0, MAX_EXCERPT_LENGTH);
    isTruncated = true;
  }
  return { text, isTruncated };
}
