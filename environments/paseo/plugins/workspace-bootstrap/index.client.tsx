import type { PluginClientContext } from '@getpaseo/plugin/client';

import { workspaceBootstrapWatch } from './shared/contracts';

/**
 * Holds the watch subscription open while this app is connected. The server
 * needs it to reach Paseo; the app draws nothing.
 */
export default function contribute(client: PluginClientContext): () => void {
  const subscription = client.subscribe(workspaceBootstrapWatch, {}, () => {});
  subscription.ready.catch((error: unknown) => {
    console.error('Workspace bootstrap: the daemon refused the watch', error);
  });

  return () => {
    subscription();
  };
}
