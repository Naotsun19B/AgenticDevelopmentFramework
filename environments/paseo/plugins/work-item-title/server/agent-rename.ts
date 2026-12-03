// Renames an agent. The plugin SDK's agent handle has no call that renames an
// agent, so the rename goes through a daemon client of the plugin's own, signed
// in with the daemon's local credential like the bundled CLI, and asks for the
// same update as `paseo agent update --name`. The CLI itself is not used: its
// path is only known where the desktop app started the daemon, and a daemon
// started on its own would leave every agent unnamed.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createHostClient } from '@getpaseo/client/node';

/** Where the daemon listens when its config names no address. */
const DEFAULT_LISTEN_ADDRESS = '127.0.0.1:6767';

/** How the plugin's own daemon client introduces itself. */
const CLIENT_ID = 'adf-work-item-title';

/** How long connecting to the daemon may take. */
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

/** Gives an agent a new name through a short-lived daemon client. Renames are rare, so none is kept open. */
export async function renameAgent(agentId: string, name: string): Promise<void> {
  const daemonClient = createHostClient(daemonListenAddress(), {
    clientId: CLIENT_ID,
    clientType: 'cli',
    localCredential: readLocalCredential,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    reconnect: { enabled: false },
  });
  try {
    await daemonClient.connect();
    await daemonClient.updateAgent(agentId, { name });
  } finally {
    await daemonClient.close().catch(() => undefined);
  }
}
