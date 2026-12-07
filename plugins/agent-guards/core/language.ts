// Language decisions shared by every guard that keeps an agent answering in the
// person's language: which language the person last wrote in, whether a report
// reads as English, and the line that asks a delegated agent for a Japanese report.
//
// Pure functions with no imports, so that the file can be copied as it is into
// any host (a harness hook module, an editor extension) and tested without one.
//
// The hook scripts of the pack decide the same things in `scripts/response_language.py`.
// The two are held to the same answers by the cases in `tests/language-vectors.json`,
// which both test suites run. Change a pattern here and there together.

/** The language an agent must answer in. */
export type ResponseLanguage = 'ja' | 'en';

/** Appended to a delegated agent's prompt while the session answers in Japanese. */
export const LANGUAGE_REQUEST_LINE = '（報告は日本語で書いてください。コード・識別子・ログの引用は原文のままで構いません。）';

/** Fewer letters than this is too little text to call a report English. */
const MIN_LETTERS_TO_JUDGE = 40;

/** Hiragana, katakana, and the CJK unified ideographs with their extension A. */
const JAPANESE_CHARACTER = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g;

/** ASCII letters, the other side of the ratio. */
const LATIN_LETTER = /[A-Za-z]/g;

/** A run of Latin letters long enough to be a word rather than a stray symbol. */
const LATIN_WORD = /[A-Za-z]{2,}/;

/**
 * Markup a harness wraps around what the person typed, or adds next to it.
 * Removed with its content: none of it is the person's own prose.
 */
const HARNESS_BLOCK = new RegExp(
  '<(system-reminder|ide_selection|ide_opened_file|command-name|command-message|command-args|' +
    'local-command-stdout|local-command-stderr|pasted_content)\\b[^>]*>[\\s\\S]*?</\\1[^>]*>',
  'g',
);

/** A line a harness writes into the person's turn by itself. */
const HARNESS_LINE = /^\[Request interrupted[^\]]*\]\s*$/gm;

/** An instruction already in a prompt that asks for a Japanese report. */
const JAPANESE_REPORT_REQUEST = /日本語で(?:報告|返|書|回答|答|出力|まとめ|記述)/;

/**
 * Removes the parts of a message that do not show which language its author
 * writes in: what a harness added, pasted blocks, code, quotes, file mentions
 * and a leading command.
 */
export function proseOf(text: string): string {
  return text
    .replace(HARNESS_BLOCK, ' ')
    .replace(HARNESS_LINE, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^\s*>.*$/gm, ' ')
    .replace(/@"[^"]*"|@\S+/g, ' ')
    .replace(LEADING_COMMAND_LINE, (_line: string, commandArguments: string) => ` ${wordsOfArguments(commandArguments)}`)
    .trim();
}

/**
 * A command at the very start of a message, with the rest of its line (its arguments). Claude Code
 * and Antigravity start a command with a slash; Codex starts a skill with a dollar sign (`$workflow:status`).
 */
const LEADING_COMMAND_LINE = /^\s*[/$][\w:-]+([^\n]*)/;

/**
 * An argument word that is a path, a quoted value or an identifier rather than
 * prose: it holds a digit or a symbol, or a capital inside the word. Command
 * buttons pass paths and feature names such as "B-092-FreeRoam", whose Latin
 * letters say nothing about the language the person writes in.
 */
const IDENTIFIER_LIKE = /[\d_\-/\\:.@"']|[a-z][A-Z]/;

/** Returns the arguments of a leading command without the words that are paths or identifiers. */
function wordsOfArguments(commandArguments: string): string {
  return commandArguments
    .split(/\s+/)
    .filter((word) => !IDENTIFIER_LIKE.test(word))
    .join(' ');
}

/**
 * Decides the response language from a prompt the person wrote, or returns
 * undefined when nothing is left to judge by: only a command, code, or symbols.
 */
export function detectPromptLanguage(text: string): ResponseLanguage | undefined {
  const prose = proseOf(text);
  if (prose.match(JAPANESE_CHARACTER) !== null) {
    return 'ja';
  }

  return (LATIN_WORD.test(prose) ? 'en' : undefined);
}

/**
 * Returns whether a report reads as English: long enough to judge, with
 * Japanese characters below the given share of its letters.
 */
export function isEnglishReport(text: string, japaneseRatioThreshold: number): boolean {
  const prose = proseOf(text);
  const japaneseCount = (prose.match(JAPANESE_CHARACTER) ?? []).length;
  const latinCount = (prose.match(LATIN_LETTER) ?? []).length;
  const letterCount = japaneseCount + latinCount;
  if (letterCount < MIN_LETTERS_TO_JUDGE) {
    return false;
  }

  return japaneseCount / letterCount < japaneseRatioThreshold;
}

/** Returns whether a prompt already asks for a Japanese report. */
export function hasLanguageRequest(prompt: string): boolean {
  return JAPANESE_REPORT_REQUEST.test(prompt);
}

/** Appends the language request to a delegated agent's prompt. */
export function withLanguageRequest(prompt: string): string {
  return `${prompt.trimEnd()}\n\n${LANGUAGE_REQUEST_LINE}`;
}
