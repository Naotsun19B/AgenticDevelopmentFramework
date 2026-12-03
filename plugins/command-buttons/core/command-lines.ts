// Finds the slash commands a reply recommends. Pure text work: whether a found name is really a
// command of this session is decided by the caller against the session's command list.

/** One slash command, as a press of a button runs it. */
export interface CommandStep {
  /** The command's name without the slash, a plugin's prefix included. */
  name: string;

  /** Everything after the name as written, empty when the command is bare. */
  commandArguments: string;
}

/** What one button runs: its steps, in order. */
export interface CommandCandidate {
  /** The commands of one press, run from first to last. */
  steps: CommandStep[];
}

/** The built-in command a recommendation may ask to run ahead of the others. */
export const CLEAR_COMMAND_NAME = 'clear';

// The heading the workflow skills put right above their recommendation. The code block under it
// is one sequence, because the skills promise every line of it may run without a person's look.
const RECOMMENDATION_HEADING = '次の推奨コマンド';

// A plugin's prefix is optional, so `/simplify` and `/workflow:implement` both match.
const COMMAND_NAME = '[A-Za-z0-9][A-Za-z0-9_-]*(?::[A-Za-z0-9][A-Za-z0-9_-]*)?';

// A line holding nothing but a command, as in a fenced block or a "next command" section.
const WHOLE_LINE_PATTERN = new RegExp(`^\\s*/(${COMMAND_NAME})(?:\\s+(.*?))?\\s*$`);

// A command quoted inside a sentence. Prose without backticks is left alone, because a bare
// `/word` in a sentence is far more often a path than a recommendation.
const INLINE_CODE_PATTERN = new RegExp(`\`/(${COMMAND_NAME})(?:\\s+([^\`\\n]*?))?\\s*\``, 'g');

// The line opening or closing a fenced block.
const FENCE_PATTERN = /^\s*(?:```|~~~)/;

// The code block read under a recommendation heading.
interface RecommendationBlock {
  // The block's commands, in order.
  steps: CommandStep[];

  // The index of the line closing the block, where reading the reply goes on.
  closingLineIndex: number;
}

/**
 * Lists the buttons a reply's markdown asks for, in the order written and without repeats. The code
 * block under a recommendation heading is one button. Elsewhere a line that is itself a command is
 * a button, with a bare `/clear` line right above it as its first step, and any other line gives
 * up the commands it quotes in inline code.
 */
export function findCommandCandidates(replyText: string): CommandCandidate[] {
  const lines = replyText.split('\n');
  const candidates: CommandCandidate[] = [];
  let isClearPending = false;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';

    if (line.includes(RECOMMENDATION_HEADING)) {
      const recommendationBlock = readRecommendationBlock(lines, lineIndex);

      if (recommendationBlock !== null) {
        addCandidate(candidates, { steps: recommendationBlock.steps });
        lineIndex = recommendationBlock.closingLineIndex;
        isClearPending = false;
        continue;
      }
    }

    const wholeLineMatch = WHOLE_LINE_PATTERN.exec(line);

    if (wholeLineMatch !== null && isBareClear(wholeLineMatch)) {
      isClearPending = true;
      continue;
    }

    if (wholeLineMatch !== null) {
      const clearSteps = (isClearPending ? [{ name: CLEAR_COMMAND_NAME, commandArguments: '' }] : []);

      addCandidate(candidates, { steps: [...clearSteps, toCommandStep(wholeLineMatch)] });
    } else {
      for (const inlineMatch of line.matchAll(INLINE_CODE_PATTERN)) {
        addCandidate(candidates, { steps: [toCommandStep(inlineMatch)] });
      }
    }

    isClearPending = false;
  }

  return candidates;
}

/** Writes a step back as the person would type it. */
export function formatCommandLine(step: CommandStep): string {
  return (step.commandArguments === '' ? `/${step.name}` : `/${step.name} ${step.commandArguments}`);
}

/** Words on a candidate's button, saying in full what a press will run. */
export function formatButtonLabel(candidate: CommandCandidate): string {
  return `▶ ${candidate.steps.map(formatCommandLine).join(' → ')}`;
}

/**
 * Reads the code block right under a recommendation heading. Answers null unless the block is
 * closed and holds nothing but commands, so a block still streaming or holding prose is read like
 * any other text.
 */
function readRecommendationBlock(
  lines: readonly string[],
  headingLineIndex: number,
): RecommendationBlock | null {
  let openingLineIndex = headingLineIndex + 1;

  while ((lines[openingLineIndex] ?? '').trim() === '' && openingLineIndex < lines.length) {
    openingLineIndex += 1;
  }

  if (!FENCE_PATTERN.test(lines[openingLineIndex] ?? '')) {
    return null;
  }

  const steps: CommandStep[] = [];

  for (let lineIndex = openingLineIndex + 1; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';

    if (FENCE_PATTERN.test(line)) {
      return (steps.length > 0 ? { steps, closingLineIndex: lineIndex } : null);
    }

    const wholeLineMatch = WHOLE_LINE_PATTERN.exec(line);

    if (wholeLineMatch !== null) {
      steps.push(toCommandStep(wholeLineMatch));
    } else if (line.trim() !== '') {
      return null;
    }
  }

  return null;
}

// Answers whether a whole-line match is `/clear` with no arguments.
function isBareClear(commandMatch: RegExpExecArray): boolean {
  return commandMatch[1] === CLEAR_COMMAND_NAME && commandMatch[2] === undefined;
}

// Turns a pattern's match into a step; both patterns capture the name, then the arguments.
function toCommandStep(commandMatch: RegExpExecArray | RegExpMatchArray): CommandStep {
  return { name: commandMatch[1] ?? '', commandArguments: commandMatch[2] ?? '' };
}

// Keeps the first of identical buttons, so a reply that repeats a command draws one.
function addCandidate(candidates: CommandCandidate[], candidate: CommandCandidate): void {
  const isAlreadyListed = candidates.some((listed) => formatButtonLabel(listed) === formatButtonLabel(candidate));

  if (!isAlreadyListed) {
    candidates.push(candidate);
  }
}
