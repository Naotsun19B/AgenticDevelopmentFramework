import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerProjectWatch } from './server/project-watch';

/**
 * Gives each newly added project a workspace on its own folder, so it shows in
 * the sidebar without a chat. Paseo removes the handler when the plugin stops;
 * the poll ends with the last subscription.
 */
export default function contribute(server: PluginServerContext): () => void {
  registerProjectWatch(server);
  return () => {};
}
