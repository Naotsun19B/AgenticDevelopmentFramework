// Renames an agent. The plugin SDK's agent handle has no call that renames an
// agent, so the rename goes through a daemon client of the plugin's own, using the local
// endpoint like the bundled CLI, and asks for the
// same update as `paseo agent update --name`. The CLI itself is not used: its
// path is only known where the desktop app started the daemon, and a daemon
// started on its own would leave every agent unnamed.

import { createHostClient } from '@getpaseo/client/node';

import { daemonConnection } from './vendored-modules/daemon-connections/connection';

/** How the plugin's own daemon client introduces itself. */
const CLIENT_ID = 'adf-work-item-title';

/** How long connecting to the daemon may take. */
const CONNECT_TIMEOUT_MS = 10 * 1000;

/** Gives an agent a new name through a short-lived daemon client. Renames are rare, so none is kept open. */
export async function renameAgent(agentId: string, name: string): Promise<void> {
  const { address, auth } = daemonConnection();
  const daemonClient = createHostClient(address, {
    clientId: CLIENT_ID,
    clientType: 'cli',
    ...auth,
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
