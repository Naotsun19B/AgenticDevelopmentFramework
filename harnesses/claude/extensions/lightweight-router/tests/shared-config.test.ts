// The settings live in one file in the framework's user data area, so a
// session started from the desktop app, the CLI or VS Code reads and writes
// the same values, even though $.store is kept per host.

import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';

const HOME = 'D:/Profiles/Someone';
const CONFIG_PATH = `${HOME}/.adf/config/lightweight-router.json`;
const PRESENTATION = { isFullscreen: false, columns: 120 };
const COMPOSER = { kind: 'composer' } as const;

/** The in-memory disk beneath the plugin. */
interface Disk {
  /** File contents by path, forward slashes. */
  files: Map<string, string>;

  /** Puts a file with a newer modification time, as another session's write would. */
  put: (path: string, text: string) => void;
}

/** Answers the engine beneath the plugin; `stored` seeds this host's $.store. */
function installWorld(on: On, stored: Record<string, unknown> = {}): Disk {
  let tick = 0;
  const modified = new Map<string, number>();
  const disk: Disk = {
    files: new Map(),
    put: (path, text) => {
      tick += 1;
      disk.files.set(path, text);
      modified.set(path, tick);
    },
  };
  const normalize = (path: string): string => path.replace(/\\/g, '/');

  mock.store(on, stored);
  mock.env(on, { USERPROFILE: HOME });
  mock.clock(on, { now: 1_700_000_000_000 });
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('ui.status', () => ({ value: undefined }));
  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('prompt.submit', (_$, event) => ({ text: event.text, context: event.context }));
  on('fs.exists', (_$, event) => ({ value: disk.files.has(normalize(event.path)) }));
  on('fs.read', (_$, event) => {
    const text = disk.files.get(normalize(event.path));

    return (text === undefined ? { deny: `ENOENT: ${event.path}` } : { value: text });
  });
  on('fs.stat', (_$, event) => {
    const path = normalize(event.path);
    const text = disk.files.get(path);

    return (
      text === undefined ?
      { deny: `ENOENT: ${event.path}` } :
      { value: { kind: 'file' as const, size: text.length, mtimeMs: modified.get(path) ?? 0, isLink: false } }
    );
  });
  on('fs.write', (_$, event) => {
    disk.put(normalize(event.path), event.text);

    return { value: undefined };
  });

  return disk;
}

/** Starts the session. */
async function start($: any): Promise<void> {
  await $.session.start({ cwd: '/work', surface: null, isInteractive: true });
}

/** Runs one of the router's commands and returns its text. */
async function command($: any, name: string, args = ''): Promise<string> {
  return (await $.command.run({ command: name, args, origin: COMPOSER, presentation: PRESENTATION })).text ?? '';
}

test('a setting is written to the shared file', async ($, on) => {
  const disk = installWorld(on);
  await start($);

  await command($, 'lr-mode', 'advisory');
  expect(JSON.parse(disk.files.get(CONFIG_PATH) ?? '{}')).toEqual({ mode: 'advisory', provider: 'haiku', guard: true });
});

test('a setting another session changed applies from the next prompt', async ($, on) => {
  const disk = installWorld(on);
  await start($);
  expect(await command($, 'lr-mode')).toContain('Mode: shadow');

  disk.put(CONFIG_PATH, JSON.stringify({ mode: 'off', provider: 'haiku', guard: false }));
  await $.prompt.submit({ text: 'next', wait: false, origin: COMPOSER });
  expect(await command($, 'lr-mode')).toContain('Mode: off');
  expect(await command($, 'lr-guard')).toContain('Turn-ending guard: off');
});

test('changing one setting keeps another changed elsewhere', async ($, on) => {
  const disk = installWorld(on);
  await start($);

  disk.put(CONFIG_PATH, JSON.stringify({ mode: 'advisory', provider: 'haiku', guard: true }));
  await command($, 'lr-guard', 'off');
  expect(JSON.parse(disk.files.get(CONFIG_PATH) ?? '{}')).toEqual({ mode: 'advisory', provider: 'haiku', guard: false });
});

test('the first run carries this host\'s stored setting into the file', async ($, on) => {
  const disk = installWorld(on, { config: { mode: 'off', provider: 'haiku', guard: true } });
  await start($);

  expect(JSON.parse(disk.files.get(CONFIG_PATH) ?? '{}').mode).toBe('off');
  expect(await command($, 'lr-mode')).toContain('Mode: off');
});

test('a broken file falls back to the defaults without being overwritten', async ($, on) => {
  const disk = installWorld(on);
  disk.put(CONFIG_PATH, '{ not json');
  await start($);

  expect(await command($, 'lr-mode')).toContain('Mode: shadow');
  expect(disk.files.get(CONFIG_PATH)).toBe('{ not json');
});

test('a command keeps the guard values a person tuned in the file', async ($, on) => {
  const disk = installWorld(on);
  await start($);

  const guardOptions = { timeoutMs: 2500, local: { model: 'another-model' } };
  disk.put(CONFIG_PATH, JSON.stringify({ mode: 'shadow', provider: 'local', guard: true, guardOptions }));
  await command($, 'lr-guard', 'off');
  expect(JSON.parse(disk.files.get(CONFIG_PATH) ?? '{}')).toEqual({
    mode: 'shadow',
    provider: 'local',
    guard: false,
    guardOptions,
  });
});

test('guard values equal to the defaults, or invalid, are not written back', async ($, on) => {
  const disk = installWorld(on);
  await start($);

  const guardOptions = { timeoutMs: 4000, confidenceMin: 9, local: { url: 'nowhere' } };
  disk.put(CONFIG_PATH, JSON.stringify({ mode: 'shadow', provider: 'haiku', guard: true, guardOptions }));
  await command($, 'lr-mode', 'off');
  expect(JSON.parse(disk.files.get(CONFIG_PATH) ?? '{}')).toEqual({ mode: 'off', provider: 'haiku', guard: true });
});
