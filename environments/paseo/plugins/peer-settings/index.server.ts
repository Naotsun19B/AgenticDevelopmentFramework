import type { PluginServerContext } from '@getpaseo/plugin/server';

import { changeRouting, readRouting } from './server/peer-cli';
import { peerRoutingChange, peerRoutingRead } from './shared/contracts';

/**
 * Serves the peer routing tab: reads and changes the peer pack's settings
 * through the pack's own peer.py, so the checks and the write stay in one
 * place. Paseo removes the handlers when the plugin stops; nothing else runs.
 */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(peerRoutingRead, () => readRouting());
  server.handle(peerRoutingChange, ({ changes }) => changeRouting(changes));
  return () => {};
}
