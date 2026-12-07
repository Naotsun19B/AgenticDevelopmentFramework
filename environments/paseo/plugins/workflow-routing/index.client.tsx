import type { PluginClientContext } from '@getpaseo/plugin/client';

import { registerRoutingItem } from './client/routing-item';
import { createRoutingStore } from './client/routing-store';
import { workflowRoutingWatch } from './shared/contracts';

/**
 * Runs each workflow skill on the model set for it in Plugin Settings: an item in
 * every composer switches the composer to the skill's model once its text opens
 * with the skill, or offers to run the skill in a new chat when it is set to
 * another provider. The daemon sends the routing whenever its file changes.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store = createRoutingStore();
  const subscription = client.subscribe(workflowRoutingWatch, {}, (event) => {
    store.set(event.routing);
  });
  const removeItem = registerRoutingItem(client, store);

  return () => {
    removeItem();
    subscription();
  };
}
