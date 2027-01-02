import type { ProviderUpdateView } from '../shared/contracts';
import { activeInstallations, updateTarget } from '../shared/vendored-modules/provider-aliases/providers';
import { createUpdateOffers, type UpdateOffers } from './update-offers';
import type { createDaemonClient } from './usage-reader';
import type { readSettings } from './vendored-modules/provider-status-settings/settings-store';
import type { UpdatePreferences } from './vendored-modules/provider-status-settings/settings';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** How often a running installation is asked for its state. */
const PROGRESS_INTERVAL_MS = 2 * 1000;

/** How long an installation is followed. The daemon may go on with it after that. */
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

type DaemonClient = ReturnType<typeof createDaemonClient>;
type InstallClient = Pick<DaemonClient, 'updateProvider' | 'observeProviderUpdates'>;
type UpdateClient = InstallClient & Pick<
  DaemonClient,
  'getProvidersSnapshot' | 'checkProviderUpdates' | 'inspectProviderInstallation'
>;

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** Installs one update and keeps its card on the installation's state until it ends. Never throws. */
export async function installUpdate(
  client: InstallClient,
  provider: string,
  target: string,
  offers: UpdateOffers,
  progressIntervalMs = PROGRESS_INTERVAL_MS,
): Promise<void> {
  offers.setPhase(provider, 'updating');
  try {
    const started = await client.updateProvider(target);
    if (started.error !== null || started.update === null) {
      throw new Error(started.error ?? 'Paseo did not start the update.');
    }

    // The request answers once the update starts, so ask again until it has ended.
    const deadline = Date.now() + INSTALL_TIMEOUT_MS;
    let operation = started.update.operation;
    while (operation.status === 'running') {
      if (Date.now() > deadline) {
        throw new Error('The update did not finish in time.');
      }

      await new Promise((resolve) => setTimeout(resolve, progressIntervalMs));
      const observation = client.observeProviderUpdates(target);
      try {
        const latest = await observation.ready;
        if (latest.error !== null || latest.update === null) {
          throw new Error(latest.error ?? 'Paseo no longer reports the update.');
        }

        operation = latest.update.operation;
      } finally {
        await observation.release();
      }
    }

    if (operation.status === 'failed') {
      throw new Error(operation.message);
    }

    offers.setPhase(provider, 'succeeded');
  } catch (error) {
    console.error('[provider-status] update failed', provider, error);
    offers.setPhase(provider, 'failed', messageOf(error));
  }
}

/** One pass over enabled providers. Read preferences again after slow calls so an opt-out takes effect immediately. */
export async function checkUpdates(
  client: UpdateClient,
  offers: UpdateOffers,
  preferences: (provider: string) => UpdatePreferences | undefined,
): Promise<void> {
  const isWanted = (provider: string): boolean => {
    const choice = preferences(provider);
    return choice?.shouldNotify === true || choice?.shouldAutoUpdate === true;
  };

  const snapshot = await client.getProvidersSnapshot();
  const installations = activeInstallations(snapshot.entries).filter(({ provider }) => isWanted(provider));
  offers.retain(installations.map(({ provider }) => provider));

  // Installed after every check, so a slow installation does not hold back the other cards.
  const installable: { provider: string; target: string }[] = [];
  for (const { provider, label } of installations) {
    if (!isWanted(provider)) {
      continue;
    }

    try {
      // Keep settings and cards shared, but update the CLI used by custom chats.
      const target = updateTarget(provider, snapshot.entries);
      const { updateCheck, error } = await client.checkProviderUpdates(target, { refresh: true });
      if (error || updateCheck?.status === 'error') {
        console.warn('[provider-status] update check failed', provider, error ?? updateCheck);
        continue;
      }

      if (updateCheck?.status === 'current') {
        offers.withdraw(provider);
      }

      if (updateCheck?.status !== 'available' || !isWanted(provider)) {
        continue;
      }

      const inspection = await client.inspectProviderInstallation(target);
      if (inspection.error) {
        console.warn('[provider-status] installation check failed', provider, inspection.error);
      }

      const canUpdate = !inspection.error && inspection.installation?.canUpdate === true;
      if (!isWanted(provider)) {
        continue;
      }

      offers.offer({
        provider,
        label: label ?? provider,
        // Some providers report availability without a version.
        release: updateCheck.versions?.join(', ') || updateCheck.message || null,
        canUpdate,
        updateUrl: inspection.installation?.updateUrl ?? null,
      });
      if (canUpdate) {
        installable.push({ provider, target });
      }
    } catch (error) {
      console.error('[provider-status] provider update check failed', provider, error);
    }
  }

  for (const { provider, target } of installable) {
    // The user may have pressed Update on the card in the meantime.
    const isAvailable = ['available', 'failed'].includes(offers.find(provider)?.phase ?? '');
    if (isAvailable && preferences(provider)?.shouldAutoUpdate) {
      await installUpdate(client, provider, target, offers);
    }
  }
}

