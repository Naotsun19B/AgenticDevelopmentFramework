// Finds the slash commands a reply recommends. Pure text work: whether a found name is really a
// command of this session is decided by the caller against the session's command list.
//
// A recommendation is written in one agreed form, which the pack's rule asks every reply to use:
//
//   【次の推奨コマンド】
//   ```
//   /clear
//   /workflow:test "F:\Projects\Foo" feature-x
//   ```
//   【ほかの候補】
//   ```
//   /git-workflow:commit "F:\Projects\Foo"
//   ```
//
// The block under the first heading is one press that runs every line in order. Each line of the
// block under the second heading is a press of its own. Only this form is kept as the offer a
// session holds; a reply without it still gets buttons under itself from the looser reading.

/** One slash command, as a press of a button runs it. */
export interface CommandStep {
  /** Skill notation for Codex. Slash commands use the default. */
  sigil?: '$';

  /** The command's name without the slash, a plugin's prefix included. */
  name: string;

  /** Everything after the name as written, empty when the command is bare. */
  commandArguments: string;
}

/** Where a candidate was read from. */
export type CandidateKind = 'recommended' | 'alternative' | 'loose';

/** What one button runs: its steps, in order. */
export interface CommandCandidate {
  /** The commands of one press, run from first to last. */
  steps: CommandStep[];

  /**
   * `recommended` for the block under the recommendation heading, `alternative` for a line under
   * the alternatives heading, and `loose` for a command found anywhere else in the reply.
   */
  kind: CandidateKind;
}

/** A recommendation written in the agreed form. */
export interface Recommendation {
  /** The recommended press first, then the alternatives, in the order written and without repeats. */
  candidates: CommandCandidate[];

  /** The reply's text above the recommendation heading, where any note belongs. */
  textBefore: string;

  /** Whether nothing but blank lines follows the recommendation's last block. */
  isAtEnd: boolean;
}

/** What makes a reply break the agreed form. */
export type RecommendationViolationKind = 'broken-block' | 'prose-recommendation';

/** How a reply breaks the agreed form. */
export interface RecommendationViolation {
  /**
   * `broken-block` when a recommendation heading is there but its block cannot be read as the
   * agreed form; `prose-recommendation` when a command is recommended without any heading.
   */
  kind: RecommendationViolationKind;

  /** What is wrong, in a few English words, for the message that sends the agent back. */
  detail: string;
}

/** What the check of a reply's form is told about the turn it ended. */
export interface RecommendationCheckContext {
  /** Whether a plugin's skill ran in the turn, the only turns where a command in prose counts. */
  isSkillTurn: boolean;

  /** The names of the commands a mention of which counts as recommending it. */
  commandNames: ReadonlySet<string>;
}

/** The built-in command a recommendation may ask to run ahead of the others. */
export const CLEAR_COMMAND_NAME = 'clear';

/** The heading right above the recommended block. */
export const RECOMMENDED_HEADING = '【次の推奨コマンド】';

/** The heading right above the block of alternatives. */
export const ALTERNATIVES_HEADING = '【ほかの候補】';

// The words of the recommendation heading. The looser reading takes any line holding them as a
// heading, whatever surrounds them, since replies wrote it in many ways before the form was agreed.
const RECOMMENDATION_HEADING_WORDS = '次の推奨コマンド';

// The words of the alternatives heading.
const ALTERNATIVES_HEADING_WORDS = 'ほかの候補';

// A plugin's prefix is optional, so `/simplify` and `/workflow:implement` both match.
const COMMAND_NAME = '[A-Za-z0-9][A-Za-z0-9_-]*(?::[A-Za-z0-9][A-Za-z0-9_-]*)?';

// A line holding nothing but a command, as in a fenced block or a "next command" section.
const WHOLE_LINE_PATTERN = new RegExp(`^\\s*[/\\$](${COMMAND_NAME})(?:\\s+(.*?))?\\s*$`);

// A command quoted inside a sentence. Prose without backticks is left alone, because a bare
// `/word` in a sentence is far more often a path than a recommendation.
const INLINE_CODE_PATTERN = new RegExp(`\`[/\\$](${COMMAND_NAME})(?:\\s+([^\`\\n]*?))?\\s*\``, 'g');

