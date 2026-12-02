// Language decisions shared by every guard that keeps an agent answering in the
// person's language: which language the person last wrote in, whether a report
// reads as English, and the line that asks a delegated agent for a Japanese report.
//
// Pure functions with no imports, so that the file can be copied as it is into
// any host (a harness hook module, an editor extension) and tested without one.

/** The language an agent must answer in. */
export type ResponseLanguage = 'ja' | 'en';

/** Appended to a delegated agent's prompt while the session answers in Japanese. */
export const LANGUAGE_REQUEST_LINE = '（報告は日本語で書いてください。コード・識別子・ログの引用は原文のままで構いません。）';

/** Fewer letters than this is too little text to call a report English. */
const MIN_LETTERS_TO_JUDGE = 40;

/** Hiragana, katakana and the CJK unified ideographs. */
const JAPANESE_CHARACTER = /[぀-ヿ一-鿿]/g;

/** ASCII letters, the other side of the ratio. */
const LATIN_LETTER = /[A-Za-z]/g;

/** An instruction already in a prompt that asks for a Japanese report. */
const JAPANESE_REPORT_REQUEST = /日本語で(?:報告|返|書|回答|答|出力|まとめ|記述)/;

/**
 * Removes the parts of a message that do not show which language its author
 * writes in: pasted blocks, code, quotes, file mentions and a leading slash command.
 */
export function proseOf(text: string): string {
  return text
    .replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content[^>]*>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^\s*>.*$/gm, ' ')
    .replace(/@"[^"]*"|@\S+/g, ' ')
    .replace(/^\s*\/[\w:-]+/, ' ')
    .trim();
}

/**
 * Decides the response language from a prompt the person wrote, or returns
 * undefined when nothing but a command or code is left to judge by.
 */
export function detectPromptLanguage(text: string): ResponseLanguage | undefined {
  const prose = proseOf(text);
  if (prose === '') {
    return undefined;
  }

  return (prose.match(JAPANESE_CHARACTER) === null ? 'en' : 'ja');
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
