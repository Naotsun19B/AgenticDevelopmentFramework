// A client of the daemon the plugin opens for itself, signed in with the
// daemon's local credential like the bundled CLI (the provider-status plugin
// reads the usage the same way). The plugin SDK offers no call for an agent's
// usage, and a hook's client is in hand only once a hook arrives, while a
// restore right after the daemon starts needs to look agents up before that.
//
// The client connects on first use and is closed once it has not been used for
// a while, or as soon as a use fails, so a dropped connection is never reused.
// The credential is read only when connecting and is never logged.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createHostClient } from '@getpaseo/client/node';

import type { UsageWindowReading } from './vendored-modules/auto-resume/usage-limit';
import { withoutReplacedSources } from './vendored-modules/replaced-usage-sources/replaced-sources';

/** A client of the daemon, as the SDK's node entry makes it. */
export type DaemonClient = ReturnType<typeof createHostClient>;

/** An agent as the daemon describes it. */
export type AgentSnapshot = NonNullable<Awaited<ReturnType<DaemonClient['fetchAgent']>>>['agent'];

/** One usage report as the daemon sends it. */
type UsageReportEntry = Awaited<ReturnType<DaemonClient['listUsageReports']>>['reports'][number];

/** Where the daemon listens when its config names no address. */
const DEFAULT_LISTEN_ADDRESS = '127.0.0.1:6767';

/** How the plugin's client introduces itself to the daemon. */
const CLIENT_ID = 'adf-auto-resume-status';

/** How long connecting to the daemon may take before the use counts as failed. */
const CONNECT_TIMEOUT_MS = 10 * 1000;

/** How long the client stays open after its last use. */
const IDLE_CLOSE_MS = 60 * 1000;

/** The plugin's own client of the daemon. */
export interface DaemonLink {
  /** Runs a call on a connected client. Throws when connecting or the call fails. */
  use<TResult>(call: (client: DaemonClient) => Promise<TResult>): Promise<TResult>;

  /** Closes the client; a later use connects anew. */
  close(): Promise<void>;
}

/** One connection and the uses running on it. */
interface Connection {
  // The client, connected or connecting.
  client: DaemonClient;

  // Resolves once the client is connected; rejects when it could not connect.
  ready: Promise<void>;

  // How many uses are running on it.
  userCount: number;

  // Set once a use failed, so the connection is closed when its last use ends.
  isBroken: boolean;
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

/** Makes a link whose client connects on the first use. */
export function createDaemonLink(): DaemonLink {
  // The current connection, or undefined until the next use connects.
  let connection: Connection | undefined;

  // What closes the client after it has been idle.
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const closeConnection = (closing: Connection): void => {
    if (connection === closing) {
      connection = undefined;
      clearIdleTimer();
    }

    void closing.client.close().catch(() => undefined);
  };

  const openConnection = (): Connection => {
    const client = createHostClient(daemonListenAddress(), {
      clientId: CLIENT_ID,
      clientType: 'cli',
      localCredential: readLocalCredential,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      reconnect: { enabled: false },
    });
    const opened: Connection = { client, ready: client.connect(), userCount: 0, isBroken: false };
    // A failed connect is seen by the use that awaits it; this only keeps it from going unhandled.
    opened.ready.catch(() => undefined);

    return opened;
  };

  const use = async <TResult>(call: (client: DaemonClient) => Promise<TResult>): Promise<TResult> => {
    clearIdleTimer();
    if (connection === undefined) {
      connection = openConnection();
    }

    const current = connection;
    current.userCount += 1;
    try {
      await current.ready;
      return await call(current.client);
    } catch (error) {
      // A dropped connection is not used again; the next use connects anew.
      current.isBroken = true;
      if (connection === current) {
        connection = undefined;
      }

      throw error;
    } finally {
      current.userCount -= 1;
      if (current.userCount === 0) {
        if (current.isBroken) {
          closeConnection(current);
        } else if (connection === current) {
          idleTimer = setTimeout(() => closeConnection(current), IDLE_CLOSE_MS);
        }
      }
    }
  };

  const close = async (): Promise<void> => {
    clearIdleTimer();
    const closing = connection;
    connection = undefined;
    if (closing !== undefined) {
      await closing.client.close().catch(() => undefined);
    }
  };

  return { use, close };
}

/**
 * The quota windows a report holds: those of its latest attempt when that
 * succeeded, else those of its last successful one; undefined when it has neither.
 */
function windowsOfReport(entry: UsageReportEntry): UsageWindowReading[] | undefined {
  const reading = (entry.report.status === 'available' ? entry.report : entry.lastSuccessful?.report);
  if (reading === undefined) {
    return undefined;
  }

  return reading.windows.map((usageWindow) => ({
    id: usageWindow.id,
    label: usageWindow.label,
    usedPct: usageWindow.usedPct,
    remainingPct: usageWindow.remainingPct,
    resetsAt: usageWindow.resetsAt,
  }));
}

/**
 * Reads the quota windows that apply to an agent, asking each usage source past
 * the daemon's cache. A source the framework replaces is left out while its
 * replacement reports, so a wrong reading of it does not hold the agent back.
 *
 * @returns The windows, or undefined when no report for the agent has any reading.
 */
export async function readAgentUsageWindows(
  link: DaemonLink,
  agentId: string,
): Promise<UsageWindowReading[] | undefined> {
  const payload = await link.use((client) => client.listUsageReports({ agentId, forceRefresh: true }));
  const readings = withoutReplacedSources(payload.reports)
    .map(windowsOfReport)
    .filter((windows): windows is UsageWindowReading[] => windows !== undefined);

  return (readings.length === 0 ? undefined : readings.flat());
}

/** Looks an agent up; null when the daemon does not know it. */
export function fetchAgentSnapshot(link: DaemonLink, agentId: string): Promise<AgentSnapshot | null> {
  return link.use(async (client) => (await client.fetchAgent({ agentId }))?.agent ?? null);
}
