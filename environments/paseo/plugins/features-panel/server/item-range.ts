// The lines of one item in a .ai-work document, for opening the document in Paseo's file tab with
// the item selected. The file tab selects from the first line's start to the last line's end when
// given two lines or more, but only places the cursor when given one, so an item that fits on one
// line is widened to the line after it, which keeps a selection in view. The item's block follows
// the shapes the parser reads: a heading runs to the next heading as deep or shallower, and a list
// item to the next list item as shallow or shallower, or the next heading. Trailing blank lines
// are left out.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { RpcInput, RpcOutput } from '@getpaseo/plugin';

import type { itemRange } from '../shared/contracts';
import { isInsideAiWork } from './document-reader';

/** A heading: its hashes. */
const HEADING = /^(#{1,6})\s/;

/** A list item, with or without a checkbox: its indent. */
const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s/;

/** A code fence's opening or closing line. */
const FENCE = /^\s*(```|~~~)/;

/** The width of an indent, a tab counting as four spaces as the parser counts it. */
function indentWidth(indent: string): number {
  return indent.replace(/\t/g, '    ').length;
}

/**
 * The zero-based index of the last line of the item that starts at `start`: the line before the
 * item's block ends, without trailing blank lines. A line that is neither a heading nor a list item
 * is an item of its own.
 */
export function itemEndOf(lines: readonly string[], start: number): number {
  const heading = HEADING.exec(lines[start]);
  const listItem = (heading === null ? LIST_ITEM.exec(lines[start]) : null);
  if (heading === null && listItem === null) {
    return start;
  }

  let end = lines.length;
  let isInFence = false;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (FENCE.test(line)) {
      isInFence = !isInFence;
      continue;
    }

    if (isInFence) {
      continue;
    }

    const nextHeading = HEADING.exec(line);
    if (heading !== null) {
      if (nextHeading !== null && nextHeading[1].length <= heading[1].length) {
        end = index;
        break;
      }

      continue;
    }

    const nextListItem = LIST_ITEM.exec(line);
    const isShallowerItem = (
      nextListItem !== null &&
      listItem !== null &&
      indentWidth(nextListItem[1]) <= indentWidth(listItem[1])
    );
    if (nextHeading !== null || isShallowerItem) {
      end = index;
      break;
    }
  }

  let last = end - 1;
  while (last > start && lines[last].trim() === '') {
    last--;
  }

  return last;
}

/**
 * The one-based lines to select for the item at a zero-based line: its block, or the item's line
 * and the line after it when the block is one line. The last line of a file is selected alone,
 * which the file tab shows as the cursor on it.
 */
export function itemRangeOf(lines: readonly string[], line: number): { lineStart: number; lineEnd: number } {
  const start = Math.min(Math.max(line, 0), Math.max(lines.length - 1, 0));
  const end = itemEndOf(lines, start);
  const widenedEnd = (end > start ? end : Math.min(start + 1, lines.length - 1));
  return { lineStart: start + 1, lineEnd: widenedEnd + 1 };
}

/** Reads the document and answers the lines to select for one item in it. */
export function readItemRange(input: RpcInput<typeof itemRange>): RpcOutput<typeof itemRange> {
  const file = resolve(input.file);
  if (!isInsideAiWork(input.directory, file)) {
    throw new Error('Files outside .ai-work cannot be opened.');
  }

  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  return itemRangeOf(lines, input.line);
}
