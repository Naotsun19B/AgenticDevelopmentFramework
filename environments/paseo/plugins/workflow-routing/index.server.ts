import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerRoutingWatch } from './server/routing-watch';

/**
 * Serves the model each workflow skill runs on, as set in Plugin Settings. Paseo
 * removes the handlers when the plugin stops; the poll of the routing file stops
 * with the plugin.
 */
export default function contribute(server: PluginServerContext): () => void {
  return registerRoutingWatch(server);
}
