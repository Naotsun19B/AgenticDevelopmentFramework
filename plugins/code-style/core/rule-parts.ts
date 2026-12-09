// How rule files reach an agent whose harness cuts every hook message short.
// Codex keeps roughly 10 KB of one hook's text and drops the middle, so a rule file
// sent whole loses the sections in between. The rules are split into parts that
// arrive whole, and the write guard hands over one part with each refusal: every
// hook message is cut on its own, so the parts together carry the full rules.
// Pure functions; the hook module keeps track of what was delivered.

import type { RuleFile } from './rule-files.ts';
import { CONTEXT_TAG } from './style-findings.ts';

/** Largest part, in UTF-8 bytes; Codex delivered a 7.7 KB part whole and cut a 23 KB one to 10 KB. */
export const MAX_PART_BYTES = 6000;

/** One piece of one rule file, small enough to reach the agent whole. */
export interface RulePart {
  /** The rule file the piece comes from, relative to the project root. */
  relativePath: string;

  /** Position of the piece within its rule file, from 1. */
  pieceNumber: number;

  /** How many pieces the rule file is split into. */
  pieceCount: number;

  /** The rule text of the piece. */
  text: string;
}

/** Size of a text once encoded, which is what the harness limits. */
function byteLengthOf(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** A line longer than the limit, cut into pieces that each fit; code points are never split. */
function splitLongLine(line: string, maxBytes: number): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const character of line) {
    if (current !== '' && byteLengthOf(current + character) > maxBytes) {
      pieces.push(current);
      current = '';
    }

    current += character;
  }

  if (current !== '') {
    pieces.push(current);
  }

  return pieces;
}

/** The texts one rule body splits into: whole lines, cut before a heading once a piece is half full. */
function splitBody(body: string, maxBytes: number): string[] {
  const texts: string[] = [];
  let lines: string[] = [];
  let size = 0;
  const close = (): void => {
    if (lines.length > 0) {
      texts.push(lines.join('\n'));
    }

    lines = [];
    size = 0;
  };

  for (const line of body.split('\n')) {
    const lineSize = byteLengthOf(line) + 1;
    if (lineSize > maxBytes) {
      close();
      texts.push(...splitLongLine(line, maxBytes));
      continue;
    }

    const isHeading = /^#{1,6}\s/.test(line);
    if (size + lineSize > maxBytes || (isHeading && size >= maxBytes / 2)) {
      close();
    }

    lines.push(line);
    size += lineSize;
  }

  close();
  return texts;
}

/** Split one rule file into the pieces it is delivered in, in reading order. */
export function splitRuleFile(rule: Readonly<RuleFile>, maxBytes: number = MAX_PART_BYTES): RulePart[] {
  const texts = splitBody(rule.body, maxBytes);
  return texts.map((text, index) => ({
    relativePath: rule.relativePath,
    pieceNumber: index + 1,
    pieceCount: texts.length,
    text,
  }));
}

/** The context message that carries one part, numbered among all the parts of this delivery. */
export function formatRulePart(root: string, part: Readonly<RulePart>, partNumber: number, partCount: number): string {
  const piece = (part.pieceCount > 1 ? `, piece ${part.pieceNumber} of ${part.pieceCount} of the file` : '');
  return (
    `${CONTEXT_TAG} code-style rules, part ${partNumber} of ${partCount}: ${root}/${part.relativePath}${piece}. ` +
    'Follow these rules in the write that was refused and in later edits.\n\n' +
    part.text
  );
}

/** The refusal that goes with one part; it names what was refused and what to do next. */
export function formatPartRefusal(relatives: readonly string[], partNumber: number, partCount: number): string {
  const next = (
    partNumber < partCount ?
    'Read it, then send this write again to receive the next part.' :
    'That was the last part. Check this write against all the parts, then send it again.'
  );
  return (
    `${CONTEXT_TAG} This write was not applied. ${relatives.join(', ')} falls under code-style rules that are ` +
    'not in your context yet. They arrive as developer messages, one part per refused write, because a longer ' +
    `message would be cut short. Part ${partNumber} of ${partCount} was just added. ${next} This is expected ` +
    'once per context, not a failure.'
  );
}
