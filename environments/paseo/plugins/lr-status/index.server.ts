import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerStatusWatch } from './server/status-watch';

/**
 * Serves the lightweight-router status pills: each Claude agent's latest routing
 * and turn-ending verdicts, read from the files the Mod publishes per session.
 * Paseo removes the handler when the plugin stops; the poll ends with the last
 * subscription.
 */
export default function contribute(server: PluginServerContext): () => void {
  registerStatusWatch(server);
  return () => {};
}
