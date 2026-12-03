// The band end to end on a mocked clock and an in-memory disk: polling the
// build files, the toast when a watched build ends, the records every display
// of a build must read the same way, and fetching usage under the shared
// cache's claim protocol.

import type { On } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

import { BUILD_STATUS_CASES, expectedPhaseOf, materializeCase } from './vendored-modules/unreal-toolbox/build-status-cases';

const ROOT = 'D:/Projects/Sample';
const HOME = 'D:/Profiles/Someone';
const CLAUDE_CACHE = `${HOME}/.adf/state/usage/claude.json`;
const RESULT = `${ROOT}/Saved/UnrealToolbox/last-build.json`;
const PROGRESS = `${ROOT}/Saved/UnrealToolbox/build-progress.json`;
const LOG = `${ROOT}/Saved/UnrealToolbox/last-build.log`;

const SESSION = { surface: 'terminal' as const, isInteractive: true, cwd: ROOT };

/** The in-memory disk and what the plugin did to the world. */
interface World {
  /** File contents by path. */
  files: Map<string, string>;

  /** Modification times by path. */
  modified: Map<string, number>;

  /** Writes in order. */
  writes: { path: string; text: string }[];

  /** URLs fetched. */
  fetched: string[];

  /** Toasts shown. */
  toasts: string[];

  /** Puts a file on the disk with a new modification time. */
  put: (path: string, text: string) => void;

  /** The surfaces the session draws on, as `$.session.surfaces()` answers. */
  surfaces: string[];
}

/** Answers the engine beneath the plugin; `usageStatus` is what the usage endpoint answers. */
function installWorld(on: On, usageStatus = 200): World {
  let tick = 0;
  const world: World = {
    files: new Map(),
    modified: new Map(),
    writes: [],
    fetched: [],
    toasts: [],
    put: (path, text) => {
      tick += 1;
      world.files.set(path, text);
      world.modified.set(path, tick);
    },
    surfaces: ['terminal'],
  };

  on('session.start', (_$, event) => ({ cwd: event.cwd }));
  on('session.surfaces', () => ({ value: world.surfaces as never }));
  on('session.attach', (_$, event) => ({ clientId: event.clientId }));
  on('session.detach', (_$, event) => ({ clientId: event.clientId }));
  on('session.root', () => ({ value: ROOT }));
  on('env.get', (_$, event) => ({ value: (event.name === 'USERPROFILE' ? HOME : undefined) }));
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('ui.invalidate', () => ({ value: undefined }));
  on('ui.toast', (_$, event) => {
    world.toasts.push(event.text);

    return { value: undefined };
  });

  // The engine hands paths over in the host's spelling (backslashes on Windows).
  const normalize = (path: string): string => path.replace(/\\/g, '/');

  on('fs.read', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (text === undefined ? { deny: `ENOENT: ${event.path}` } : { value: text });
  });
  on('fs.stat', (_$, event) => {
    const path = normalize(event.path);
    const text = world.files.get(path);

    return (
      text === undefined ?
      { deny: `ENOENT: ${event.path}` } :
      { value: { kind: 'file' as const, size: text.length, mtimeMs: world.modified.get(path) ?? 0, isLink: false } }
    );
  });
  on('fs.write', (_$, event) => {
    world.writes.push({ path: normalize(event.path), text: event.text });
    world.put(normalize(event.path), event.text);

    return { value: undefined };
  });
  on('session.authorize', () => ({ value: { handle: 'h1', kind: 'bearer' as const } }));
  on('http.fetch', (_$, event) => {
    world.fetched.push(event.url);
    const body = JSON.stringify({ five_hour: { utilization: 44, resets_at: 1_800_000_000 } });

    return {
      value: {
        status: usageStatus,
        ok: usageStatus === 200,
        headers: (usageStatus === 429 ? { 'retry-after': '281' } : {}) as Record<string, string>,
        text: body,
      },
    };
  });

  return world;
}

