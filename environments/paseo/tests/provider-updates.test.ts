import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { activeCustomSources, activeInstallations, baseProviderId } from '../shared/provider-aliases/providers';
import {
  readSettings,
  settingsPath,
  writeSettings,
} from '../shared/provider-status-settings/settings-store';

test('custom providers share native settings while session routing keeps its own ID', () => {
  const custom = 'codex-custom-keep-history';
  const native = { provider: 'codex', label: 'Codex', enabled: false };
  const entries = [native, { provider: custom }, { provider: 'codex-custom-secondary' }];
  assert.equal(baseProviderId(custom), 'codex');
  assert.equal(baseProviderId('codex-custom-'), 'codex-custom-');
  assert.equal(baseProviderId('my-cli-custom-variant'), 'my-cli');
  assert.deepEqual(activeInstallations(entries), [{ provider: 'codex', label: 'Codex' }]);
  assert.deepEqual(activeInstallations([{ ...native, enabled: true }, ...entries.slice(1)]), activeInstallations(entries));
  assert.deepEqual([...activeCustomSources(entries)], ['codex']);
  assert.equal(activeCustomSources([{ provider: custom, status: 'unavailable' }]).size, 0);
  assert.equal(activeInstallations([native, { provider: custom, enabled: false }]).length, 0);
  assert.equal(entries[1].provider, custom);
  assert.deepEqual(activeInstallations([{ provider: 'codex-custom', label: 'Custom' }]), [
    { provider: 'codex', label: 'Custom' },
  ]);
});

test('provider choices require explicit booleans and survive a settings round trip', () => {
  const previous = process.env.ADF_HOME;
  const directory = mkdtempSync(join(tmpdir(), 'provider-updates-'));
  process.env.ADF_HOME = directory;
  try {
    assert.equal(readSettings().showCopilotInline, false);
    writeSettings({ showClaudeFableWeekly: true, showCopilotInline: true });
    assert.equal(readSettings().showCopilotInline, true);
    assert.deepEqual(Object.keys(readSettings().updates ?? {}), []);
    const document = { ...readSettings(), extra: 7, updates: { first: { shouldAutoUpdate: 'true' } } };
    writeFileSync(settingsPath(), JSON.stringify(document), 'utf8');
    const settings = readSettings();
    assert.equal(settings.updates?.first.shouldAutoUpdate, false);
    const second = { shouldNotify: false, shouldAutoUpdate: true };
    writeSettings({ ...settings, updates: { ...settings.updates, second } });
    assert.deepEqual(readSettings().updates?.second, second);
    assert.equal(readSettings().showClaudeFableWeekly, true);
    assert.equal(JSON.parse(readFileSync(settingsPath(), 'utf8')).extra, 7);
  } finally {
    if (previous === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = previous;
    }

    rmSync(directory, { recursive: true });
  }
});

