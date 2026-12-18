import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerBuildWatch } from './server/build-watch';

/**
 * Watches the UE builds of the daemon's workspaces and serves them to the app.
 * Paseo removes the hooks and handlers when the plugin stops; the returned
 * cleanup stops the polling timer.
 */
export default function contribute(server: PluginServerContext): () => void {
  return registerBuildWatch(server);
}
