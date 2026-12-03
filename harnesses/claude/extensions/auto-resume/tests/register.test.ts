// Auto-resume end to end on a mocked clock: a failed turn schedules a resume,
// the prompt goes in when the wait is over, and people, commands and limits
// stop it.

import type { On, PromptOrigin } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

const SESSION = { surface: 'terminal' as const, isInteractive: true, cwd: '/work' };

/** What reached the bottom of the chain. */
interface Seen {
  /** Prompts that entered the session, with where they came from. */
  prompts: { text: string; origin: string }[];

  /** Toasts shown. */
  toasts: string[];
}

/** Answers the engine beneath the plugin. */
function installBottom(on: On): Seen {
  const seen: Seen = { prompts: [], toasts: [] };

  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('ui.toast', (_$, event) => {
    seen.toasts.push(event.text);

    return { value: undefined };
  });
  on('prompt.submit', (_$, event) => {
    seen.prompts.push({ text: event.text, origin: event.origin.kind });

    return { text: event.text };
  });
  on('turn.complete', () => ({ text: '' }));
  on('classic.StopFailure', () => ({}));

  return seen;
}

const turnEnd = (reason: 'answer' | 'error' | 'aborted', agentId?: string) => ({
  answer: '',
  durationMs: 1000,
  isAborted: reason === 'aborted',
  turnId: 't1',
  reason,
  agentId,
});

const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' } as PromptOrigin });

const command = (args: string) => ({ command: 'auto-resume', args, origin: { kind: 'composer' } }) as never;

describe('scheduling', () => {
  test('an overload resumes after the first wait', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    expect(seen.toasts[0]).toContain('60 秒後に自動で再開します（1/3）');

    await clock.advance(59_000);
    expect(seen.prompts).toEqual([]);
    await clock.advance(1_000);
    expect(seen.prompts.length).toBe(1);
    expect(seen.prompts[0]?.text).toContain('API エラー（overloaded）');
    expect(seen.prompts[0]?.origin).toBe('plugin');
  });

  test('the two events pair in either order', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.turn.complete(turnEnd('error'));
    await $.classic.StopFailure({ error: 'server_error' });
    await clock.advance(60_000);
    expect(seen.prompts.length).toBe(1);
  });

  test('failures that a retry cannot fix are left alone', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'rate_limit' });
    await $.turn.complete(turnEnd('error'));
    await $.classic.StopFailure({ error: 'authentication_failed' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(3_600_000);
    expect(seen.prompts).toEqual([]);
  });

  test('a subagent error or an interrupt schedules nothing', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error', 'worker-1'));
    await $.turn.complete(turnEnd('aborted'));
    await clock.advance(3_600_000);
    expect(seen.prompts).toEqual([]);
  });

  test('a stale failure does not pair with a later error', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await clock.advance(31_000);
    await $.turn.complete(turnEnd('error'));
    await clock.advance(3_600_000);
    expect(seen.prompts).toEqual([]);
  });
});

describe('cancelling', () => {
  test('a typed prompt drops the pending resume', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await $.prompt.submit(typed('続けてください'));
    await clock.advance(600_000);
    expect(seen.prompts.map((prompt) => prompt.origin)).toEqual(['composer']);
  });

  test('the cancel command drops it, and off stops new ones', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    expect((await $.command.run(command('cancel'))).text).toContain('cancelled');
    await $.command.run(command('off'));
    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(3_600_000);
    expect(seen.prompts).toEqual([]);
  });
});

describe('limits', () => {
  test('gives up after three in a row, and an answer resets the count', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    const failOnce = async (): Promise<void> => {
      await $.classic.StopFailure({ error: 'overloaded' });
      await $.turn.complete(turnEnd('error'));
      await clock.advance(600_000);
    };

    await failOnce();
    await failOnce();
    await failOnce();
    expect(seen.prompts.length).toBe(3);
    await failOnce();
    expect(seen.prompts.length).toBe(3);
    expect(seen.toasts.at(-1)).toContain('手動で再開してください');

    await $.turn.complete(turnEnd('answer'));
    await failOnce();
    expect(seen.prompts.length).toBe(4);
  });

  test('the waits grow with each resume in a row', async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(60_000);
    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(179_000);
    expect(seen.prompts.length).toBe(1);
    await clock.advance(1_000);
    expect(seen.prompts.length).toBe(2);
  });

  test('the hourly cap holds even when answers reset the run', { options: { maxPerHour: 2 } }, async ($, on) => {
    const clock = mock.clock(on);
    const seen = installBottom(on);
    await $.session.start(SESSION);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await $.classic.StopFailure({ error: 'overloaded' });
      await $.turn.complete(turnEnd('error'));
      await clock.advance(60_000);
      await $.turn.complete(turnEnd('answer'));
    }

    expect(seen.prompts.length).toBe(2);
  });
});

