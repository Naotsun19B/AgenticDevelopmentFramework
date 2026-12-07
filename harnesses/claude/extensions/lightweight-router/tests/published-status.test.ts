// The status file a display outside the session reads: where it is written, and
// how the files of sessions long gone get removed.

import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';

const HOME = 'D:/Profiles/Someone';
const STATUS_DIRECTORY = `${HOME}/.adf/state/lightweight-router/sessions`;
const STATUS_PATH = `${STATUS_DIRECTORY}/session-1.json`;
const RUNTIME_RECORD_PATH = `${HOME}/.adf/dist/runtime.json`;
const NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PRESENTATION = { isFullscreen: false, columns: 120 };
const COMPOSER = { kind: 'composer' } as const;

/** A status file another session left, by its name and how long ago it was written. */
interface LeftFile {
  /** The file's name. */
  name: string;

  /** Days since it was last written. */
  ageDays: number;
}

/** What the plugin did to the machine beneath it. */
interface World {
  /** File contents by path, forward slashes. */
  files: Map<string, string>;

  /** The commands run, each as its argument vector. */
  commands: string[][];

  /** Lets the queued status writes finish. */
  settle: () => Promise<void>;
}

/** Answers the engine beneath the plugin; `leftFiles` is what the status folder already holds. */
function installWorld(on: On, leftFiles: readonly LeftFile[] = []): World {
  const clock = mock.clock(on, { now: NOW_MS });
  const world: World = { files: new Map(), commands: [], settle: () => clock.advance(0) };
  const normalize = (path: string): string => path.replace(/\\/g, '/');

  mock.store(on);
  mock.env(on, { USERPROFILE: HOME });
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('ui.status', () => ({ value: undefined }));
  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('session.id', () => ({ value: 'session-1' }));
  on('fs.exists', (_$, event) => ({ value: world.files.has(normalize(event.path)) }));
  on('fs.read', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (text === undefined ? { deny: `ENOENT: ${event.path}` } : { value: text });
  });
  on('fs.stat', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (
      text === undefined ?
      { deny: `ENOENT: ${event.path}` } :
      { value: { kind: 'file' as const, size: text.length, mtimeMs: NOW_MS, isLink: false } }
    );
  });
  on('fs.write', (_$, event) => {
    world.files.set(normalize(event.path), event.text);

    return { value: undefined };
  });
  on('fs.list', (_$, event) => ({
    value: (
      normalize(event.path) === STATUS_DIRECTORY ?
      leftFiles.map((leftFile) => ({
        name: leftFile.name,
        kind: 'file' as const,
        size: 2,
        mtimeMs: NOW_MS - leftFile.ageDays * DAY_MS,
        isLink: false,
      })) :
      []
    ),
  }));
  on('process.run', (_$, event) => {
    world.commands.push([...event.argv]);

    return { value: { exitCode: 0, stdout: '{"removed": 1}\n', stderr: '' } };
  });

  return world;
}

/** Starts the session and lets its first status be written. */
async function start($: any, world: World): Promise<void> {
  await $.session.start({ cwd: '/work', surface: null, isInteractive: true });
  await world.settle();
}

test('the status goes to the session\'s file in the user data area', async ($, on) => {
  const world = installWorld(on);
  await start($, world);

  const status = JSON.parse(world.files.get(STATUS_PATH) ?? '{}');
  expect(status.session_id).toBe('session-1');
  expect(status.idle?.line).toContain('LR shadow');
});

test('files of sessions long gone are removed by the pack\'s script, once', async ($, on) => {
  const world = installWorld(on, [{ name: 'old-session.json', ageDays: 15 }, { name: 'session-1.json', ageDays: 0 }]);
  await start($, world);

  await $.command.run({ command: 'lr-mode', args: 'advisory', origin: COMPOSER, presentation: PRESENTATION });
  await world.settle();
  expect(world.commands).toEqual([
    ['python', `${HOME}/.adf/bin/adf_launch.py`, 'lightweight-router', 'scripts/prune_sessions.py'],
  ]);
});

test('the pack\'s script runs on the Python command the deploy recorded', async ($, on) => {
  const world = installWorld(on, [{ name: 'old-session.json', ageDays: 15 }]);
  world.files.set(RUNTIME_RECORD_PATH, '{\n  "python": "python3"\n}\n');
  await start($, world);

  expect(world.commands).toEqual([
    ['python3', `${HOME}/.adf/bin/adf_launch.py`, 'lightweight-router', 'scripts/prune_sessions.py'],
  ]);
});

test('a record without a usable Python command leaves it at python', async ($, on) => {
  const world = installWorld(on, [{ name: 'old-session.json', ageDays: 15 }]);
  world.files.set(RUNTIME_RECORD_PATH, '{"python": ""}');
  await start($, world);

  expect(world.commands).toEqual([
    ['python', `${HOME}/.adf/bin/adf_launch.py`, 'lightweight-router', 'scripts/prune_sessions.py'],
  ]);
});

test('nothing is run while no file is old', async ($, on) => {
  const world = installWorld(on, [{ name: 'other-session.json', ageDays: 13 }]);
  await start($, world);

  expect(world.commands).toEqual([]);
});
