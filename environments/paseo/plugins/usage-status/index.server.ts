import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startUsageWatch } from './server/usage-watch';

/**
 * Serves the usage row: the daemon's usage reports, read while a client watches.
 * The cleanup stops the reads and closes the plugin's client of the daemon.
 */
export default function contribute(server: PluginServerContext): () => void {
  return startUsageWatch(server);
}
