// The lines of one item in a .ai-work document, for opening the document in Paseo's file tab with
// the item selected. The file tab selects from the first line's start to the last line's end when
// given two lines or more, but only places the cursor when given one, so an item that fits on one
// line opens with the cursor on it rather than with a line that is not the item's selected too.
// The item's block follows the shapes the parser reads: a heading runs to the next heading as deep
// or shallower, and a list item to the next list item as shallow or shallower, or the next
// heading. Trailing blank lines are left out.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { RpcInput, RpcOutput } from '@getpaseo/plugin';

import type { itemRange } from '../shared/contracts';
import { AI_WORK_PARSER } from './ai-work-parser';
import { isInsideAiWork } from './document-reader';

/** Use the same block boundaries as document previews. */
export const { itemEndOf, itemRangeOf } = AI_WORK_PARSER;

/** Reads the document and answers the lines to select for one item in it. */
export function readItemRange(input: RpcInput<typeof itemRange>): RpcOutput<typeof itemRange> {
  const file = resolve(input.file);
  if (!isInsideAiWork(input.directory, file)) {
    throw new Error('Files outside .ai-work cannot be opened.');
  }

  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  return itemRangeOf(lines, input.line);
}
