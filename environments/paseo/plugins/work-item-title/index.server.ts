import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerTitleWatch } from './server/title-watch';

/**
 * Renames an agent after the work item a workflow skill starts on. The plugin
 * has no screen: turning it off in Settings > Plugins keeps the names Paseo gives.
 */
export default function contribute(server: PluginServerContext): () => void {
  registerTitleWatch(server);
  return () => {};
}