describe('status', () => {
  test('the command shows what is pending and what happened', async ($, on) => {
    mock.clock(on);
    installBottom(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    const { text } = await $.command.run(command(''));
    expect(text).toContain('Pending: overloaded, in 60 s');
    expect(text).toContain('overloaded: scheduled in 60 s');
  });
});

describe('published status', () => {
  // The commands the plugin ran, each as its argument vector.
  let commands: string[][] = [];

  /** Answers the environment and session ID, and keeps every file written and command run. */
  function installFiles(
    on: Parameters<typeof installBottom>[0],
    environment: Record<string, string> = { USERPROFILE: 'D:\\Profiles\\tester' },
  ): Map<string, string> {
    const files = new Map<string, string>();
    commands = [];
    on('env.get', (_$, event) => ({ value: environment[event.name] }));
    on('session.id', () => ({ value: 'session-1' }));
    on('fs.write', (_$, event) => {
      files.set(event.path, event.text);

      return { value: undefined };
    });
    on('process.run', (_$, event) => {
      commands.push([...event.argv]);

      return { value: { exitCode: 0, stdout: '{"removed": 0}\n', stderr: '' } };
    });

    return files;
  }

  // Where the file lands, with forward slashes: the engine hands the path on in the platform's own separators.
  const STATUS_PATH = 'D:/Profiles/tester/.adf/state/auto-resume/sessions/session-1.json';

  /** The status file as last written at a path, parsed. */
  const readStatus = (files: Map<string, string>, statusPath: string = STATUS_PATH): Record<string, unknown> => {
    const entry = [...files].find(([path]) => path.replace(/\\/g, '/') === statusPath);

    return JSON.parse(entry?.[1] ?? '{}');
  };

  test('a run of failures is published as waiting, then idle once an answer ends it', async ($, on) => {
    const clock = mock.clock(on);
    installBottom(on);
    const files = installFiles(on);
    await $.session.start(SESSION);

    await $.turn.complete(turnEnd('answer'));
    expect(files.size).toBe(0);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(0);
    const first = readStatus(files);
    expect(first.phase).toBe('waiting');
    expect(first.label).toBe('overloaded');
    expect(first.attempt).toBe(1);
    expect(typeof first.streak_started_at).toBe('string');

    await clock.advance(60_000);
    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(0);
    const second = readStatus(files);
    expect(second.phase).toBe('waiting');
    expect(second.attempt).toBe(2);
    expect(second.streak_started_at).toBe(first.streak_started_at);

    await clock.advance(180_000);
    await $.turn.complete(turnEnd('answer'));
    await clock.advance(0);
    expect(readStatus(files).phase).toBe('idle');
  });

  test('the limit is published as given up', { options: { maxConsecutive: 1 } }, async ($, on) => {
    const clock = mock.clock(on);
    installBottom(on);
    const files = installFiles(on);
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(60_000);
    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(0);
    expect(readStatus(files).phase).toBe('gave_up');
  });

  test('the file follows the user data area when it is moved', async ($, on) => {
    const clock = mock.clock(on);
    installBottom(on);
    const files = installFiles(on, { USERPROFILE: 'D:\\Profiles\\tester', ADF_HOME: 'E:\\Data\\adf' });
    await $.session.start(SESSION);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(0);
    expect(readStatus(files, 'E:/Data/adf/state/auto-resume/sessions/session-1.json').phase).toBe('waiting');
  });

  test('old files are removed by the pack, once, and only in a session that failed', async ($, on) => {
    const clock = mock.clock(on);
    installBottom(on);
    installFiles(on);
    await $.session.start(SESSION);

    await $.turn.complete(turnEnd('answer'));
    await clock.advance(0);
    expect(commands).toEqual([]);

    await $.classic.StopFailure({ error: 'overloaded' });
    await $.turn.complete(turnEnd('error'));
    await clock.advance(60_000);
    await $.turn.complete(turnEnd('answer'));
    await clock.advance(0);
    expect(commands).toEqual([
      ['python', 'D:/Profiles/tester/.adf/bin/adf_launch.py', 'auto-resume', 'scripts/prune_sessions.py'],
    ]);
  });
});
