import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startStatusMonitor } from './server/status-monitor';

/**
 * Serves the Claude status row: the status page reading and the local 529
 * listener the VS Code extension runs, here in the daemon so they work without
 * VS Code. The cleanup closes the listener and stops the timers.
 */
export default function contribute(server: PluginServerContext): () => void {
  return startStatusMonitor(server);
}
