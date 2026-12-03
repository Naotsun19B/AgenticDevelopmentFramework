// Reading the build state files into what a display shows: the progress, the result,
// a build that stalled, and a build that waits for the engine.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/unreal-toolbox/tests/build-status.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildText,
  formatDuration,
  parseBuildProgress,
  parseBuildResult,
  shouldNotifyFinish,
  viewBuild,
} from '../core/build-status.ts';

const STARTED = '2026-10-02T10:00:00+09:00';
const STARTED_MS = Date.parse(STARTED);

const running = parseBuildResult(JSON.stringify({ schema: 1, state: 'running', started_at: STARTED }));

describe('build results', () => {
  test('a running build with progress shows the bar and the action', () => {
    const progress = parseBuildProgress(JSON.stringify({
      done: 612,
      total: 1180,
      action: 'Compile Foo.cpp',
      updated_at: '2026-10-02T10:04:00+09:00',
    }));
    assert.notEqual(running, undefined);
    const view = viewBuild(running!, progress, STARTED_MS + 252_000, 120_000);
    assert.equal(view?.phase, 'running');
    assert.equal(buildText(view!), 'UE ▓▓▓▓▓░░░░░ 51% [612/1180] Compile Foo.cpp · 4m12s');
  });

  test('progress from an earlier run is ignored', () => {
    const stale = parseBuildProgress(JSON.stringify({
      done: 99,
      total: 100,
      action: 'Link',
      updated_at: '2026-10-01T09:00:00+09:00',
    }));
    const view = viewBuild(running!, stale, STARTED_MS + 30_000, 120_000);
    assert.equal(buildText(view!), 'UE building · 0m30s');
  });

  test('a build that stopped moving or never ended is flagged', () => {
    const progress = parseBuildProgress(JSON.stringify({
      done: 1,
      total: 10,
      action: 'Compile',
      updated_at: '2026-10-02T10:01:00+09:00',
    }));
    assert.equal(viewBuild(running!, progress, STARTED_MS + 12 * 60_000, 120_000)?.phase, 'stalled');
    assert.equal(viewBuild(running!, undefined, STARTED_MS + 241 * 60_000, 120_000)?.phase, 'abandoned');
  });

  test('a finished build shows for a while, then disappears', () => {
    const failed = parseBuildResult(JSON.stringify({
      state: 'completed',
      started_at: STARTED,
      finished_at: '2026-10-02T10:03:10+09:00',
      succeeded: false,
      error_count: 3,
      failure_stage: 'compile',
      duration_seconds: 190,
      errors: ['A.cpp(1): error C2065', 7],
    }));
    assert.deepEqual(failed?.errors, ['A.cpp(1): error C2065']);
    const shown = viewBuild(failed!, undefined, STARTED_MS + 200_000, 120_000);
    assert.equal(buildText(shown!), 'UE ✖ build failed (3 errors) · 3m10s');
    assert.equal(viewBuild(failed!, undefined, STARTED_MS + 400_000, 120_000), undefined);
  });

  test('a post-build hook failure says so', () => {
    const hookFailed = parseBuildResult(JSON.stringify({
      state: 'completed',
      started_at: STARTED,
      finished_at: '2026-10-02T10:01:00+09:00',
      succeeded: false,
      failure_stage: 'post_build_hook',
    }));
    assert.ok(buildText(viewBuild(hookFailed!, undefined, STARTED_MS + 61_000, 120_000)!).includes('post-build hook'));
  });

  test('a build waiting for the engine says so instead of looking stuck', () => {
    const waiting = parseBuildResult(JSON.stringify({
      state: 'running',
      started_at: STARTED,
      engine_wait: {
        since: STARTED,
        updated_at: '2026-10-02T10:24:50+09:00',
        heartbeat_seconds: 20,
        holder_purpose: 'UnrealBuildTool (UE_5.8)',
        holder_progress: { done: 312, total: 519, action: 'Compile Foo.cpp', updated_at: STARTED },
      },
    }));
    const view = viewBuild(waiting!, undefined, STARTED_MS + 25 * 60_000, 120_000);
    assert.equal(view?.phase, 'waiting');
    assert.equal(buildText(view!), 'UE waiting for engine (holder 60% [312/519]) · 25m00s');
  });

  test('a wait whose heartbeat stopped is flagged', () => {
    const stopped = parseBuildResult(JSON.stringify({
      state: 'running',
      started_at: STARTED,
      engine_wait: { since: STARTED, updated_at: '2026-10-02T10:05:00+09:00', heartbeat_seconds: 20 },
    }));
    const view = viewBuild(stopped!, undefined, STARTED_MS + 25 * 60_000, 120_000);
    assert.equal(view?.phase, 'stalled');
    assert.equal(buildText(view!), 'UE waiting for engine · 25m00s · wait no longer updated');
    // Control: the same record two minutes after its last heartbeat is still a wait.
    assert.equal(viewBuild(stopped!, undefined, STARTED_MS + 7 * 60_000, 120_000)?.phase, 'waiting');
  });

  test('after the wait, stalls and age count from when compiling started', () => {
    const afterWait = parseBuildResult(JSON.stringify({
      state: 'running',
      started_at: STARTED,
      build_started_at: '2026-10-02T13:50:00+09:00',
    }));
    const compileStartedMs = Date.parse('2026-10-02T13:50:00+09:00');

    // Over four hours after build.py began, but only two minutes into compiling.
    const view = viewBuild(afterWait!, undefined, compileStartedMs + 120_000, 120_000);
    assert.equal(view?.phase, 'running');
    assert.equal(buildText(view!), 'UE building · 2m00s');

    const progress = parseBuildProgress(JSON.stringify({
      done: 1,
      total: 10,
      action: 'Compile',
      updated_at: '2026-10-02T13:51:00+09:00',
    }));
    assert.equal(viewBuild(afterWait!, progress, compileStartedMs + 12 * 60_000, 120_000)?.phase, 'stalled');
  });

  test('only a build recorded with notify: true has its end announced', () => {
    const completedWith = (extra: Record<string, unknown>) => parseBuildResult(JSON.stringify({
      state: 'completed',
      started_at: STARTED,
      finished_at: '2026-10-02T10:01:00+09:00',
      succeeded: true,
      ...extra,
    }));

    assert.equal(shouldNotifyFinish(completedWith({ notify: true })!), true);
    assert.equal(shouldNotifyFinish(completedWith({ notify: false })!), false);
    // Written by a build.py from before the field existed: not announced.
    assert.equal(shouldNotifyFinish(completedWith({})!), false);
    // Anything but a boolean is not read as a request.
    assert.equal(shouldNotifyFinish(completedWith({ notify: 'true' })!), false);
  });

  test('junk is not a build', () => {
    assert.equal(parseBuildResult('not json'), undefined);
    assert.equal(parseBuildResult('{"state":"weird","started_at":"x"}'), undefined);
    assert.equal(formatDuration(3_780_000), '1h03m');
  });
});
