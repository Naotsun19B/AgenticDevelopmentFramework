// Splits an assistant message into Markdown and fenced code blocks, and decides which
// code blocks are shell commands that the plugin can run in a terminal.

/** The shell a block's language names. */
export type ShellKind = 'powershell' | 'cmd' | 'bash' | 'sh' | 'zsh' | 'posix';

const SHELL_OF_LANGUAGE: Readonly<Record<string, ShellKind>> = {
  powershell: 'powershell',
  pwsh: 'powershell',
  ps1: 'powershell',
  ps: 'powershell',
  cmd: 'cmd',
  bat: 'cmd',
  batch: 'cmd',
  bash: 'bash',
  sh: 'sh',
  zsh: 'zsh',
  shell: 'posix',
};

export function shellKindOf(language: string): ShellKind | null {
  const key = language.toLowerCase();
  return (Object.hasOwn(SHELL_OF_LANGUAGE, key) ? SHELL_OF_LANGUAGE[key] : null);
}

export type Segment =
  | { type: 'markdown'; text: string }
  | {
      type: 'code';
      // The block's position among the message's code blocks.
      index: number;
      language: string;
      code: string;
      // The block with its fences, to draw it as Paseo draws code.
      raw: string;
    };

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;

/** Splits a message into Markdown runs and fenced code blocks, in order. */
export function splitMessage(text: string): Segment[] {
  const lines = text.split(/\r?\n/);
  const segments: Segment[] = [];
  let markdown: string[] = [];
  let codeIndex = 0;

  const flushMarkdown = (): void => {
    const joined = markdown.join('\n');
    if (joined.trim() !== '') {
      segments.push({ type: 'markdown', text: joined });
    }
    markdown = [];
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? '';
    const open = OPEN_FENCE.exec(line);
    const fence = open?.[1];
    if (open === null || fence === undefined || (fence.startsWith('`') && line.slice(open[0].length).includes('`'))) {
      markdown.push(line);
      continue;
    }

    const fenceChar = fence[0] ?? '`';
    const close = new RegExp(`^ {0,3}\\${fenceChar}{${fence.length},}\\s*$`);
    const body: string[] = [];
    let end = lineIndex + 1;
    while (end < lines.length && !close.test(lines[end] ?? '')) {
      body.push(lines[end] ?? '');
      end++;
    }

    // Leave incomplete examples and ordinary fences in their original Markdown context.
    const language = open[2] ?? '';
    if (end === lines.length || shellKindOf(language) === null || !body.join('\n').trim()) {
      markdown.push(lines.slice(lineIndex, end + 1).join('\n'));
      lineIndex = end;
      continue;
    }

    flushMarkdown();
    const closing = lines[end];
    segments.push({
      type: 'code',
      index: codeIndex++,
      language,
      code: body.join('\n'),
      raw: [line, ...body, closing].join('\n'),
    });
    lineIndex = end;
  }

  flushMarkdown();
  return segments;
}

/** True when the message holds at least one code block in a shell language. */
export function hasShellBlock(text: string): boolean {
  if (!text.includes('```') && !text.includes('~~~')) {
    return false;
  }
  return splitMessage(text).some((segment) => segment.type === 'code');
}
