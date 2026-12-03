// Reads the daemon's usage reports for the sidebar row: the same list the app's
// own Usage row reads, so every usage source, built in or added by a plugin,
// arrives here without changes. The plugin SDK offers no call for that list, so
// the plugin talks to the daemon through a client of its own, signed in with the
// daemon's local credential like the bundled CLI.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createHostClient } from '@getpaseo/client/node';
import type { PluginServerContext } from '@getpaseo/plugin/server';

import { type UsageReportView, type UsageView, usageRefresh, usageWatch } from '../shared/contracts';

/** A client of the daemon, as the SDK's node entry makes it. */
type DaemonClient = ReturnType<typeof createHostClient>;

/** One report as the daemon sends it. */
type UsageReportEntry = Awaited<ReturnType<DaemonClient['listUsageReports']>>['reports'][number];

/** The latest attempt's outcome of a report, whatever it was. */
type UsageReportOutcome = UsageReportEntry['report'];

/** Where the daemon listens when its config names no address. */
const DEFAULT_LISTEN_ADDRESS = '127.0.0.1:6767';

/** How the plugin's client introduces itself to the daemon. */
const CLIENT_ID = 'paseo-toolbox-usage-status';

/**
 * How often the list is read while a client is subscribed. The daemon keeps each
 * reading for five minutes, so a read between two of its refreshes costs nothing;
 * the app's own row reads as often.
 */
const POLL_INTERVAL_MS = 60 * 1000;

/** How long connecting to the daemon may take before the read counts as failed. */
const CONNECT_TIMEOUT_MS = 10 * 1000;

/** The daemon's home, where its config and local credential live. */
function paseoHome(): string {
  return process.env.PASEO_HOME ?? join(homedir(), '.paseo');
}

/** The address the daemon listens on, from its config, else the default. */
function daemonListenAddress(): string {
  try {
    const config = JSON.parse(readFileSync(join(paseoHome(), 'config.json'), 'utf8')) as {
      // The daemon section of the config, when present.
      daemon?: { listen?: unknown };
    };
    const listen = config.daemon?.listen;
    return (typeof listen === 'string' && listen !== '' ? listen : DEFAULT_LISTEN_ADDRESS);
  } catch {
    return DEFAULT_LISTEN_ADDRESS;
  }
}

/** The credential the daemon grants clients on this machine; undefined when the file is missing. */
function readLocalCredential(): string | undefined {
  try {
    const credential = readFileSync(join(paseoHome(), 'local-credential'), 'utf8').trim();
    return (credential === '' ? undefined : credential);
  } catch {
    return undefined;
  }
}

/** Why an attempt gave no readings, in the words the Usage modal uses. */
function problemTextOf(outcome: UsageReportOutcome): string | null {
  switch (outcome.status) {
    case 'available':
      return null;
    case 'error':
      return outcome.error;
    case 'unavailable': {
      const problem = outcome.problem;
      switch (problem.kind) {
        case 'expired':
          return 'Login expired. Sign in again.';
        case 'rejected':
          return `Login rejected (HTTP ${problem.status}). Sign in again.`;
        case 'no_quota':
          return problem.detail;
      }
    }
  }
}

/**
 * A report flattened for the client: the latest attempt's outcome, and the
 * readings of the latest successful attempt, kept through a failed one as the
 * app keeps them.
 */
function toReportView(entry: UsageReportEntry): UsageReportView {
  const isAvailable = entry.report.status === 'available';
  const reading = (entry.report.status === 'available' ? entry.report : entry.lastSuccessful?.report);
  const successfulAt = (
    isAvailable ?
    (entry.successfulAt ?? entry.fetchedAt) :
    (entry.lastSuccessful?.fetchedAt ?? null)
  );
  const loginProblems = (entry.loginErrors ?? []).map((login) => `${login.harness}: ${problemTextOf(login.report)}`);
  let problem: string | null = null;
  if (!isAvailable) {
    problem = (loginProblems.length > 0 ? loginProblems.join('\n') : problemTextOf(entry.report));
  }

  return {
    id: entry.id,
    sourceId: entry.sourceId,
    sourceLabel: entry.sourceLabel,
    accountLabel: entry.account.label ?? null,
    icon: entry.icon ?? null,
    isDefaultEnabled: entry.defaultEnabled !== false,
    status: entry.report.status,
    problem,
    planLabel: reading?.planLabel ?? null,
    windows: reading?.windows ?? [],
    balances: reading?.balances ?? [],
    details: reading?.details ?? [],
    successfulAt,
    isRetained: !isAvailable && reading !== undefined,
  };
}

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/**
 * Serves the usage list. The daemon is read only while a client is subscribed;
 * the plugin's client to it is closed again when the last one leaves. Answers
 * the cleanup that stops the timer and closes the client.
 */
export function startUsageWatch(server: PluginServerContext): () => void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: UsageView) => Promise<void>>();

  // The last view sent, sent at once to a client that subscribes.
  let lastView: UsageView = { reports: [], fetchedAt: null, error: null };

  // The connected client of the daemon, or null between reads while nobody watches.
  let daemonClient: DaemonClient | null = null;

  // The read under way, shared by callers that arrive while it runs.
  let pendingRead: Promise<void> | null = null;

  // The timer of the next read, set while any client is subscribed.
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const publish = (view: UsageView): void => {
    lastView = view;
    for (const push of subscribers) {
      void push(lastView);
    }
  };

  const closeClient = async (): Promise<void> => {
    const closing = daemonClient;
    daemonClient = null;
    if (closing !== null) {
      await closing.close().catch(() => undefined);
    }
  };

  const connectedClient = async (): Promise<DaemonClient> => {
    if (daemonClient !== null) {
      return daemonClient;
    }

    const freshClient = createHostClient(daemonListenAddress(), {
      clientId: CLIENT_ID,
      clientType: 'cli',
      localCredential: readLocalCredential,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnect: { enabled: false },
    });
    try {
      await freshClient.connect();
    } catch (error) {
      await freshClient.close().catch(() => undefined);
      throw error;
    }

    daemonClient = freshClient;
    return freshClient;
  };

  const readReports = (shouldForceRefresh: boolean): Promise<void> => {
    if (pendingRead !== null && !shouldForceRefresh) {
      return pendingRead;
    }

    const read = (async (): Promise<void> => {
      try {
        const client = await connectedClient();
        const payload = await client.listUsageReports({ forceRefresh: shouldForceRefresh });
        publish({ reports: payload.reports.map(toReportView), fetchedAt: new Date().toISOString(), error: null });
      } catch (error) {
        // A dropped connection is not retried here; the next read connects anew.
        await closeClient();
        console.error(`[usage-status] reading usage failed: ${messageOf(error)}`);
        publish({ ...lastView, error: messageOf(error) });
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

  const stopPolling = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    void closeClient();
  };

  // Not async: Paseo closes a subscription once its handler's promise settles, so
  // an async handler would end the stream right after the first view.
  server.handle(usageWatch, (_input, { push, signal }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => {
      subscribers.delete(push);
      if (subscribers.size === 0) {
        stopPolling();
      }
    }, { once: true });

    void push(lastView);
    if (pollTimer === null) {
      pollTimer = setInterval(() => void readReports(false), POLL_INTERVAL_MS);
      void readReports(false);
    }
  });

  server.handle(usageRefresh, async () => {
    await readReports(true);
    return { isRefreshed: lastView.error === null, reason: lastView.error };
  });

  return () => {
    subscribers.clear();
    stopPolling();
  };
}