// The line opening or closing a fenced block.
const FENCE_PATTERN = /^\s*(?:```|~~~)/;

// The marker a fenced block opens with, captured: three or more backticks or tildes.
const FENCE_MARKER_PATTERN = /^\s*(`{3,}|~{3,})/;

// The markdown a heading line may carry around its words: leading hashes, and bold marks.
const HEADING_HASHES_PATTERN = /^#{1,6}\s+/;
const HEADING_BOLD_PATTERN = /^(\*\*|__)(.*)\1$/;

// A colon closing a heading line, half-width or full-width.
const HEADING_COLON_PATTERN = /[:：]$/;

// The brackets the agreed headings put around their words.
const HEADING_BRACKETS_PATTERN = /[【】]/g;

// A character that separates the parts of a path.
const PATH_SEPARATOR_PATTERN = /[\\/]/;

// The mark that stands for the part of a label left out.
const ELISION_MARK = '…';

// The code block read under a recommendation heading.
interface RecommendationBlock {
  // The opening fence separates the Markdown heading from the command rows.
  openingLineIndex: number;

  // The block's commands, in order.
  steps: CommandStep[];

  // The index of the line closing the block, where reading the reply goes on.
  closingLineIndex: number;
}

// The code block under an agreed heading, or why it could not be read.
type AgreedBlockRead = { block: RecommendationBlock } | { problem: string };

// The agreed recommendation of a reply, why it breaks the form, or that the reply has none.
type RecommendationRead = {
  // Deduplicated choices for command validation.
  recommendation: Recommendation;

  // Original blocks retain the order and boundaries used for display.
  primary: RecommendationBlock;

  // Absent when the reply offers only the primary batch.
  alternatives?: RecommendationBlock;
} | { problem: string } | null;

// The heading lines of a reply that stand outside fenced blocks, by kind.
interface HeadingLines {
  // The lines that are the agreed recommendation heading.
  recommended: number[];

  // The lines that are the agreed alternatives heading.
  alternatives: number[];

  // The lines that name either heading in some other form.
  variants: number[];
}

/**
 * Lists the buttons a reply's markdown asks for, in the order written and without repeats. The code
 * block under a recommendation heading is one button. Elsewhere a line that is itself a command is
 * a button, with a bare `/clear` line right above it as its first step, and any other line gives
 * up the commands it quotes in inline code. This is the looser reading, for a reply that does not
 * use the agreed form.
 */
export function findCommandCandidates(replyText: string): CommandCandidate[] {
  const lines = replyText.split('\n');
  const candidates: CommandCandidate[] = [];
  let isClearPending = false;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';

    if (line.includes(RECOMMENDATION_HEADING_WORDS)) {
      const recommendationBlock = readRecommendationBlock(lines, lineIndex);

      if (recommendationBlock !== null) {
        addCandidate(candidates, { steps: recommendationBlock.steps, kind: 'recommended' });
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

      addCandidate(candidates, { steps: [...clearSteps, toCommandStep(wholeLineMatch)], kind: 'loose' });
    } else {
      for (const inlineMatch of line.matchAll(INLINE_CODE_PATTERN)) {
        addCandidate(candidates, { steps: [toCommandStep(inlineMatch)], kind: 'loose' });
      }
    }

    isClearPending = false;
  }

  return candidates;
}

/**
 * Reads the recommendation a reply writes in the agreed form. Answers null when the reply has none,
 * and also when its recommendation breaks the form, since a press must never run a guess.
 */
export function findRecommendation(replyText: string): Recommendation | null {
  const recommendationRead = readRecommendation(replyText);

  return (
    recommendationRead !== null && 'recommendation' in recommendationRead ?
    recommendationRead.recommendation :
    null
  );
}

/**
 * Lists the buttons to draw under a reply: the agreed recommendation alone when the reply has one,
 * so a loose mention elsewhere cannot add a button that drops the arguments; otherwise every
 * command the looser reading finds.
 */
export function findReplyCandidates(replyText: string): CommandCandidate[] {
  return findRecommendation(replyText)?.candidates ?? findCommandCandidates(replyText);
}

