import type { PluginServerContext } from '@getpaseo/plugin/server';

import { readOverview, releaseLease } from './server/coord-calls';
import { sessionLeasesOverview, sessionLeasesRelease } from './shared/contracts';

/**
 * Serves the session leases screen: the overview of every lease the
 * session-coordination pack keeps on this machine, and the release of one by
 * hand. Both run the pack's coord.py; nothing is polled here, the screen asks
 * while it is open.
 */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(sessionLeasesOverview, async (_input) => readOverview());
  server.handle(sessionLeasesRelease, async (input) => releaseLease(input));
  return () => {};
}
