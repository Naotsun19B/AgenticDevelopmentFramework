import type { PluginServerContext } from '@getpaseo/plugin/server';

import { createProvider, createUsageSource } from './server/provider.js';

/** Register both contributions so quota discovery survives disabling the built-in provider. */
export default function contribute(server: PluginServerContext): () => void {
  server.registerProvider(createProvider());
  server.registerUsageSource(createUsageSource());
  // Paseo owns the registration but still requires a cleanup callback.
  return () => {};
}