/**
 * Checks a reply against the agreed form. A broken recommendation is a violation in any turn. A
 * command mentioned without the agreed form is one only in a turn where a plugin's skill ran, since
 * that is where a skill asked for the form, and a passing mention elsewhere is common. Answers null
 * when the reply keeps the form.
 */
export function checkRecommendation(
  replyText: string,
  context: Readonly<RecommendationCheckContext>,
): RecommendationViolation | null {
  const recommendationRead = readRecommendation(replyText);

  if (recommendationRead !== null && 'problem' in recommendationRead) {
    return { kind: 'broken-block', detail: recommendationRead.problem };
  }

  if (recommendationRead !== null || !context.isSkillTurn) {
    return null;
  }

  const mentionedNames = new Set<string>();

  for (const candidate of findCommandCandidates(replyText)) {
    for (const step of candidate.steps) {
      if (context.commandNames.has(step.name)) {
        mentionedNames.add(step.name);
      }
    }
  }

  if (mentionedNames.size === 0) {
    return null;
  }

  return {
    kind: 'prose-recommendation',
    detail: [...mentionedNames].map((name) => `/${name}`).join(', '),
  };
}

/** Writes a step back as the person would type it. */
export function formatCommandLine(step: CommandStep): string {
  const invocation = `${step.sigil ?? '/'}${step.name}`;
  return (step.commandArguments === '' ? invocation : `${invocation} ${step.commandArguments}`);
}

/** Keeps the original Markdown around each insertion point, including any trailing notes. */
export function splitRecommendation(replyText: string): {
  /** Body through the recommended heading. */
  beforeRecommended: string;

  /** Intervening text and optional alternatives heading. */
  beforeAlternatives: string;

  /** Notes after the last block. */
  trailing: string;

  /** One ordered batch followed by individual choices. */
  batches: string[][];
} | null {
  const parsed = readRecommendation(replyText);
  if (parsed === null || 'problem' in parsed) {
    return null;
  }

  const lines = replyText.split('\n');
  const { primary, alternatives } = parsed;
  const batches = [primary.steps.map(formatCommandLine)];
  for (const step of alternatives?.steps ?? []) {
    batches.push([formatCommandLine(step)]);
  }

  return {
    beforeRecommended: lines.slice(0, primary.openingLineIndex).join('\n'),
    beforeAlternatives: (
      alternatives ?
      lines.slice(primary.closingLineIndex + 1, alternatives.openingLineIndex).join('\n') :
      ''
    ),
    trailing: lines.slice((alternatives ?? primary).closingLineIndex + 1).join('\n'),
    batches,
  };
}

/** Words on a candidate's button, saying in full what a press will run. */
export function formatButtonLabel(candidate: CommandCandidate): string {
  return `▶ ${candidate.steps.map(formatCommandLine).join(' → ')}`;
}

/** Answers whether a candidate starts by clearing the conversation. */
export function startsWithClear(candidate: CommandCandidate): boolean {
  return candidate.steps[0]?.name === CLEAR_COMMAND_NAME;
}

/**
 * Words on a small button that has room for at most `maxLength` characters. A leading `/clear` is
 * left out, for the button to show as an icon. A longer text loses the middle of its paths first,
 * then the middle of the whole text, so the command's name and its last arguments stay readable.
 */
export function formatShortLabel(candidate: CommandCandidate, maxLength: number): string {
  const shownSteps = (startsWithClear(candidate) ? candidate.steps.slice(1) : candidate.steps);
  const fullText = shownSteps.map(formatCommandLine).join(' → ');

  if (fullText.length <= maxLength) {
    return fullText;
  }

  const pathShortenedText = fullText.split(' ').map(shortenPath).join(' ');

  if (pathShortenedText.length <= maxLength) {
    return pathShortenedText;
  }

  const keptLength = Math.max(0, maxLength - ELISION_MARK.length);
  const headLength = Math.ceil(keptLength / 2);
  const tailLength = keptLength - headLength;
  const tailText = (tailLength > 0 ? pathShortenedText.slice(-tailLength) : '');

  return `${pathShortenedText.slice(0, headLength)}${ELISION_MARK}${tailText}`;
}

