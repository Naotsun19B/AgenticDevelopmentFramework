import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerOfferWatch } from './server/offer-watch';

/**
 * Serves the command pills: what each idle Claude agent's latest reply recommends,
 * and the press that sends it, and the clear pill's `/clear`. Paseo removes the
 * handlers when the plugin stops; the poll ends with the last subscription, and
 * the watch on the settings and workflow routing files with the plugin.
 */
export default function contribute(server: PluginServerContext): () => void {
  return registerOfferWatch(server);
}
