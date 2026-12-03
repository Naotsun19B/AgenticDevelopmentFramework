// The text under one `.ai-work` entry, so the view can show what a D-### or T-###
// says without opening its whole document. The workflow plugin writes entries as
// headings ("## D-140 <title>", "### DEC-012: <title>") or checklist items
// ("- [ ] T-101: <text>" with indented notes), and the section ends where the
// next entry of the same rank starts.

import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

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

/** True when `file` lies inside the workspace's .ai-work folder; nothing else is read. */
function isInsideAiWork(directory: string, file: string): boolean {
  const fromRoot = relative(resolve(directory, '.ai-work'), resolve(file));
  return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot);
}

/** The heading rank of `line` (1 for "#"), or 0 when it is not a heading. */
function headingRank(line: string): number {
  const match = /^(#{1,6})\s/.exec(line);
  return (match === null ? 0 : (match[1] ?? '').length);
}

/** How far `line` is indented, tabs counted as two spaces. */
function indentOf(line: string): number {
  const leading = /^[ \t]*/.exec(line)?.[0] ?? '';
  return leading.replace(/\t/g, '  ').length;
}

/** The last index (exclusive) of the section that starts at `startIndex`. */
function sectionEnd(lines: readonly string[], startIndex: number): number {
  const first = lines[startIndex] ?? '';
  const rank = headingRank(first);
  if (rank > 0) {
    let index = startIndex + 1;
    while (index < lines.length) {
      const nextRank = headingRank(lines[index] ?? '');
      if (nextRank > 0 && nextRank <= rank) {
        break;
      }
      index++;
    }
    return index;
  }

  // A list item owns the lines indented deeper than its bullet; blank lines inside
  // the notes do not end it, a line back at its own depth does.
  if (/^\s*[-*]\s/.test(first)) {
    const indent = indentOf(first);
    let index = startIndex + 1;
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (line.trim() !== '' && indentOf(line) <= indent) {
        break;
      }
      index++;
    }
    return index;
  }

  // Anything else: the paragraph it starts.
  let index = startIndex + 1;
  while (index < lines.length && (lines[index] ?? '').trim() !== '') {
    index++;
  }
  return index;
}

/**
 * The section of `file` that starts at the zero-based `line`. Reading problems
 * give an empty excerpt rather than an error: the rest of the view still helps.
 */
export function readSectionExcerpt(directory: string, file: string, line: number): SectionExcerpt {
  if (file === '' || line < 0 || !isInsideAiWork(directory, file)) {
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

  const end = sectionEnd(lines, line);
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
