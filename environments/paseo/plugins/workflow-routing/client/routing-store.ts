// The person's workflow routing on this client, as the daemon last sent it,
// shared by every composer item so one subscription serves them all.

import { EMPTY_ROUTING, type WorkflowRouting } from '../shared/vendored-modules/workflow-routing/routing';

/** The routing every composer item reads, in the shape `useSyncExternalStore` takes. */
export interface RoutingStore {
  /** The routing as last sent; empty until the daemon has answered. */
  get(): WorkflowRouting;

  /** Calls `listener` after each change; returns the function that stops it. */
  subscribe(listener: () => void): () => void;

  /** Replaces the routing and tells the listeners. */
  set(routing: WorkflowRouting): void;
}

/** Makes an empty store. */
export function createRoutingStore(): RoutingStore {
  // The routing as last sent.
  let current: WorkflowRouting = EMPTY_ROUTING;

  // The components reading the store.
  const listeners = new Set<() => void>();

  return {
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (routing) => {
      current = routing;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}
