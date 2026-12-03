import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startRootsService } from './server/roots';

/**
 * Serves the Folders panel: each workspace's roots, kept in its plugin metadata,
 * and the listing of the folders inside them.
 */
export default function contribute(server: PluginServerContext): () => void {
  return startRootsService(server);
}
