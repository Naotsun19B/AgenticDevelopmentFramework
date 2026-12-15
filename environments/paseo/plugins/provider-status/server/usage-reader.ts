// Reads the daemon's usage reports: the same list the app's own Usage row reads,
// so every usage source, built in or added by a plugin, arrives here without
// changes. The plugin SDK offers no call for that list, so the plugin talks to
// the daemon through a client of its own, signed in with the daemon's local
// credential like the bundled CLI.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createHostClient } from '@getpaseo/client/node';

import type { UsageReportView } from '../shared/contracts';
import { activeCustomSources } from '../shared/vendored-modules/provider-aliases/providers';
import { mergeAntigravityUsage } from './antigravity-usage';

/** A client of the daemon, as the SDK's node entry makes it. */
type DaemonClient = ReturnType<typeof createHostClient>;

/** Update checks have a separate lifetime from sidebar subscriptions. */
export function createDaemonClient(clientId: string): DaemonClient {
  return createHostClient(daemonListenAddress(), {
    clientId,
    clientType: 'cli',
    localCredential: readLocalCredential,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    reconnect: { enabled: false },
  });
}

/** One report as the daemon sends it. */
type UsageReportEntry = Awaited<ReturnType<DaemonClient['listUsageReports']>>['reports'][number];

/** The latest attempt's outcome of a report, whatever it was. */
type UsageReportOutcome = UsageReportEntry['report'];

/** Where the daemon listens when its config names no address. */
const DEFAULT_LISTEN_ADDRESS = '127.0.0.1:6767';

/** How the plugin's client introduces itself to the daemon. */
const CLIENT_ID = 'adf-provider-status';

/** How long connecting to the daemon may take before the read counts as failed. */
const CONNECT_TIMEOUT_MS = 10 * 1000;

/** Reads the usage reports through one client of the daemon, kept between reads. */
export interface UsageReader {
  /** Reads every report; `shouldForceRefresh` asks each source past the daemon's cache. Throws when the read fails. */
  read(shouldForceRefresh: boolean): Promise<UsageReportView[]>;

  /** Closes the client; the next read connects anew. */
  close(): Promise<void>;
}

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
    case 'not_fetched':
      // The source has not been asked yet, so there is no problem to name.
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

/** Makes a reader whose client connects on the first read. */
export function createUsageReader(): UsageReader {
  // The connected client of the daemon, or null until the next read connects.
  let daemonClient: DaemonClient | null = null;

  const close = async (): Promise<void> => {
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

    const freshClient = createDaemonClient(CLIENT_ID);
    try {
      await freshClient.connect();
    } catch (error) {
      await freshClient.close().catch(() => undefined);
      throw error;
    }

    daemonClient = freshClient;
    return freshClient;
  };

  const read = async (shouldForceRefresh: boolean): Promise<UsageReportView[]> => {
    try {
      const client = await connectedClient();
      const payload = await client.listUsageReports({ forceRefresh: shouldForceRefresh });
      const reports = mergeAntigravityUsage(payload.reports.map(toReportView));
      if (reports.every((report) => report.isDefaultEnabled)) {
        return reports;
      }

      // A failed provider lookup must not hide the usage readings we already have.
      const snapshot = await client.getProvidersSnapshot().catch((error: unknown) => {
        console.warn('[provider-status] provider lookup failed', error);
        return null;
      });
      const sources = activeCustomSources(snapshot?.entries ?? []);
      return reports.map((report) => (
        sources.has(report.sourceId) ? { ...report, isDefaultEnabled: true } : report
      ));
    } catch (error) {
      // A dropped connection is not retried here; the next read connects anew.
      await close();
      throw error;
    }
  };

  return { read, close };
}
