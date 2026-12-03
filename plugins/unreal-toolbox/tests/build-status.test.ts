// Reading the build state files into what a display shows: the progress, the result,
// a build that stalled, a build that waits for the engine, a build whose process is
// gone, and the table of records every display must read the same way.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --test plugins/unreal-toolbox/tests/build-status.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildText,
  buildToast,
  DEFAULT_ABANDONED_AFTER_MS,
  DEFAULT_STALLED_AFTER_MS,
  formatDuration,
  isLivePhase,
  isWriterAlive,
  parseBuildProgress,
  parseBuildResult,
  shouldNotifyFinish,
  viewBuild,
} from '../core/build-status.js';
import { BUILD_STATUS_CASES, expectedPhaseOf, materializeCase } from './build-status-cases.js';

const STARTED = '2026-10-02T10:00:00+09:00';
const STARTED_MS = Date.parse(STARTED);
const MINUTE_MS = 60_000;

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
    assert.equal(viewBuild(running!, progress, STARTED_MS + 12 * MINUTE_MS, 120_000)?.phase, 'stalled');
    assert.equal(viewBuild(running!, undefined, STARTED_MS + 241 * MINUTE_MS, 120_000)?.phase, 'abandoned');
  });

  test('a build with no progress line yet stalls on silence, not on its age', () => {
    // The log moved a minute ago: still busy before UBT plans its actions.
    const busy = viewBuild(running!, undefined, STARTED_MS + 15 * MINUTE_MS, 120_000, {
      lastActivityMs: STARTED_MS + 14 * MINUTE_MS,
    });
    assert.equal(busy?.phase, 'running');
    assert.equal(busy?.silentMs, MINUTE_MS);

    // Nothing since it started: held up before its first progress line.
    const silent = viewBuild(running!, undefined, STARTED_MS + 15 * MINUTE_MS, 120_000, {
      lastActivityMs: STARTED_MS,
    });
    assert.equal(silent?.phase, 'stalled');
    assert.equal(buildText(silent!), 'UE building · 15m00s · no progress for 10m+');

    // The window is inclusive, and a display may set its own.
    assert.equal(viewBuild(running!, undefined, STARTED_MS + DEFAULT_STALLED_AFTER_MS, 120_000)?.phase, 'stalled');
    const patient = viewBuild(running!, undefined, STARTED_MS + 15 * MINUTE_MS, 120_000, {}, {
      stalledAfterMs: 20 * MINUTE_MS,
    });
    assert.equal(patient?.phase, 'running');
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
    // A display that keeps every result passes Infinity.
    assert.equal(viewBuild(failed!, undefined, STARTED_MS + 400 * MINUTE_MS, Infinity)?.phase, 'failed');
  });

  test('a post-build hook failure says so', () => {
    const hookFailed = parseBuildResult(JSON.stringify({
      state: 'completed',
      started_at: STARTED,
      finished_at: '2026-10-02T10:01:00+09:00',
      succeeded: false,
      failure_stage: 'post_build_hook',
    }));
    const view = viewBuild(hookFailed!, undefined, STARTED_MS + 61_000, 120_000);
    assert.equal(view?.isHookFailure, true);
    assert.ok(buildText(view!).includes('post-build hook'));
    assert.equal(buildToast(view!), 'UE ビルドが失敗しました（ビルド後フック）');
  });

  test('a build stopped on purpose is cancelled, not failed', () => {
    const cancelled = parseBuildResult(JSON.stringify({
      state: 'completed',
      started_at: STARTED,
      finished_at: '2026-10-02T10:02:00+09:00',
      succeeded: false,
      exit_code: null,
      error_count: 0,
      failure_stage: 'cancelled',
      cancelled: true,
      duration_seconds: 120,
    }));
    assert.equal(cancelled?.isCancelled, true);
    const view = viewBuild(cancelled!, undefined, STARTED_MS + 121_000, 120_000);
    assert.equal(view?.phase, 'cancelled');
    assert.equal(view?.errorCount, undefined);
    assert.equal(buildText(view!), 'UE ■ build cancelled · 2m00s');
    assert.equal(buildToast(view!), 'UE ビルドを取り消しました');
    // Only `true` counts: a record without the field is a plain failure.
    const plainFailure = parseBuildResult(JSON.stringify({ state: 'completed', started_at: STARTED, cancelled: 'yes' }));
    assert.equal(plainFailure?.isCancelled, false);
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
    const view = viewBuild(waiting!, undefined, STARTED_MS + 25 * MINUTE_MS, 120_000);
    assert.equal(view?.phase, 'waiting');
    assert.equal(buildText(view!), 'UE waiting for engine (holder 60% [312/519]) · 25m00s');
  });

  test('a wait whose heartbeat stopped is flagged', () => {
    const stopped = parseBuildResult(JSON.stringify({
      state: 'running',
      started_at: STARTED,
      engine_wait: { since: STARTED, updated_at: '2026-10-02T10:05:00+09:00', heartbeat_seconds: 20 },
    }));
    const view = viewBuild(stopped!, undefined, STARTED_MS + 25 * MINUTE_MS, 120_000);
    assert.equal(view?.phase, 'stalled');
    assert.equal(view?.silentMs, 20 * MINUTE_MS);
    assert.equal(buildText(view!), 'UE waiting for engine · 25m00s · wait no longer updated');
    // Control: the same record two minutes after its last heartbeat is still a wait.
    assert.equal(viewBuild(stopped!, undefined, STARTED_MS + 7 * MINUTE_MS, 120_000)?.phase, 'waiting');
  });

  test('a wait states its heartbeat limit: six missed beats, never under three minutes', () => {
    const waitWithBeat = (heartbeatSeconds: number | undefined, silentMinutes: number) => {
      const record = parseBuildResult(JSON.stringify({
        state: 'running',
        started_at: STARTED,
        engine_wait: {
          since: STARTED,
          updated_at: STARTED,
          ...(heartbeatSeconds === undefined ? {} : { heartbeat_seconds: heartbeatSeconds }),
        },
      }));
      return viewBuild(record!, undefined, STARTED_MS + silentMinutes * MINUTE_MS, 120_000)?.phase;
    };

    assert.equal(waitWithBeat(20, 2.9), 'waiting');
    assert.equal(waitWithBeat(20, 3), 'stalled');
    assert.equal(waitWithBeat(60, 5.9), 'waiting');
    assert.equal(waitWithBeat(60, 6), 'stalled');
    assert.equal(waitWithBeat(undefined, 3), 'stalled');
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
    assert.equal(viewBuild(afterWait!, progress, compileStartedMs + 12 * MINUTE_MS, 120_000)?.phase, 'stalled');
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

describe('a build whose process is gone', () => {
  test('a dead writer ends a running build, a wait included', () => {
    const view = viewBuild(running!, undefined, STARTED_MS + 5 * MINUTE_MS, 120_000, { isWriterAlive: false });
    assert.equal(view?.phase, 'interrupted');
    assert.equal(buildText(view!), 'UE ? build interrupted after 5m00s (its process is gone)');
    assert.equal(isLivePhase(view!.phase), false);
  });

  test('a known end stops the time and limits how long it is shown', () => {
    const observation = { isWriterAlive: false, recordChangedMs: STARTED_MS + 2 * MINUTE_MS };
    const view = viewBuild(running!, undefined, STARTED_MS + 5 * MINUTE_MS, 60 * MINUTE_MS, observation);
    assert.equal(view?.elapsedMs, 2 * MINUTE_MS);
    assert.equal(viewBuild(running!, undefined, STARTED_MS + 63 * MINUTE_MS, 60 * MINUTE_MS, observation), undefined);
  });

  test('without a known end it stays shown and its time keeps counting', () => {
    const view = viewBuild(running!, undefined, STARTED_MS + 300 * MINUTE_MS, 120_000);
    assert.equal(view?.phase, 'abandoned');
    assert.equal(view?.elapsedMs, 300 * MINUTE_MS);
    assert.equal(DEFAULT_ABANDONED_AFTER_MS, 240 * MINUTE_MS);
  });

  test('the writer probe: alive, gone, unreadable, or not named', () => {
    const throwing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };

    assert.equal(isWriterAlive(42, () => true), true);
    assert.equal(isWriterAlive(42, throwing('ESRCH')), false);
    // A process this user cannot signal is still a process.
    assert.equal(isWriterAlive(42, throwing('EPERM')), true);
    // No PID: an older build.py; nothing to doubt.
    assert.equal(isWriterAlive(undefined, throwing('ESRCH')), undefined);
    assert.equal(parseBuildResult(JSON.stringify({ state: 'running', started_at: STARTED, pid: -1 }))?.pid, undefined);
    assert.equal(parseBuildResult(JSON.stringify({ state: 'running', started_at: STARTED, pid: 4321 }))?.pid, 4321);
  });
});

describe('the records every display reads the same way', () => {
  const nowMs = Date.parse('2026-10-02T12:00:00+09:00');

  for (const testCase of BUILD_STATUS_CASES) {
    test(testCase.name, () => {
      const files = materializeCase(testCase, nowMs, { alive: 100, dead: 200 });
      const result = parseBuildResult(files.resultText);
      assert.notEqual(result, undefined);
      const progress = (files.progressText === undefined ? undefined : parseBuildProgress(files.progressText));

      for (const canProbeProcess of [true, false]) {
        const view = viewBuild(result!, progress, nowMs, 60 * MINUTE_MS, {
          isWriterAlive: (canProbeProcess ? files.isWriterAlive : undefined),
          lastActivityMs: files.logModifiedMs,
          recordChangedMs: files.resultModifiedMs,
        });
        assert.equal(view?.phase, expectedPhaseOf(testCase, canProbeProcess), `probing the PID: ${canProbeProcess}`);
      }
    });
  }
});
