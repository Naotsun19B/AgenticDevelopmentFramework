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

test('only opted-in enabled providers act, and a release is announced once', async (context) => {
  // Load the same vendored provider aliases as the deployed server.
  const directory = mkdtempSync(join(tmpdir(), 'provider-update-layout-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const layout = fileURLToPath(new URL('../tools/lay_out_plugins.py', import.meta.url));
  execFileSync(process.env.ADF_TEST_PYTHON ?? 'python', [layout, directory]);
  const entry = pathToFileURL(join(directory, 'provider-status', 'server', 'provider-updates.ts'));
  const { checkUpdates }: typeof import('../plugins/provider-status/server/provider-updates') = await import(entry.href);
  const checked: string[] = [];
  const updated: string[] = [];
  const notices: string[] = [];
  const announced = new Map<string, string>();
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
        return { provider, requestId: provider, error: null, update: null };
      },
    },
    {
      async send(input) {
        notices.push(input.key ?? '');
        return { status: 'sent', notificationId: 'notice' };
      },
    },
    (provider) => {
      if (provider === 'off' || provider.endsWith('-custom') || (provider === 'revoked' && isRevoked)) {
        return undefined;
      }

      return { shouldNotify: provider !== 'auto', shouldAutoUpdate: provider !== 'notify' };
    },
    announced,
  );

  await run();
  const custom = ['codex-custom', 'antigravity-custom'];
  assert.deepEqual(checked, ['notify', 'auto', 'both', 'manual', 'current', 'revoked', ...custom]);
  assert.deepEqual(updated, ['auto', 'both', ...custom]);
  await run();
  assert.deepEqual(notices, ['notify|2.0', 'both|2.0', 'manual|2.0', 'codex|2.0', 'antigravity|2.0']);
  version = '3.0';
  await run();
  assert.deepEqual(notices.slice(5), ['notify|3.0', 'both|3.0', 'manual|3.0', 'codex|3.0', 'antigravity|3.0']);

  await context.test('startup failures retry once and disposal cancels a pending retry', async (retryContext) => {
    const { watchProviderUpdates }: typeof import('../plugins/provider-status/server/provider-updates') =
      await import(entry.href);
    retryContext.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const errors = retryContext.mock.method(console, 'error', () => {});
    const watcher = watchProviderUpdates(
      { async send() { throw new Error('Unexpected notification'); } },
      () => {
        throw new Error('Unexpected server response: 503');
      },
      () => ({
        showClaudeFableWeekly: false,
        updates: { codex: { shouldNotify: true, shouldAutoUpdate: false } },
      }),
    );
    // Let the asynchronous client cleanup finish before advancing the clock.
    await Promise.resolve();
    assert.equal(errors.mock.callCount(), 1);
    retryContext.mock.timers.tick(30_000);
    await Promise.resolve();
    assert.equal(errors.mock.callCount(), 2);
    retryContext.mock.timers.tick(30_000);
    assert.equal(errors.mock.callCount(), 2);
    watcher.refresh();
    watcher.dispose();
    retryContext.mock.timers.tick(30_000);
    assert.equal(errors.mock.callCount(), 3);
  });
});
