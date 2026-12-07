// Serves the person's workflow routing to the app. The routing lives in the
// framework's `config/workflow-routing.json`, which ADF Settings writes from
// another plugin, so the file itself is polled (every two seconds, see
// `watchRouting`) and every change is pushed to the subscribed clients.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { type WorkflowRoutingState, workflowRoutingRead, workflowRoutingWatch } from '../shared/contracts';
import { EMPTY_ROUTING } from '../shared/vendored-modules/workflow-routing/routing';
import { readRouting, watchRouting } from '../shared/vendored-modules/workflow-routing/store';

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** Serves the read RPC and the watch; returns the function that stops polling the file. */
export function registerRoutingWatch(server: PluginServerContext): () => void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: WorkflowRoutingState) => Promise<void>>();

  // The routing as last read. A file that cannot be read keeps the routing read before it.
  let lastState: WorkflowRoutingState = { routing: EMPTY_ROUTING, error: null };

  const readState = (): WorkflowRoutingState => {
    try {
      lastState = { routing: readRouting(), error: null };
    } catch (error: unknown) {
      lastState = { routing: lastState.routing, error: messageOf(error) };
      console.error(`[workflow-routing] could not read the routing: ${lastState.error}`);
    }

    return lastState;
  };

  readState();

  server.handle(workflowRoutingRead, () => readState());

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(workflowRoutingWatch, (_input, { push, signal }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => subscribers.delete(push), { once: true });
    void push(lastState);
  });

  return watchRouting(() => {
    const state = readState();
    for (const push of subscribers) {
      void push(state);
    }
  });
}