describe('build', () => {
  test('a watched build that finishes raises one toast', async ($, on) => {
    const clock = mock.clock(on, { now: Date.parse('2026-10-02T10:00:00+09:00') });
    const world = installWorld(on);
    world.put(RESULT, JSON.stringify({ state: 'running', started_at: '2026-10-02T10:00:00+09:00' }));
    world.put(PROGRESS, JSON.stringify({
      done: 1,
      total: 4,
      action: 'Compile A.cpp',
      updated_at: '2026-10-02T10:00:01+09:00',
    }));
    await $.session.start(SESSION);

    await clock.advance(2_000);
    const status = await $.command.run({ command: 'status-band', args: '', origin: { kind: 'composer' } } as never);
    expect(status.text).toContain('UE ▓▓▓░░░░░░░ 25% [1/4] Compile A.cpp · 0m02s');

    world.put(RESULT, JSON.stringify({
      state: 'completed',
      started_at: '2026-10-02T10:00:00+09:00',
      finished_at: '2026-10-02T10:00:03+09:00',
      succeeded: true,
      duration_seconds: 3,
    }));
    await clock.advance(2_000);
    await clock.advance(2_000);
    expect(world.toasts).toEqual(['UE ビルドが成功しました（0m03s）']);
  });

  test('a watched build that is stopped on purpose is announced as cancelled, not failed', async ($, on) => {
    const clock = mock.clock(on, { now: Date.parse('2026-10-02T10:00:00+09:00') });
    const world = installWorld(on);
    world.put(RESULT, JSON.stringify({ state: 'running', started_at: '2026-10-02T10:00:00+09:00', pid: 4321 }));
    await $.session.start(SESSION);
    await clock.advance(2_000);

    world.put(RESULT, JSON.stringify({
      state: 'completed',
      started_at: '2026-10-02T10:00:00+09:00',
      finished_at: '2026-10-02T10:00:03+09:00',
      succeeded: false,
      exit_code: null,
      error_count: 0,
      failure_stage: 'cancelled',
      cancelled: true,
      duration_seconds: 3,
    }));
    await clock.advance(2_000);
    expect(world.toasts).toEqual(['UE ビルドを取り消しました']);

    const drawn = textOf(await $.ui.render(BAND as never));
    expect(drawn).toContain('UE ■ build cancelled · 0m03s');
  });

  test('a result left from before the session raises no toast', async ($, on) => {
    const clock = mock.clock(on, { now: Date.parse('2026-10-02T10:00:10+09:00') });
    const world = installWorld(on);
    world.put(RESULT, JSON.stringify({
      state: 'completed',
      started_at: '2026-10-02T10:00:00+09:00',
      finished_at: '2026-10-02T10:00:05+09:00',
      succeeded: false,
      error_count: 2,
    }));
    await $.session.start(SESSION);

    await clock.advance(2_000);
    expect(world.toasts).toEqual([]);
  });
});

/** Collects the strings of a drawn tree. */
function textOf(node: unknown): string {
  if (typeof node === 'string') {
    return node;
  }

  if (typeof node !== 'object' || node === null) {
    return '';
  }

  const children = (node as { children?: readonly unknown[] }).children ?? [];

  return children.map((child) => textOf(child)).join('');
}

const BAND = {
  component: 'AbovePrompt' as const,
  surface: 'terminal' as const,
  requestId: 'band',
  viewport: { columns: 180, rows: 48, isFullscreen: true },
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 19 },
    view: {},
  },
};

describe('the records every display reads the same way', () => {
  const nowMs = Date.parse('2026-10-02T12:00:00+09:00');

  for (const testCase of BUILD_STATUS_CASES) {
    test(testCase.name, async ($, on) => {
      const clock = mock.clock(on, { now: nowMs });
      const world = installWorld(on);
      // The band cannot probe a process, so the PIDs only have to be numbers.
      const files = materializeCase(testCase, nowMs, { alive: 100, dead: 200 });
      world.put(RESULT, files.resultText);
      world.modified.set(RESULT, files.resultModifiedMs);
      if (files.progressText !== undefined) {
        world.put(PROGRESS, files.progressText);
        world.modified.set(PROGRESS, files.resultModifiedMs);
      }

      if (files.logText !== undefined && files.logModifiedMs !== undefined) {
        world.put(LOG, files.logText);
        world.modified.set(LOG, files.logModifiedMs);
      }

      await $.session.start(SESSION);
      await clock.advance(2_000);

      const status = await $.command.run({ command: 'status-band', args: '', origin: { kind: 'composer' } } as never);
      expect(status.text).toContain(`shown as ${expectedPhaseOf(testCase, false)}`);
    });
  }
});