test('only opted-in enabled providers act, and a closed release stays closed', async (context) => {
  const previousHome = process.env.ADF_HOME;
  const home = mkdtempSync(join(tmpdir(), 'provider-update-home-'));
  process.env.ADF_HOME = home;
  context.after(() => {
    if (previousHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = previousHome;
    }

    rmSync(home, { recursive: true, force: true });
  });

  // Load the same vendored provider aliases as the deployed server.
  const directory = mkdtempSync(join(tmpdir(), 'provider-update-layout-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const layout = fileURLToPath(new URL('../tools/lay_out_plugins.py', import.meta.url));
  execFileSync(process.env.ADF_TEST_PYTHON ?? 'python', [layout, directory]);
  const entry = pathToFileURL(join(directory, 'provider-status', 'server', 'provider-updates.ts'));
  const { checkUpdates, installUpdate }: typeof import('../plugins/provider-status/server/provider-updates') =
    await import(entry.href);
  const offersEntry = pathToFileURL(join(directory, 'provider-status', 'server', 'update-offers.ts'));
  const { createUpdateOffers }: typeof import('../plugins/provider-status/server/update-offers') =
    await import(offersEntry.href);
  const checked: string[] = [];
  const updated: string[] = [];
  const offers = createUpdateOffers(() => {});
  context.after(() => offers.dispose());
  const cards = () => offers.views().map((view) => `${view.provider}|${view.release}|${view.phase}`);
  const operation = { id: 'operation', startedAt: '', finishedAt: '' };
  const succeeded = { operation: { ...operation, status: 'succeeded' as const }, output: [] };
  const names = ['notify', 'auto', 'both', 'disabled', 'missing', 'off', 'manual', 'current', 'revoked'];
  let version = '2.0';
  let isRevoked = false;
  const run = () => checkUpdates(
    {
      async getProvidersSnapshot() {
        return {
          requestId: 'snapshot',
          generatedAt: new Date().toISOString(),
          entries: [...names, 'codex', 'codex-custom', 'antigravity', 'antigravity-custom'].map((provider) => ({
            provider,
            enabled: provider !== 'disabled' && provider !== 'codex',
            status: (provider === 'missing' ? 'unavailable' : 'ready') as 'unavailable' | 'ready',
          })),
        };
      },
      async checkProviderUpdates(provider) {
        checked.push(provider);
        if (provider === 'revoked') {
          isRevoked = true;
        }

        const updateCheck = (
          provider === 'current' ?
          { status: 'current' } as const :
          { status: 'available' as const, versions: [version] }
        );
        return { provider, requestId: provider, error: null, updateCheck };
      },
      async inspectProviderInstallation(provider) {
        return { provider, requestId: provider, error: null, installation: { canUpdate: provider !== 'manual' } };
      },
      async updateProvider(provider) {
        updated.push(provider);
        return { provider, requestId: provider, error: null, update: succeeded };
      },
      observeProviderUpdates() {
        throw new Error('A finished update must not be followed');
      },
    },
    offers,
    (provider) => {
      if (provider === 'off' || provider.endsWith('-custom') || (provider === 'revoked' && isRevoked)) {
        return undefined;
      }

      return { shouldNotify: provider !== 'auto', shouldAutoUpdate: provider !== 'notify' };
    },
  );

  await run();
  const custom = ['codex-custom', 'antigravity-custom'];
  assert.deepEqual(checked, ['notify', 'auto', 'both', 'manual', 'current', 'revoked', ...custom]);
  assert.deepEqual(updated, ['auto', 'both', ...custom]);
  const installed = ['auto', 'both', 'codex', 'antigravity'];
  assert.deepEqual(cards().sort(), [
    'notify|2.0|available',
    'manual|2.0|available',
    ...installed.map((provider) => `${provider}|2.0|succeeded`),
  ].sort());
  assert.equal(offers.find('manual')?.canUpdate, false);

  // Closing one release survives a restart, and hides neither another provider nor the next release.
  offers.dismiss('notify', '1.0');
  assert.ok(cards().includes('notify|2.0|available'));
  offers.dismiss('notify', '2.0');
  await run();
  assert.ok(!cards().some((card) => card.startsWith('notify|')));
  const restarted = createUpdateOffers(() => {});
  const release = { label: 'Notify', canUpdate: true, updateUrl: null };
  restarted.offer({ ...release, provider: 'notify', release: '2.0' });
  assert.deepEqual(restarted.views(), []);
  version = '3.0';
  await run();
  assert.ok(cards().includes('notify|3.0|available'));

  await context.test('an installation is followed until it ends', async (installContext) => {
    installContext.mock.method(console, 'error', () => {});
    const phases: string[] = [];
    const followed = createUpdateOffers(() => phases.push(followed.find('codex')?.phase ?? 'removed'));
    installContext.after(() => followed.dispose());
    followed.offer({ ...release, provider: 'codex', release: '2.0' });
    const running = { operation: { ...operation, status: 'running' as const }, output: [] };
    const failed = { operation: { ...operation, status: 'failed' as const, message: 'No disk space' }, output: [] };
    let releasedCount = 0;
    const install = (states: (typeof running | typeof failed | typeof succeeded)[]) => installUpdate(
      {
        async updateProvider(provider) {
          return { provider, requestId: provider, error: null, update: running };
        },
        observeProviderUpdates(provider) {
          const payload = { provider, requestId: provider, error: null, update: states.shift()!, subscriptionId: 'one' };
          return {
            subscriptionId: 'one',
            ready: Promise.resolve(payload),
            subscribe: () => () => {},
            async release() {
              releasedCount += 1;
            },
          };
        },
      },
      'codex',
      'codex-custom',
      followed,
      1,
    );

    await install([running, failed]);
    assert.equal(followed.find('codex')?.error, 'No disk space');

    // A later check of the same release keeps the failure and its Retry.
    followed.offer({ ...release, provider: 'codex', release: '2.0' });
    assert.equal(followed.find('codex')?.phase, 'failed');
    await install([succeeded]);
    assert.equal(followed.find('codex')?.phase, 'succeeded');
    assert.equal(releasedCount, 3);
    assert.deepEqual(phases, ['available', 'updating', 'failed', 'failed', 'updating', 'succeeded']);
  });

  await context.test('startup failures retry once and disposal cancels a pending retry', async (retryContext) => {
    const { watchProviderUpdates }: typeof import('../plugins/provider-status/server/provider-updates') =
      await import(entry.href);
    retryContext.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const errors = retryContext.mock.method(console, 'error', () => {});
    const watcher = watchProviderUpdates(
      () => {
        throw new Error('Unexpected card');
      },
      () => {
        throw new Error('Unexpected server response: 503');
      },
      () => ({
        showClaudeFableWeekly: false,
        updates: { codex: { shouldNotify: true, shouldAutoUpdate: false } },
      }),
    );
    // Let the asynchronous client cleanup finish before advancing the clock.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(errors.mock.callCount(), 1);
    retryContext.mock.timers.tick(30_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(errors.mock.callCount(), 2);
    retryContext.mock.timers.tick(30_000);
    assert.equal(errors.mock.callCount(), 2);
    watcher.refresh();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(errors.mock.callCount(), 3);
    watcher.dispose();
    retryContext.mock.timers.tick(30_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(errors.mock.callCount(), 3);
  });
});
