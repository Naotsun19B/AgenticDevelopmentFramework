// What the language lock needs to know about this harness: the note it leaves
// beside an English report, the frame the harness puts around a subagent's
// hand-back, and the exclusion setting. The language decisions themselves come
// from the pack. Pure functions; the hook module owns the state and the engine calls.

/** Added beside an English report so the next answer stays in Japanese. */
export const ENGLISH_REPORT_NOTE = (
  '[language-lock] この報告は英語ですが、ユーザーの直近メッセージは日本語です。' +
  '応答は日本語で書いてください。'
);

/**
 * Added beside a Japanese report, a notification and a prompt that is only a
 * command, while the session answers in Japanese. Measured on a session that
 * drifted: the reports were already Japanese, but the English frame around them,
 * English notifications, and a person who only pressed command buttons left
 * nothing Japanese in the newest context, and the progress lines turned English.
 */
export const LANGUAGE_REMINDER_NOTE = (
  '[language-lock] 応答言語は日本語です。報告・通知・コマンドが英語の形でも、' +
  '途中の短い進捗の文を含めて日本語で書いてください。'
);

/** The line a hand-back frame puts right before the subagent's report. */
const HANDBACK_REPORT_MARKER = 'The report follows:';

/** How far the harness indents every line of a hand-back report. */
const HANDBACK_INDENT = '  ';

/**
 * The Agent result the harness leaves when the report itself comes back as a
 * separate hand-back message; the text is the harness's, not the subagent's.
 */
const HANDBACK_STUB = /^\s*This agent's report was delivered to you as a message from /;

/** Returns whether an Agent result is only the pointer to a hand-back message. */
export function isHandbackStub(text: string): boolean {
  return HANDBACK_STUB.test(text);
}

/**
 * Returns the report inside a hand-back frame: the indented lines after the
 * marker, unindented. The frame and anything after the report are the
 * harness's English and would make every report look English. A message
 * without the frame comes back whole.
 */
export function reportBodyOf(text: string): string {
  const markerIndex = text.indexOf(HANDBACK_REPORT_MARKER);
  if (markerIndex < 0) {
    return text;
  }

  // The first piece is the rest of the marker's own line.
  const followingLines = text.slice(markerIndex + HANDBACK_REPORT_MARKER.length).split('\n').slice(1);
  const reportLines: string[] = [];
  for (const line of followingLines) {
    if (line.trim() !== '' && !line.startsWith(HANDBACK_INDENT)) {
      break;
    }

    reportLines.push(line.slice(HANDBACK_INDENT.length));
  }

  return reportLines.join('\n');
}

/** Splits the comma-separated exclusion setting into agent types. */
export function parseAgentList(value: string): string[] {
  return value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}
