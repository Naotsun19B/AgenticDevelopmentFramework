import type { PluginServerContext } from '@getpaseo/plugin/server';
import type { ProviderRegistration } from '@getpaseo/plugin/server/provider';
import type { UsageSourceRegistration } from '@getpaseo/plugin/server/usage';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pino from 'pino';

import type { AgentStreamEvent } from '../packages/server/src/server/agent/agent-sdk-types.js';
import { PluginAgentClientRegistry } from '../packages/server/src/server/agent/plugin-provider.js';
import { evaluateBundle } from '../packages/server/src/server/plugins/bundle-evaluator.js';
import { compileDirectoryPlugin } from '../packages/server/src/server/plugins/compiler-build.js';
import { createRealpathAwarePathMatcher } from '../packages/server/src/utils/path.js';
import { createAntigravityProvider } from '../plugins/antigravity-provider/server/provider.js';

type SubagentEvent = Extract<AgentStreamEvent, { type: 'provider_subagent' }>['event'];

/** Return the latest status Paseo shows for a subagent. */
function subagentStatus(events: readonly SubagentEvent[], id: string): string | undefined {
  return events.flatMap((event) => (event.type === 'upsert' && event.id === id ? [event.status] : [])).at(-1);
}

/** Subagent transcripts are polled, so wait for the expected state instead of a fixed time. */
async function waitFor(description: string, isMet: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!isMet()) {
    assert(Date.now() < deadline, 'Timed out waiting for ' + description);
    await delay(20);
  }
}

