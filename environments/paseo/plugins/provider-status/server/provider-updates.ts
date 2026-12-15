import type { PluginNotifications } from '@getpaseo/plugin/server';

import { activeInstallations } from '../shared/vendored-modules/provider-aliases/providers';
import type { createDaemonClient } from './usage-reader';
import type { readSettings } from './vendored-modules/provider-status-settings/settings-store';
import type { UpdatePreferences } from './vendored-modules/provider-status-settings/settings';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
type UpdateClient = Pick<
  ReturnType<typeof createDaemonClient>,
  'getProvidersSnapshot' | 'checkProviderUpdates' | 'inspectProviderInstallation' | 'updateProvider'
>;

/** One pass over enabled providers. Read preferences again after slow calls so an opt-out takes effect immediately. */
export async function checkUpdates(
  client: UpdateClient,
  notifications: PluginNotifications,
  preferences: (provider: string) => UpdatePreferences | undefined,
  announced: Map<string, string>,
): Promise<void> {
  const snapshot = await client.getProvidersSnapshot();
  for (const { provider, label } of activeInstallations(snapshot.entries)) {
    const choice = preferences(provider);
    if (!choice?.shouldNotify && !choice?.shouldAutoUpdate) {
      continue;
    }

    try {
      const { updateCheck, error } = await client.checkProviderUpdates(provider, { refresh: true });
      if (error || updateCheck?.status === 'error') {
        console.warn('[provider-status] update check failed', provider, error ?? updateCheck);
        continue;
      }

      if (updateCheck?.status === 'current') {
        announced.delete(provider);
      }

      if (updateCheck?.status !== 'available') {
        continue;
      }

      // Some providers report availability without a version. A 'current' reading resets that notice.
      const release = updateCheck.versions?.join(', ') || updateCheck.message || 'A new version is available in Paseo.';
      if (preferences(provider)?.shouldNotify && announced.get(provider) !== release) {
        try {
          const result = await notifications.send({
            title: `${label ?? provider} update available`,
            body: release,
            key: `${provider}|${release}`,
          });
          if (result.status !== 'rate_limited') {
            announced.set(provider, release);
          }
        } catch (error) {
          console.error('[provider-status] notification failed', provider, error);
        }
      }

      if (preferences(provider)?.shouldAutoUpdate) {
        const inspection = await client.inspectProviderInstallation(provider);
        if (inspection.error) {
          console.warn('[provider-status] installation check failed', provider, inspection.error);
          continue;
        }

        if (inspection.installation?.canUpdate && preferences(provider)?.shouldAutoUpdate) {
          const result = await client.updateProvider(provider);
          if (result.error || result.update?.operation.status === 'failed') {
            console.error('[provider-status] update failed', provider, result.error ?? result.update?.operation);
          }
        }
      }
    } catch (error) {
      console.error('[provider-status] provider update check failed', provider, error);
    }
  }
}

/** Run independently of sidebar clients. Coalesce settings edits made during a check into one follow-up. */
export function watchProviderUpdates(
  notifications: PluginNotifications,
  createClient: typeof createDaemonClient,
  readProviderSettings: typeof readSettings,
): {
  // Check new opt-ins without waiting an hour.
  refresh(): void;

  // Stop polling and prevent pending checks from starting installations.
  dispose(): void;
} {
  const announced = new Map<string, string>();
  let isDisposed = false;
  let isRunning = false;
  let shouldRepeat = false;
  let activeClient: ReturnType<typeof createDaemonClient> | undefined;

  const run = async (): Promise<void> => {
    if (isRunning) {
      shouldRepeat = true;
      return;
    }

    const choices = Object.values(readProviderSettings().updates ?? {});
    if (isDisposed || !choices.some((choice) => choice.shouldNotify || choice.shouldAutoUpdate)) {
      return;
    }

    isRunning = true;
    try {
      activeClient = createClient('adf-provider-updates');
      await activeClient.connect();
      await checkUpdates(
        activeClient,
        notifications,
        (provider) => (isDisposed ? undefined : readProviderSettings().updates?.[provider]),
        announced,
      );
    } catch (error) {
      console.error('[provider-status] update polling failed', error);
    } finally {
      if (!isDisposed) {
        await activeClient?.close().catch(console.error);
      }

      activeClient = undefined;
      isRunning = false;
      if (shouldRepeat && !isDisposed) {
        shouldRepeat = false;
        void run();
      }
    }
  };

  const refresh = (): void => void run();
  const timer = setInterval(refresh, CHECK_INTERVAL_MS);
  refresh();
  return {
    refresh,
    dispose() {
      isDisposed = true;
      clearInterval(timer);
      void activeClient?.close().catch(console.error);
    },
  };
}
