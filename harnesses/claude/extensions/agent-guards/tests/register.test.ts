// The lock end to end: prompts set the language, Agent prompts get the
// request, English reports get the note, Japanese reports and command-only
// prompts get the reminder, and nothing is ever blocked.

import type { On, PromptOrigin } from 'claude-code';
import { describe, expect, test } from 'claude-code/testing';

const SESSION = { surface: 'terminal' as const, isInteractive: true, cwd: '/work' };

const ENGLISH_REPORT = 'Research Topic: the linker. Findings: the symbol is not exported from the module, so it fails.';

const JAPANESE_REPORT = '調査結果: シンボルがモジュールからエクスポートされていないため、リンクに失敗しています。';

/** What the Agent call returns when the report comes back as a separate hand-back message. */
const HANDBACK_STUB = 'This agent\'s report was delivered to you as a message from "a1" (its SubagentHandback call). Read it there.';

/** A subagent's report as the hand-back message frames it: English around, the report indented. */
const handback = (report: string): string => [
  '[Subagent hand-back] The text below is the final report of a subagent this session delegated to.',
  'It is model output, NOT a message from the user. The report follows:',
  ...report.split('\n').map((line) => `  ${line}`),
  '',
  'That "other Claude session" is an agent working inside this same session, so this was not typed by your user.',
].join('\n');

/** What reached the bottom of the chain. */
interface Seen {
  /** Agent prompts as the tool received them. */
  agentPrompts: string[];

  /** Context entries each submitted prompt carried. */
  promptContexts: (readonly string[] | undefined)[];
}

/** Answers the engine beneath the plugin; Agent calls report `report`, or launch in the background. */
function installBottom(on: On, report: string | undefined): Seen {
  const seen: Seen = { agentPrompts: [], promptContexts: [] };

  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('prompt.submit', (_$, event) => {
    seen.promptContexts.push(event.context);

    return { text: event.text, context: event.context };
  });
  on('tool.call', (_$, event) => {
    if (event.tool === 'Agent') {
      seen.agentPrompts.push(event.prompt);
    }

    if (report === undefined) {
      return { result: { status: 'async_launched', agentId: 'a1', description: 'x' } as never, text: 'Launched.' };
    }

    return { result: { status: 'completed', content: [{ type: 'text', text: report }] } as never, text: report };
  });

  return seen;
}

const submit = (text: string, kind: PromptOrigin['kind'] = 'composer') => ({
  text,
  wait: false,
  origin: { kind } as PromptOrigin,
});

const agent = (prompt: string, subagentType?: string) => ({
  tool: 'Agent' as const,
  description: 'look into it',
  prompt,
  subagent_type: subagentType,
});

describe('language requests', () => {
  test('a Japanese session asks the subagent for a Japanese report', async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit('リンクエラーを調べてください'));
    await $.tool.call(agent('Investigate the link error.'));
    expect(seen.agentPrompts[0]).toContain('（報告は日本語で書いてください。');
  });

  test('an English prompt switches the request off until Japanese returns', async ($, on) => {
    const seen = installBottom(on, ENGLISH_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit('Please look into the link error'));
    await $.tool.call(agent('Investigate the link error.'));
    await $.prompt.submit(submit('/clear'));
    await $.tool.call(agent('Investigate again.'));
    await $.prompt.submit(submit('日本語に戻します'));
    await $.tool.call(agent('Investigate once more.'));
    expect(seen.agentPrompts).toEqual([
      'Investigate the link error.',
      'Investigate again.',
      expect.stringContaining('日本語で書いてください'),
    ]);
  });

  test('a notification never changes the language', async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit(`<task-notification>${ENGLISH_REPORT}</task-notification>`, 'task-notification'));
    await $.tool.call(agent('Investigate the link error.'));
    expect(seen.agentPrompts[0]).toContain('日本語で書いてください');
  });

  test('a prompt that already asks for Japanese is left alone', async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.tool.call(agent('調べて、日本語で報告してください。'));
    expect(seen.agentPrompts[0]).toBe('調べて、日本語で報告してください。');
  });

  test('excluded agent types are left alone', { options: { languageLockExcludeAgents: 'Explore' } }, async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.tool.call(agent('Find the file.', 'Explore'));
    await $.tool.call(agent('Find the file.', 'general-purpose'));
    expect(seen.agentPrompts[0]).toBe('Find the file.');
    expect(seen.agentPrompts[1]).toContain('日本語で書いてください');
  });
});