/** The running update checks and the installations started from the cards. */
export interface ProviderUpdateWatch {
  /** Checks new opt-ins without waiting an hour. */
  refresh(): void;

  /** The cards to show under the current settings. */
  views(): ProviderUpdateView[];

  /** Starts an offered update; answers why it cannot, or null. The card follows the installation. */
  start(provider: string): string | null;

  /** Closes the card of a release. */
  dismiss(provider: string, release: string | null): void;

  /** Stops polling and prevents pending checks from starting installations. */
  dispose(): void;
}

/** Run independently of sidebar clients. Coalesce settings edits made during a check into one follow-up. */
export function watchProviderUpdates(
  onChange: (views: ProviderUpdateView[]) => void,
  createClient: typeof createDaemonClient,
  readProviderSettings: typeof readSettings,
): ProviderUpdateWatch {
  let isDisposed = false;
  let isRunning = false;
  let shouldRepeat = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const activeClients = new Set<DaemonClient>();

  const views = (): ProviderUpdateView[] => {
    const choices = readProviderSettings().updates ?? {};
    return offers.views().filter(({ provider }) => choices[provider]?.shouldNotify);
  };
  const offers = createUpdateOffers(() => {
    if (!isDisposed) {
      onChange(views());
    }
  });

  /** Runs one task with a client of its own, closed when the task ends or the watch is disposed. */
  const withClient = async (clientId: string, task: (client: DaemonClient) => Promise<void>): Promise<void> => {
    const client = createClient(clientId);
    activeClients.add(client);
    try {
      await client.connect();
      await task(client);
    } finally {
      // Disposal has already closed the clients it found.
      if (activeClients.delete(client)) {
        await client.close().catch(console.error);
      }
    }
  };

  const run = async (canRetry = true): Promise<void> => {
    clearTimeout(retry);
    if (isRunning) {
      shouldRepeat = true;
      return;
    }

    if (isDisposed) {
      return;
    }

    const choices = Object.values(readProviderSettings().updates ?? {});
    if (!choices.some((choice) => choice.shouldNotify || choice.shouldAutoUpdate)) {
      offers.retain([]);
      return;
    }

    isRunning = true;
    try {
      await withClient('adf-provider-updates', (client) => checkUpdates(
        client,
        offers,
        (provider) => (isDisposed ? undefined : readProviderSettings().updates?.[provider]),
      ));
    } catch (error) {
      console.error('[provider-status] update polling failed', error);
      // The daemon can still be starting when plugins load (HTTP 503).
      if (canRetry && !isDisposed) {
        retry = setTimeout(() => void run(false), 30_000);
      }
    } finally {
      isRunning = false;
      if (shouldRepeat && !isDisposed) {
        shouldRepeat = false;
        void run();
      }
    }
  };

  const install = async (provider: string): Promise<void> => {
    try {
      await withClient(`adf-provider-update-${provider}`, async (client) => {
        const snapshot = await client.getProvidersSnapshot();
        await installUpdate(client, provider, updateTarget(provider, snapshot.entries), offers);
      });
    } catch (error) {
      console.error('[provider-status] starting the update failed', provider, error);
      offers.setPhase(provider, 'failed', messageOf(error));
    }
  };

  const refresh = (): void => void run();
  const timer = setInterval(refresh, CHECK_INTERVAL_MS);
  refresh();
  return {
    refresh,
    views,
    start(provider) {
      const offered = offers.find(provider);
      if (isDisposed || offered === undefined || !offered.canUpdate) {
        return 'This update is no longer available.';
      }

      if (offered.phase === 'available' || offered.phase === 'failed') {
        // Set before connecting, so a second press cannot start it twice.
        offers.setPhase(provider, 'updating');
        void install(provider);
      }

      return null;
    },
    dismiss: offers.dismiss,
    dispose() {
      isDisposed = true;
      clearInterval(timer);
      clearTimeout(retry);
      offers.dispose();
      for (const client of activeClients) {
        void client.close().catch(console.error);
      }

      activeClients.clear();
    },
  };
}
