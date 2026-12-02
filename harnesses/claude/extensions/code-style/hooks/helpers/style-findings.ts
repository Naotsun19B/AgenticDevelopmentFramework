// What the write hook tells the model: the findings check_style.py reports,
// narrowed to the lines this write produced, and the rule text to inject.
// Pure functions; the hook module runs the script and reads the files.

import type { RuleFile } from './rule-files';

/** Prefix of every block the hook adds, so the model can tell where it came from. */
export const CONTEXT_TAG = '[code-style-on-write]';

/** One finding as `check_style.py --json` prints it. */
export interface StyleFinding {
  /** 1-based line of the violation. */
  line: number;

  /** 1-based column of the violation. */
  column: number;

  /** Stable identifier of the rule, such as `UE-BRACE-REQUIRED`. */
  ruleId: string;

  /** `error` for a decided violation, `warn` for a heuristic one. */
  severity: string;

  /** What is wrong and how to fix it. */
  message: string;

  /** The offending line's text, used to tell old findings from new ones. */
  excerpt: string;
}

/** The outcome of one check_style.py run on one file. */
export type CheckOutcome =
  | { kind: 'findings'; findings: readonly StyleFinding[] }
  | { kind: 'unmeasured'; reason: string };

/** An inclusive range of 1-based line numbers. */
export interface LineRange {
  /** First line of the range. */
  first: number;

  /** Last line of the range. */
  last: number;
}

/** Reads a field that must be a string, defaulting to empty. */
function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];

  return (typeof value === 'string' ? value : '');
}

/** Reads a field that must be a number, defaulting to zero. */
function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];

  return (typeof value === 'number' ? value : 0);
}

/**
 * Interprets one check_style.py run from its exit code and standard output.
 *
 * Exit 0 and 1 carry findings; exit 2 means the run measured nothing or failed,
 * which must not read as "no violations".
 */
export function interpretCheck(exitCode: number, stdout: string): CheckOutcome {
  if (exitCode !== 0 && exitCode !== 1) {
    return { kind: 'unmeasured', reason: `check_style.py exited with ${exitCode}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { kind: 'unmeasured', reason: 'check_style.py printed no JSON' };
  }

  const rawFindings = (parsed as { findings?: unknown }).findings;
  if (!Array.isArray(rawFindings)) {
    return { kind: 'unmeasured', reason: 'check_style.py printed no findings list' };
  }

  const findings = rawFindings
    .filter((raw): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null)
    .map((raw) => ({
      line: numberField(raw, 'line'),
      column: numberField(raw, 'column'),
      ruleId: stringField(raw, 'ruleId'),
      severity: stringField(raw, 'severity'),
      message: stringField(raw, 'message'),
      excerpt: stringField(raw, 'excerpt'),
    }));

  return { kind: 'findings', findings };
}

/**
 * Finds the lines an Edit's replacement text occupies in the edited file.
 *
 * Every occurrence is returned: with `replace_all` that is the edit itself,
 * and without it an occurrence elsewhere cannot be told apart from the edit.
 * Empty replacement text (a deletion) occupies no line.
 */
export function replacementLineRanges(fileText: string, newString: string): LineRange[] {
  const text = fileText.replace(/\r\n/g, '\n');
  const needle = newString.replace(/\r\n/g, '\n');
  if (needle === '') {
    return [];
  }

  const spannedLines = needle.split('\n').length - 1;
  const ranges: LineRange[] = [];
  let searchFrom = 0;

  for (;;) {
    const found = text.indexOf(needle, searchFrom);
    if (found < 0) {
      break;
    }

    const first = text.slice(0, found).split('\n').length;
    ranges.push({ first, last: first + spannedLines });
    searchFrom = found + needle.length;
  }

  return ranges;
}

/** Keeps the findings on lines inside any of the ranges. */
export function withinRanges(findings: readonly StyleFinding[], ranges: readonly LineRange[]): StyleFinding[] {
  return findings.filter(
    (finding) => ranges.some((range) => finding.line >= range.first && finding.line <= range.last),
  );
}

/** Identity of a finding that survives lines moving: its rule and its text. */
function findingKey(finding: StyleFinding): string {
  return `${finding.ruleId}\u0000${finding.excerpt.trim()}`;
}

/**
 * Drops the findings that already existed before an overwrite.
 *
 * Matching is by rule and line text, counted, so a second copy of an old
 * violation that the write added is still reported.
 */
export function withoutBaseline(findings: readonly StyleFinding[], baseline: readonly StyleFinding[]): StyleFinding[] {
  const remaining = new Map<string, number>();
  for (const old of baseline) {
    const key = findingKey(old);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  return findings.filter((finding) => {
    const key = findingKey(finding);
    const count = remaining.get(key) ?? 0;
    if (count === 0) {
      return true;
    }

    remaining.set(key, count - 1);

    return false;
  });
}

/**
 * Renders the findings for the model, or undefined when there is nothing to say.
 *
 * Errors are listed one per line up to the limit; warnings are only counted,
 * because they are heuristics the model should not treat as decided.
 */
export function formatFindings(
  relative: string,
  findings: readonly StyleFinding[],
  maxFindings: number,
): string | undefined {
  const errors = findings.filter((finding) => finding.severity === 'error');
  const warningCount = findings.filter((finding) => finding.severity !== 'error').length;
  if (errors.length === 0 && warningCount === 0) {
    return undefined;
  }

  const summary = `${errors.length} error(s), ${warningCount} warning(s) on the lines just written.`;
  const lines = [`${CONTEXT_TAG} ${relative}: ${summary}`];
  for (const error of errors.slice(0, maxFindings)) {
    lines.push(`${error.line}:${error.column} ${error.ruleId} ${error.message}`);
  }

  if (errors.length > maxFindings) {
    lines.push(`... and ${errors.length - maxFindings} more error(s).`);
  }

  if (warningCount > 0) {
    lines.push('Warnings are heuristic: run check_style.py on the file to see them and decide case by case.');
  }

  if (errors.length > 0) {
    lines.push(
      'The checks cover only part of the rules. Declaration order, type classification, initialisation and similar ' +
      'rules still need reading.',
    );
  }

  return lines.join('\n');
}

/** Renders the one-line notice for a run that measured nothing. */
export function formatUnmeasured(relative: string, reason: string): string {
  return `${CONTEXT_TAG} ${relative}: style check could not run (${reason}). This is not a clean result.`;
}

/**
 * Renders the rule text to inject for a file, or a pointer to the rule files
 * when their text is longer than the limit.
 */
export function formatRuleRequest(relative: string, root: string, rules: readonly RuleFile[]): string {
  const listing = rules.map((rule) => `- ${root}/${rule.relativePath}`).join('\n');

  return (
    `${CONTEXT_TAG} This write was not applied. ${relative} falls under code-style rules that are not in ` +
    'your context yet. This is expected once per context, not a failure. Read every file below, then repeat ' +
    `this write, following the rules in it and in later edits.\n${listing}`
  );
}