// Leaves out the middle parts of a path, keeping its first and last: `F:\Projects\Foo\Bar` becomes
// `F:\…\Bar`. A word with fewer than three parts, such as a command's name, is kept as it is.
function shortenPath(word: string): string {
  const parts = word.split(PATH_SEPARATOR_PATTERN);

  if (parts.length < 3) {
    return word;
  }

  const separator = PATH_SEPARATOR_PATTERN.exec(word)?.[0] ?? '/';

  return `${parts[0] ?? ''}${separator}${ELISION_MARK}${separator}${parts[parts.length - 1] ?? ''}`;
}

/**
 * Reads the agreed recommendation of a reply. Answers null when no heading of the agreed form, nor
 * any other form of its words, stands outside a fenced block; a problem when one does but the
 * recommendation cannot be read as the agreed form.
 */
function readRecommendation(replyText: string): RecommendationRead {
  const lines = replyText.split('\n');
  const headingLines = findHeadingLines(lines);
  const hasAnyHeading = (
    headingLines.recommended.length > 0 ||
    headingLines.alternatives.length > 0 ||
    headingLines.variants.length > 0
  );

  if (!hasAnyHeading) {
    return null;
  }

  if (headingLines.variants.length > 0) {
    const variantLine = (lines[headingLines.variants[0] ?? 0] ?? '').trim();
    const agreedHeadings = `${RECOMMENDED_HEADING} or ${ALTERNATIVES_HEADING}`;

    return { problem: `the heading "${variantLine}" is not written as ${agreedHeadings}` };
  }

  if (headingLines.recommended.length > 1 || headingLines.alternatives.length > 1) {
    return { problem: 'a heading appears more than once' };
  }

  const recommendedLineIndex = headingLines.recommended[0];

  if (recommendedLineIndex === undefined) {
    return { problem: `${ALTERNATIVES_HEADING} has no ${RECOMMENDED_HEADING} above it` };
  }

  const recommendedRead = readAgreedBlock(lines, recommendedLineIndex, RECOMMENDED_HEADING);

  if ('problem' in recommendedRead) {
    return recommendedRead;
  }

  const candidates: CommandCandidate[] = [{ steps: recommendedRead.block.steps, kind: 'recommended' }];
  let alternatives: RecommendationBlock | undefined;
  const alternativesLineIndex = headingLines.alternatives[0];

  if (alternativesLineIndex !== undefined) {
    if (alternativesLineIndex < recommendedLineIndex) {
      return { problem: `${ALTERNATIVES_HEADING} comes before ${RECOMMENDED_HEADING}` };
    }

    const alternativesRead = readAgreedBlock(lines, alternativesLineIndex, ALTERNATIVES_HEADING);

    if ('problem' in alternativesRead) {
      return alternativesRead;
    }

    for (const step of alternativesRead.block.steps) {
      addCandidate(candidates, { steps: [step], kind: 'alternative' });
    }

    alternatives = alternativesRead.block;
  }

  const lastLineIndex = (alternatives ?? recommendedRead.block).closingLineIndex;
  const isAtEnd = lines.slice(lastLineIndex + 1).every((line) => line.trim() === '');

  return {
    primary: recommendedRead.block,
    alternatives,
    recommendation: {
      candidates,
      textBefore: lines.slice(0, recommendedLineIndex).join('\n'),
      isAtEnd,
    },
  };
}

// Sorts the heading lines that stand outside fenced blocks: the two agreed headings, and lines that
// name either heading's words in some other form, such as `## 次の推奨コマンド`. A heading shown
// inside a fenced block, as in an example of the form, is not a heading of the reply.
function findHeadingLines(lines: readonly string[]): HeadingLines {
  const headingLines: HeadingLines = { recommended: [], alternatives: [], variants: [] };
  let openFenceMarker: string | null = null;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';
    const fenceMatch = FENCE_MARKER_PATTERN.exec(line);

    if (openFenceMarker !== null) {
      if (fenceMatch !== null && closesFence(line, fenceMatch[1] ?? '', openFenceMarker)) {
        openFenceMarker = null;
      }

      continue;
    }

    if (fenceMatch !== null) {
      openFenceMarker = fenceMatch[1] ?? null;
      continue;
    }

    const headingText = headingTextOf(line);
    const headingWords = headingText.replace(HEADING_BRACKETS_PATTERN, '');

    if (headingText === RECOMMENDED_HEADING) {
      headingLines.recommended.push(lineIndex);
    } else if (headingText === ALTERNATIVES_HEADING) {
      headingLines.alternatives.push(lineIndex);
    } else if (headingWords === RECOMMENDATION_HEADING_WORDS || headingWords === ALTERNATIVES_HEADING_WORDS) {
      headingLines.variants.push(lineIndex);
    }
  }

  return headingLines;
}

