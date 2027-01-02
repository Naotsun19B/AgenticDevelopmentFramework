// Serves one snapshot of every connected provider: its usage reports, its
// service status where a status page is defined, and the user's choices. The
// usage reports decide which providers are connected, so a provider's status
// page is read only while its usage source has a report and a client watches.

import type { PluginServerContext } from '@getpaseo/plugin/server';
import { unwatchFile, watchFile } from 'node:fs';

import {
  type ProviderStatusSnapshot,
  type UsageReportView,
  providerStatusRefresh,
  providerStatusWatch,
  providerUpdateDismiss,
  providerUpdateStart,
} from '../shared/contracts';
import { readSettings, settingsPath } from './vendored-modules/provider-status-settings/settings-store';
import { createStatusMonitors } from './status-monitors';
import { watchProviderUpdates } from './provider-updates';
import { createDaemonClient, createUsageReader } from './usage-reader';
import { createWeeklyReader } from './weekly-usage';
import { withoutReplacedSources } from './vendored-modules/replaced-usage-sources/replaced-sources';

/**
 * How often the usage reports are read while a client is subscribed. The daemon
 * keeps each reading for five minutes, so a read between two of its refreshes
 * costs nothing; the app's own row reads as often.
 */
const USAGE_POLL_INTERVAL_MS = 60 * 1000;

/** How often the snapshot is rebuilt, so the elapsed times move. */
const RENDER_INTERVAL_MS = 30 * 1000;

/** How often the settings file is checked for a change made in Plugin Settings or by hand. */
const SETTINGS_CHECK_INTERVAL_MS = 2 * 1000;

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The usage sources with a report the user has not hidden, each once. */
function connectedSourceIdsOf(reports: readonly UsageReportView[]): string[] {
  return [...new Set(reports.filter((report) => report.isDefaultEnabled).map((report) => report.sourceId))];
}

/**
 * Serves the snapshot and the RPCs. The usage reports and the status pages are
 * read only while a client is subscribed; Claude's 529 listener runs from the
 * start. Answers the cleanup that stops every timer and closes every client.
 */
export function startProviderWatch(server: PluginServerContext): () => void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: ProviderStatusSnapshot) => Promise<void>>();

  const usageReader = createUsageReader();
  const readWeekly = createWeeklyReader();
  let latestReports: UsageReportView[] = [];

  // The last snapshot sent, sent at once to a client that subscribes.
  let lastSnapshot: ProviderStatusSnapshot = {
    reports: [],
    statuses: [],
    updates: [],
    settings: readSettings(),
    fetchedAt: null,
    error: null,
  };

  // The read of the usage reports under way, shared by callers that arrive while it runs.
  let pendingRead: Promise<void> | null = null;

  // The timers of the next usage read and the next rebuild, set while any client is subscribed.
  let usageTimer: ReturnType<typeof setInterval> | null = null;
  let renderTimer: ReturnType<typeof setInterval> | null = null;

  const publish = (snapshot: ProviderStatusSnapshot): void => {
    if (JSON.stringify(snapshot) === JSON.stringify(lastSnapshot)) {
      return;
    }

    lastSnapshot = snapshot;
    for (const push of subscribers) {
      void push(lastSnapshot);
    }
  };

  const monitors = createStatusMonitors(() => publish({ ...lastSnapshot, statuses: monitors.views() }));

  const readUsage = (shouldForceRefresh: boolean): Promise<void> => {
    if (pendingRead !== null && !shouldForceRefresh) {
      return pendingRead;
    }

    const read = (async (): Promise<void> => {
      try {
        const reports = withoutReplacedSources(await usageReader.read(shouldForceRefresh));
        latestReports = reports;
        if (subscribers.size > 0) {
          monitors.setWatched(connectedSourceIdsOf(reports));
        }

        publish({
          ...lastSnapshot,
          reports: reports.map((report) => {
            const previous = lastSnapshot.reports.find((item) => item.id === report.id);
            return { ...report, weekly: (previous?.successfulAt === report.successfulAt ? previous?.weekly : undefined) };
          }),
          statuses: monitors.views(),
          fetchedAt: new Date().toISOString(),
          error: null,
        });
        readWeekly(reports, (updated) => {
          if (latestReports === reports && subscribers.size > 0) {
            publish({ ...lastSnapshot, reports: updated });
          }
        });
      } catch (error) {
        console.error(`[provider-status] reading usage failed: ${messageOf(error)}`);
        publish({ ...lastSnapshot, error: messageOf(error) });
      }
    })();
    pendingRead = read;
    void read.finally(() => {
      if (pendingRead === read) {
        pendingRead = null;
      }
    });
    return read;
  };

  const startPolling = (): void => {
    if (usageTimer !== null) {
      return;
    }

    // The sources known from the last read are watched again at once, before the
    // next read confirms them.
    monitors.setWatched(connectedSourceIdsOf(lastSnapshot.reports));
    usageTimer = setInterval(() => void readUsage(false), USAGE_POLL_INTERVAL_MS);
    renderTimer = setInterval(() => monitors.render(), RENDER_INTERVAL_MS);
    void readUsage(false);
  };

  const stopPolling = (): void => {
    if (usageTimer !== null) {
      clearInterval(usageTimer);
      usageTimer = null;
    }

    if (renderTimer !== null) {
      clearInterval(renderTimer);
      renderTimer = null;
    }

    monitors.setWatched([]);
    void usageReader.close();
  };

  // Not async: Paseo closes a subscription once its handler's promise settles, so
  // an async handler would end the stream right after the first snapshot.
  server.handle(providerStatusWatch, (_input, { push, signal }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => {
      subscribers.delete(push);
      if (subscribers.size === 0) {
        stopPolling();
      }
    }, { once: true });

    void push(lastSnapshot);
    startPolling();
  });

  server.handle(providerStatusRefresh, async () => {
    await Promise.all([readUsage(true), monitors.refreshWatched()]);
    return { isRefreshed: lastSnapshot.error === null, reason: lastSnapshot.error };
  });

  // Plugin Settings writes the file from another plugin, so the row follows the file itself.
  const watchedSettingsPath = settingsPath();
  const updates = watchProviderUpdates(
    (views) => publish({ ...lastSnapshot, updates: views }),
    createDaemonClient,
    readSettings,
  );
  server.handle(providerUpdateStart, async ({ provider }) => ({ reason: updates.start(provider) }));
  server.handle(providerUpdateDismiss, async ({ provider, release }) => {
    updates.dismiss(provider, release);
    return {};
  });

  const onSettingsFileChange = (): void => {
    const settings = readSettings();
    if (JSON.stringify(settings.updates) !== JSON.stringify(lastSnapshot.settings.updates)) {
      updates.refresh();
    }

    publish({ ...lastSnapshot, settings, updates: updates.views() });
  };
  watchFile(watchedSettingsPath, { interval: SETTINGS_CHECK_INTERVAL_MS, persistent: false }, onSettingsFileChange);

  return () => {
    unwatchFile(watchedSettingsPath, onSettingsFileChange);
    updates.dispose();
    subscribers.clear();
    stopPolling();
    monitors.dispose();
  };
}