/** Run the actual Paseo plugin loader and ACP adapter. Live mode only lists session directories. */
async function check(): Promise<void> {
  const root = __dirname;
  const { serverBundle } = await compileDirectoryPlugin(resolve(root, 'plugin'), '0.23.2');
  assert(serverBundle);
  const logger = pino({ level: 'silent' });
  const registry = new PluginAgentClientRegistry(logger);
  const registrations: ProviderRegistration[] = [];
  const sources: UsageSourceRegistration[] = [];
  const cleanup = await evaluateBundle(serverBundle)({
    registerUsageSource(source: UsageSourceRegistration) {
      sources.push(source);
    },
    registerProvider(provider: ProviderRegistration) {
      registrations.push(provider);
    },
  } as PluginServerContext);
  assert.equal(typeof cleanup, 'function', 'Plugin contribution must return a cleanup function');
  assert.equal(sources.length, 1, 'Custom usage must work with the built-in provider disabled');
  const source = sources[0];
  assert.equal(source.id, 'antigravity-custom');
  assert.equal(source.provider, source.id);
  assert.equal(source.refresh, 'manual');
  const launch = { command: 'agy', args: ['acp'], env: {} };
  const accounts = await source.discover({ kind: 'global', launch });
  assert.equal(accounts.length, 1);
  const sessionScope = { kind: 'session', launch, env: {}, provider: source.id } as const;
  assert.equal((await source.discover(sessionScope))[0].key, accounts[0].key);
  assert.equal((await source.discover({ ...sessionScope, provider: 'antigravity' })).length, 0);
  const isLive = process.argv.includes('--live');
  if (isLive) {
    registrations.push(createAntigravityProvider());
  }
  registry.replace(registrations);
  const cwd = mkdtempSync(resolve(tmpdir(), 'antigravity-test-'));
  const log = resolve(cwd, 'prompts');
  const settings = {
    command: { mode: 'replace' as const, argv: [process.execPath, resolve(root, 'fixture.cjs'), log] },
    env: { ANTIGRAVITY_HOME: resolve(cwd, 'agy') },
  };
  const adapter = registry.definitions()['antigravity-custom'].createClient(logger, (isLive ? undefined : settings));
  assert(adapter);

  try {
    if (!isLive) {
      const installation = registrations[0].installation;
      assert(installation?.inspect && installation.checkForUpdates && installation.update);
      const context = {
        launch: {
          resolved: true,
          command: process.execPath,
          args: [resolve(root, 'fixture.cjs'), log, 'acp', '--fixture-only'],
          env: { AGY_TEST: 'success' },
        },
        signal: AbortSignal.timeout(10_000),
      };
      const inspection = await installation.inspect(context);
      assert(inspection.status === 'installed' && inspection.version === '1.5.30');
      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => Response.json({ version: '1.5.31' });
        for (const [installedVersion, expected] of [
          ['1.5.9', 'available'],
          ['1.5.31', 'current'],
          ['1.6.0', 'current'],
          ['invalid', 'unknown'],
        ]) {
          assert.equal((await installation.checkForUpdates({ ...context, installedVersion })).status, expected);
        }

        globalThis.fetch = async () => Response.json({ version: 'invalid' });
        const invalid = await installation.checkForUpdates({ ...context, installedVersion: inspection.version });
        assert.equal(invalid.status, 'unknown');
      } finally {
        globalThis.fetch = originalFetch;
      }

      const output: string[] = [];
      const success = await installation.update({ ...context, report: (event) => output.push(event.text) });
      assert.equal(success.status, 'succeeded');
      assert.match(output.join(''), /fixture update/u);
      context.launch.env.AGY_TEST = 'fail';
      const failure = await installation.update({ ...context, report() {} });
      assert.equal(failure.status, 'failed');
      console.log('Antigravity update checks and fixture updates passed');
    }

    const rows = await adapter.listImportableSessions!({ limit: 50 });
    if (isLive) {
      const native = rows.filter((row) => /^[A-Za-z]:\\/u.test(row.cwd));
      console.log('Sessions', rows.length, 'Windows paths', native.length);
      assert(native.length > 0);
      assert.equal(rows.filter((row) => /^\/[a-z]:\//iu.test(row.cwd)).length, 0);
      const stock = registry.definitions().antigravity.createClient(logger);
      assert(stock);
      const before = await stock.listImportableSessions!({ limit: 50 });
      const paths = new Map(before.map((row) => [row.providerHandleId, row.cwd]));
      const matches = native.filter((row) => {
        const raw = paths.get(row.providerHandleId);
        assert(raw);
        return createRealpathAwarePathMatcher(row.cwd)(raw);
      });
      const workspace = native.find((row) => row.cwd.includes(' '))!.cwd;
      const inWorkspace = createRealpathAwarePathMatcher(workspace);
      console.log('Stock paths matching native paths', matches.length);
      console.log('Workspace matches before and after', before.filter((row) => inWorkspace(row.cwd)).length,
        rows.filter((row) => inWorkspace(row.cwd)).length);
      return;
    }

    assert.equal(rows[0].cwd, 'F:\\Epic Games\\Test');
    const session = await adapter.createSession({ provider: adapter.provider, cwd });
    const decode = (handle: string) => JSON.parse(handle.slice('plugin:'.length)).data;
    await session.run('before');
    const original = decode(session.describePersistence()!.sessionId);
    await session.run('/clear\r\n/skill');
    const next = decode(session.describePersistence()!.sessionId);
    assert.notEqual(next.sessionId, original.sessionId);
    assert.equal(next.previous[0].sessionId, original.sessionId);
    await session.run('/clear');
    const latest = session.describePersistence()!;
    const empty = decode(latest.sessionId);
    assert.equal(empty.previous.length, 2);
    await session.close();

    const resumed = await adapter.resumeSession(latest, { cwd });
    const texts: string[] = [];
    for await (const event of resumed.streamHistory()) {
      if (event.type === 'timeline' && event.item.type === 'assistant_message') {
        texts.push(event.item.text);
      }
    }
    assert.deepEqual(texts.filter((text) => text.startsWith('history ')), [
      'history ' + original.sessionId,
      'history ' + next.sessionId,
      'history ' + empty.sessionId,
    ]);
    assert.equal(texts.filter((text) => text.startsWith('Antigravity switched')).length, 2);
    writeFileSync(log + '.fail', '', 'utf8');
    await assert.rejects(resumed.run('/clear\nnever'), /fixture start failure/u);
    unlinkSync(log + '.fail');
    assert.equal(resumed.describePersistence()!.sessionId, latest.sessionId);
    await resumed.run('still here');
    await resumed.close();
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), [
      [original.sessionId, 'before'],
      [next.sessionId, '/skill'],
      [empty.sessionId, 'still here'],
    ]);

    const parent = await adapter.createSession({ provider: adapter.provider, cwd });
    const live: SubagentEvent[] = [];
    parent.subscribe((event) => {
      if (event.type === 'provider_subagent') {
        live.push(event.event);
      }
    });
    await parent.run('spawn');
    const spawned = decode(parent.describePersistence()!.sessionId).sessionId;
    const done = 'done-' + spawned;
    const busy = 'busy-' + spawned;
    const hasReply = (events: readonly SubagentEvent[]) => events.some((event) =>
      event.type === 'timeline' &&
      event.id === done &&
      event.item.type === 'assistant_message' &&
      event.item.text === 'subagent reply');
    await waitFor('running subagents', () => hasReply(live) && subagentStatus(live, busy) === 'running');
    await parent.run('/clear');
    const isSettled = (events: readonly SubagentEvent[]) => [done, busy].every((id) =>
      ['completed', 'canceled'].includes(subagentStatus(events, id) ?? ''));
    await waitFor('the retired subagents', () => isSettled(live));
    const cleared = parent.describePersistence()!;
    assert.equal(decode(cleared.sessionId).previous[0].sessionId, spawned);
    await parent.close();

    const restored = await adapter.resumeSession(cleared, { cwd });
    const replayed: SubagentEvent[] = [];
    restored.subscribe((event) => {
      if (event.type === 'provider_subagent') {
        replayed.push(event.event);
      }
    });
    for await (const event of restored.streamHistory()) {
      if (event.type === 'provider_subagent') {
        replayed.push(event.event);
      }
    }
    await waitFor('replayed subagents', () => hasReply(replayed) && isSettled(replayed));
    await restored.close();
    console.log('Subagents survive the session wrapper, a clear and a replay');
    console.log('Import paths, follow-up, clear, close, replay and failure isolation passed');
  } finally {
    await registry.shutdown();
    await cleanup();
  }
}

const timeout = setTimeout(() => process.exit(1), 45000);
void check().finally(() => clearTimeout(timeout));