// Answers whether a line closes the fenced block its marker opened: the same character, at least as
// many of them, and nothing else on the line.
function closesFence(line: string, marker: string, openMarker: string): boolean {
  return marker[0] === openMarker[0] && marker.length >= openMarker.length && line.trim() === marker;
}

// The words of a line once the markdown a heading may carry is taken off: leading hashes, bold marks
// and a closing colon.
function headingTextOf(line: string): string {
  const withoutHashes = line.trim().replace(HEADING_HASHES_PATTERN, '');
  const withoutColon = withoutHashes.replace(HEADING_COLON_PATTERN, '').trim();
  const withoutBold = withoutColon.replace(HEADING_BOLD_PATTERN, '$2').trim();

  return withoutBold.replace(HEADING_COLON_PATTERN, '').trim();
}

/**
 * Reads the code block under an agreed heading: the next line that is not blank opens it, and every
 * line up to its closing fence is a command or blank. Answers why not, otherwise.
 */
function readAgreedBlock(lines: readonly string[], headingLineIndex: number, heading: string): AgreedBlockRead {
  let openingLineIndex = headingLineIndex + 1;

  while (openingLineIndex < lines.length && (lines[openingLineIndex] ?? '').trim() === '') {
    openingLineIndex += 1;
  }

  const openingMatch = FENCE_MARKER_PATTERN.exec(lines[openingLineIndex] ?? '');

  if (openingMatch === null) {
    return { problem: `${heading} is not followed by a fenced code block` };
  }

  const openingMarker = openingMatch[1] ?? '';
  const steps: CommandStep[] = [];

  for (let lineIndex = openingLineIndex + 1; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';
    const fenceMatch = FENCE_MARKER_PATTERN.exec(line);

    if (fenceMatch !== null && closesFence(line, fenceMatch[1] ?? '', openingMarker)) {
      return (
        steps.length > 0 ?
        { block: { steps, openingLineIndex, closingLineIndex: lineIndex } } :
        { problem: `the block under ${heading} holds no command` }
      );
    }

    const wholeLineMatch = WHOLE_LINE_PATTERN.exec(line);

    if (wholeLineMatch !== null) {
      steps.push(toCommandStep(wholeLineMatch));
    } else if (line.trim() !== '') {
      return { problem: `the block under ${heading} holds a line that is not a slash command: "${line.trim()}"` };
    }
  }

  return { problem: `the block under ${heading} is not closed` };
}

/**
 * Reads the code block right under a recommendation heading, the looser way. Answers null unless the
 * block is closed and holds nothing but commands, so a block still streaming or holding prose is
 * read like any other text.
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
      return (steps.length > 0 ? { steps, openingLineIndex, closingLineIndex: lineIndex } : null);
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
  return commandMatch[0].trimStart().startsWith('/') &&
    commandMatch[1] === CLEAR_COMMAND_NAME && commandMatch[2] === undefined;
}

// Turns a pattern's match into a step; both patterns capture the name, then the arguments.
function toCommandStep(commandMatch: RegExpExecArray | RegExpMatchArray): CommandStep {
  const step = { name: commandMatch[1] ?? '', commandArguments: commandMatch[2] ?? '' };
  return (commandMatch[0].trimStart().replace(/^`/, '').startsWith('$') ? { ...step, sigil: '$' } : step);
}

// Keeps the first of identical buttons, so a reply that repeats a command draws one.
function addCandidate(candidates: CommandCandidate[], candidate: CommandCandidate): void {
  const isAlreadyListed = candidates.some((listed) => formatButtonLabel(listed) === formatButtonLabel(candidate));

  if (!isAlreadyListed) {
    candidates.push(candidate);
  }
}
