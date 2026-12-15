import type { PluginServerContext } from '@getpaseo/plugin/server';

import { createProvider } from './server/provider.js';

/** Keep the built-in usage source and existing chats under their original owner. */
export default function contribute(server: PluginServerContext): () => void {
  server.registerProvider(createProvider());
  // Paseo owns the registration but still requires a cleanup callback.
  return () => {};
}
