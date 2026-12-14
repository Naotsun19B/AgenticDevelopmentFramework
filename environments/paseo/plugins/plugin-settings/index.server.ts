import type { PluginServerContext } from '@getpaseo/plugin/server';

import { readOverview, releaseLease } from './server/leases/coord-calls';
import { changeRouting, readRouting } from './server/peer/peer-cli';
import { registerFileSettings } from './server/file-settings';
import { createStore, folders } from './server/vendored-modules/todo/store';
import { FOLDERS, TODO_RPC } from './shared/vendored-modules/todo/rpc';
import { registerModelSetting } from './server/question-assist/model-setting-service';
import { sessionLeasesOverview, sessionLeasesRelease } from './shared/leases-contracts';
import { peerRoutingChange, peerRoutingRead } from './shared/peer-contracts';

/**
 * Serves the panels of Plugin Settings. Each reads and writes where its setting
 * lives: the session-coordination pack's coord.py for the leases, the peer
 * pack's peer.py for the peer routing, and the files of the framework's user
 * data area for the rest. Nothing is polled here; a panel asks while it is open.
 */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(sessionLeasesOverview, async (_input) => readOverview());
  server.handle(sessionLeasesRelease, async (input) => releaseLease(input));
  server.handle(peerRoutingRead, ({ harnesses }) => readRouting(harnesses));
  server.handle(peerRoutingChange, ({ changes, harnesses }) => changeRouting(changes, harnesses));
  registerModelSetting(server);
  registerFileSettings(server);
  const todos = createStore();
  server.handle(FOLDERS, ({ path }) => folders(path));
  server.handle(TODO_RPC, (command) => todos.dispatch(command));
  return () => {};
}