describe('the band', () => {
  test('draws the build and the usage, and yields to a survey', async ($, on) => {
    const clock = mock.clock(on, { now: Date.parse('2026-10-02T10:00:00+09:00') });
    const world = installWorld(on);
    world.put(RESULT, JSON.stringify({ state: 'running', started_at: '2026-10-02T10:00:00+09:00' }));
    on('ui.render', () => ({ type: 'Text', children: ['engine'] }));
    await $.session.start(SESSION);
    await clock.advance(2_000);

    const drawn = textOf(await $.ui.render(BAND as never));
    expect(drawn).toContain('UE building · 0m02s');
    expect(drawn).toContain('5h ● 44%');

    const underSurvey = await $.ui.render({ ...BAND, props: { ...BAND.props, hasSurvey: true } } as never);
    expect(textOf(underSurvey)).toBe('engine');
  });
});

describe('usage', () => {
  test('a stale cache is claimed, fetched and written back', async ($, on) => {
    const clock = mock.clock(on, { now: 10_000_000 });
    const world = installWorld(on);
    world.put(CLAUDE_CACHE, JSON.stringify({ fetchedAt: 1_000, windows: [{ label: '5h', percent: 3 }], plan: 'max' }));
    await $.session.start(SESSION);
    await clock.settle();

    expect(world.fetched).toEqual(['https://api.anthropic.com/api/oauth/usage']);
    expect(JSON.parse(world.writes[0]?.text ?? '{}').claimedAt).toBe(10_000_000);
    const written = JSON.parse(world.files.get(CLAUDE_CACHE) ?? '{}');
    expect(written.windows[0].percent).toBe(44);
    expect(written.plan).toBe('max');
    expect(written.claimedAt).toBe(undefined);
  });

  test('a fresh cache or another fetcher\'s claim sends nothing', async ($, on) => {
    const clock = mock.clock(on, { now: 10_000_000 });
    const world = installWorld(on);
    world.put(CLAUDE_CACHE, JSON.stringify({ fetchedAt: 9_900_000, claimedAt: 9_990_000, windows: [] }));
    await $.session.start(SESSION);
    await clock.settle();

    expect(world.fetched).toEqual([]);
    expect(world.writes).toEqual([]);
  });

  test('a 429 backs off for as long as it says', async ($, on) => {
    const clock = mock.clock(on, { now: 10_000_000 });
    const world = installWorld(on, 429);
    await $.session.start(SESSION);
    await clock.settle();

    const written = JSON.parse(world.files.get(CLAUDE_CACHE) ?? '{}');
    expect(written.blockedUntil).toBe(10_000_000 + 281_000);
    await clock.advance(60_000);
    expect(world.fetched.length).toBe(1);
  });

  test('a VS Code session neither polls, fetches nor draws', async ($, on) => {
    const clock = mock.clock(on, { now: 10_000_000 });
    const world = installWorld(on);
    world.surfaces = [];
    world.put(RESULT, JSON.stringify({ state: 'running', started_at: '2026-10-02T10:00:00+09:00' }));
    on('ui.render', () => ({ type: 'Text', children: ['engine'] }));
    await $.session.start({ ...SESSION, surface: null, isInteractive: false });
    world.surfaces = ['vscode'];
    await $.session.attach({ surface: 'vscode', clientId: 'vscode:default' });
    await clock.advance(120_000);

    expect(world.fetched).toEqual([]);
    expect(world.writes).toEqual([]);
    const drawn = await $.ui.render({ ...BAND, surface: 'vscode' } as never);
    expect(textOf(drawn)).toBe('engine');
    const status = await $.command.run({ command: 'status-band', args: '', origin: { kind: 'composer' } } as never);
    expect(status.text).toContain('Surfaces: vscode; polling off');
  });

  test('a session starts polling when the desktop attaches and stops when it leaves', async ($, on) => {
    const clock = mock.clock(on, { now: 10_000_000 });
    const world = installWorld(on);
    world.surfaces = [];
    await $.session.start({ ...SESSION, surface: null, isInteractive: false });
    await clock.settle();
    expect(world.fetched).toEqual([]);

    world.surfaces = ['desktop'];
    await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' });
    await clock.settle();
    expect(world.fetched.length).toBe(1);

    world.surfaces = [];
    await $.session.detach({ surface: 'desktop', clientId: 'desktop:default', reason: 'detach' });
    const status = await $.command.run({ command: 'status-band', args: '', origin: { kind: 'composer' } } as never);
    expect(status.text).toContain('Surfaces: none; polling off');
  });

  test('fetching can be turned off', { options: { fetchUsage: false } }, async ($, on) => {
    const clock = mock.clock(on, { now: 10_000_000 });
    const world = installWorld(on);
    await $.session.start(SESSION);
    await clock.settle();

    expect(world.fetched).toEqual([]);
  });
});
