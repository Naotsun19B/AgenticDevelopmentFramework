import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startRootsService } from './server/roots';
import { startSettingsService } from './server/settings-watch';

/**
 * Serves the Folders panel: each workspace's roots, kept in its plugin metadata,
 * the listing of the folders inside them, and the person's choices for the panel.
 */
export default function contribute(server: PluginServerContext): () => void {
  const stopRoots = startRootsService(server);
  const stopSettings = startSettingsService(server);
  return () => {
    stopRoots();
    stopSettings();
  };
}