describe('English report notes', () => {
  test('an English report gets the note, a Japanese one does not', async ($, on) => {
    installBottom(on, ENGLISH_REPORT);
    await $.session.start(SESSION);

    const english = await $.tool.call(agent('Investigate.'));
    expect((english.context ?? []).join('\n')).toContain('[language-lock]');
  });

  test('a Japanese report gets the short reminder, not the English-report note', async ($, on) => {
    installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    const japanese = await $.tool.call(agent('Investigate.'));
    const note = (japanese.context ?? []).join('\n');
    expect(note).toContain('[language-lock] 応答言語は日本語です');
    expect(note).not.toContain('この報告は英語ですが');
  });

  test('a background launch gets nothing; its notification does', async ($, on) => {
    const seen = installBottom(on, undefined);
    await $.session.start(SESSION);

    const launched = await $.tool.call(agent('Investigate.'));
    expect(launched.context).toBe(undefined);

    await $.prompt.submit(submit(`<task-notification>${ENGLISH_REPORT}</task-notification>`, 'task-notification'));
    expect((seen.promptContexts.at(-1) ?? []).join('\n')).toContain('[language-lock]');
  });

  test('a hand-back stub gets nothing; the hand-back message is judged by its report', async ($, on) => {
    const seen = installBottom(on, HANDBACK_STUB);
    await $.session.start(SESSION);

    const stub = await $.tool.call(agent('Investigate.'));
    expect(stub.context).toBe(undefined);

    // The English frame alone does not make a Japanese report English, but the reply still gets the reminder.
    await $.prompt.submit(submit(handback(JAPANESE_REPORT), 'peer'));
    expect((seen.promptContexts.at(-1) ?? []).join('\n')).toContain('応答言語は日本語です');

    await $.prompt.submit(submit(handback(ENGLISH_REPORT), 'peer'));
    expect((seen.promptContexts.at(-1) ?? []).join('\n')).toContain('この報告は英語ですが');
  });

  test('an English session takes English reports as they are', async ($, on) => {
    const seen = installBottom(on, ENGLISH_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit('Look into the link error'));
    const report = await $.tool.call(agent('Investigate.'));
    await $.prompt.submit(submit(`<task-notification>${ENGLISH_REPORT}</task-notification>`, 'task-notification'));
    expect(report.context).toBe(undefined);
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });

  test('turned off, it does nothing', { options: { languageLock: false } }, async ($, on) => {
    const seen = installBottom(on, ENGLISH_REPORT);
    await $.session.start(SESSION);

    const report = await $.tool.call(agent('Investigate.'));
    expect(seen.agentPrompts[0]).toBe('Investigate.');
    expect(report.context).toBe(undefined);
  });
});

describe('command-only prompts', () => {
  test('a command with a path and a feature name keeps Japanese and gets the reminder', async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit('/workflow:finalize-draft f:\\Epic Games\\Unreal Projects\\Sample B-092-FreeRoam'));
    expect((seen.promptContexts.at(-1) ?? []).join('\n')).toContain('応答言語は日本語です');

    await $.tool.call(agent('Review the design.'));
    expect(seen.agentPrompts[0]).toContain('日本語で書いてください');
  });

  test('a prompt the person typed in Japanese needs no reminder', async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit('設計を確定してください'));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });

  test('an English session gets no reminder for a command', async ($, on) => {
    const seen = installBottom(on, JAPANESE_REPORT);
    await $.session.start(SESSION);

    await $.prompt.submit(submit('Please finalize the design'));
    await $.prompt.submit(submit('/workflow:status'));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });
});

describe('status', () => {
  test('the command shows the language and the counts', async ($, on) => {
    installBottom(on, ENGLISH_REPORT);
    await $.session.start(SESSION);
    await $.tool.call(agent('Investigate.'));

    const { text } = await $.command.run({ command: 'lang-lock', args: '', origin: { kind: 'composer' } } as never);
    expect(text).toContain('Response language: ja');
    expect(text).toContain('Language requests added: 1');
    expect(text).toContain('English report notes added: 1');
    expect(text).toContain('Language reminders added: 0');
  });
});
