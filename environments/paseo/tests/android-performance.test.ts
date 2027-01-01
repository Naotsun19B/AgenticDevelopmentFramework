import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRecorder } from '../plugins/android-performance/client/recorder';
import { measure } from '../plugins/android-performance/client/timing';
import { latestMetrics } from '../plugins/android-performance/server/recorder';
import type { Sample } from '../plugins/android-performance/shared/contracts';

test('distinguish missed JS deadlines from the 250 ms sampling interval', () => {
  const window = measure(0);
  assert.equal(window.summary().peakMs, null);
  window.tick(250, 1250);
  window.tick(650, 1650);
  window.tick(1800, 2800);
  assert.deepEqual(window.summary(), {
    ticks: 3,
    p95Ms: 900,
    peakMs: 900,
    peakAtMs: 2800,
    over100: 2,
    over500: 1,
  });
});

test('only foreground intervals count, and unavailable transport never stacks requests', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 10000 });
  context.mock.method(performance, 'now', () => Date.now());
  const batches: Sample[][] = [];
  let unblock = (): void => {};
  const recorder = createRecorder(async (samples) => {
    batches.push(samples);
    if (batches.length === 1) {
      await new Promise<void>((resolve) => {
        unblock = resolve;
      });
    }
    return { receivedMs: Date.now(), running: 8, loopMs: 10 };
  });

  recorder.foreground(true);
  recorder.foreground(true);
  for (let tick = 0; tick < 60; tick++) {
    context.mock.timers.tick(250);
  }
  assert.equal(batches.length, 1);
  assert.equal(recorder.snapshot().history[0].ticks, 60);
  recorder.foreground(false);
  context.mock.timers.tick(90000);
  unblock();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(recorder.snapshot().previousRpcMs, null);
  recorder.foreground(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(batches[1].map(({ reason }) => reason), ['interval', 'background', 'resume']);
  assert.equal(batches[1][0].peakMs, 0);
  assert.equal(batches[1][2].elapsedMs, 0);
  assert.equal(recorder.snapshot().pending, 0);
  recorder.mark();
  assert.equal(recorder.snapshot().history[0].reason, 'mark');
  recorder.toggle();
  context.mock.timers.tick(60000);
  assert.equal(recorder.snapshot().history[0].reason, 'pause');
  recorder.toggle();
  recorder.dispose();
  context.mock.timers.tick(60000);
  assert.equal(recorder.snapshot().history[0].reason, 'resume');
});

test('a failed batch is retried without losing its sequence', async () => {
  let calls = 0;
  const recorder = createRecorder(async (samples) => {
    if (++calls === 1) {
      throw new Error('offline');
    }

    assert.deepEqual(samples.map(({ sequence }) => sequence), [1, 2]);
    return { receivedMs: Date.now(), running: null, loopMs: null };
  });
  try {
    recorder.foreground(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(recorder.snapshot().failures, 1);
    recorder.mark();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(recorder.snapshot().pending, 0);
  } finally {
    recorder.dispose();
  }
});

test('daemon projection rejects stale samples and excludes payloads and identities', () => {
  const line = JSON.stringify({
    msg: 'ws_runtime_metrics',
    time: 90000,
    agents: { byLifecycle: { running: 8 }, subscriptionCount: 6 },
    eventLoopDelay: { maxMs: 128.4 },
    outboundSessionMessageTypesTop: [['agent_stream', 107]],
    hostname: 'sensitive',
    payload: 'sensitive',
  });
  const result = latestMetrics(line + '\n{"msg":"ws_runtime_metrics"', 100000);
  assert.equal(result?.running, 8);
  assert.equal(result?.subscriptions, 6);
  assert.equal(result?.loopMs, 128.4);
  assert.equal(result?.streamMessages, 107);
  assert.ok(!JSON.stringify(result).includes('sensitive'));
  assert.equal(latestMetrics(line, 200000), null);
});
