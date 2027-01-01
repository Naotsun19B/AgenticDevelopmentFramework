import assert from 'node:assert/strict';
import { test } from 'node:test';

import { scheduleOverview } from '../plugins/github-actions/client/schedule-overview';
import { discovery, repositoryCache } from '../plugins/github-actions/server/overview-cache';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('eight clients share one workspace scan including the time before it resolves', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1 });
  const discover = discovery<number>();
  let calls = 0;
  const scan = async (): Promise<number> => ++calls;
  const requests = Array.from({ length: 8 }, () => discover(scan));
  assert.deepEqual(await Promise.all(requests), Array(8).fill(1));
  assert.equal(await discover(scan), 1);
  context.mock.timers.tick(10000);
  await assert.rejects(discover(async () => { throw new Error('offline'); }));
  assert.equal(await discover(scan), 2);
});

test('slow repositories neither block ready results nor duplicate concurrent reads', async () => {
  let release = (): void => {};
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const reads: string[] = [];
  const cache = repositoryCache(async (repository) => {
    reads.push(repository);
    if (repository !== 'fast') {
      await blocked;
    }
    return repository;
  }, () => 90000);

  for (const name of ['slow', 'slow', 'fast', 'other', 'queued']) {
    assert.equal(cache.lookup(name), undefined);
  }
  assert.deepEqual(reads, ['slow', 'fast', 'other']);
  await settle();
  assert.equal(cache.lookup('fast'), 'fast');
  assert.equal(cache.lookup('slow'), undefined);
  assert.equal(reads.length, 4);
  cache.retain(new Set(['fast']));
  release();
  await settle();
  assert.equal(cache.lookup('slow'), undefined);
});

test('a dispatch preserves the menu and an older refresh cannot replace its result', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1 });
  let calls = 0;
  let release = (): void => {};
  const cache = repositoryCache(async () => {
    const value = ++calls;
    if (value === 2) {
      await new Promise<void>((resolve) => { release = resolve; });
    }
    return value;
  }, () => 10000);
  cache.lookup('repo');
  await settle();
  context.mock.timers.tick(10001);
  assert.equal(cache.lookup('repo'), 1);
  cache.invalidate('repo');
  assert.equal(cache.lookup('repo'), 1);
  await settle();
  release();
  await settle();
  assert.equal(cache.lookup('repo'), 3);
});

test('backgrounding cancels startup and repeated resumes never overlap an outstanding refresh', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let release = (): void => {};
  const activate = scheduleOverview(async () => {
    calls++;
    await new Promise<void>((resolve) => { release = resolve; });
  }, 15000);
  activate(true, 3500);
  context.mock.timers.tick(3000);
  activate(false);
  context.mock.timers.tick(60000);
  assert.equal(calls, 0);
  activate(true, 3500);
  context.mock.timers.tick(3500);
  activate(false);
  activate(true, 3500);
  context.mock.timers.tick(60000);
  assert.equal(calls, 1);
  release();
  await settle();
  context.mock.timers.tick(4000);
  assert.equal(calls, 2);
  activate(false);
  release();
  await settle();
  context.mock.timers.tick(60000);
  assert.equal(calls, 2);
});
