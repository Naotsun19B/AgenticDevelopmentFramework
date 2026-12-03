import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startProviderWatch } from './server/provider-watch';

/**
 * Serves the provider row: the daemon's usage reports, each connected provider's
 * status page reading, the local 529 listener the VS Code extension also runs,
 * and the user's choices. The cleanup closes the listener and stops the timers.
 */
export default function contribute(server: PluginServerContext): () => void {
  return startProviderWatch(server);
}
