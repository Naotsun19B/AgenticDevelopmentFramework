import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerOfferWatch } from './server/offer-watch';

/**
 * Validates commands from chat history and serves the clear pill. Paseo removes the
 * handlers when the plugin stops; the poll ends with the last subscription, and
 * the watch on the settings and workflow routing files with the plugin.
 */
export default function contribute(server: PluginServerContext): () => void {
  return registerOfferWatch(server);
}
