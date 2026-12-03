import { useSyncExternalStore } from 'react';

/**
 * A feature filter the Features panel hands to the Q&A panel. Paseo opens a panel
 * without parameters, so the request waits here until the Q&A panel of the same
 * workspace takes it; both panels run in this plugin's one client bundle.
 */
export interface QaRequest {
  /** The workspace whose Q&A panel the request is for. */
  workspaceId: string;

  /** The feature to narrow to, or null for every feature. */
  feature: string | null;
}

// The request not taken yet, by workspace ID.
const pendingRequests = new Map<string, QaRequest>();

// The Q&A panels listening for requests.
const listeners = new Set<() => void>();

/** Leaves a request for the Q&A panel of a workspace and wakes the panels that are open. */
export function requestQaFeature(workspaceId: string, feature: string | null): void {
  pendingRequests.set(workspaceId, { workspaceId, feature });
  for (const listener of listeners) {
    listener();
  }
}

/** Removes the request once a panel has applied it, so reopening the panel later keeps its own filter. */
export function takeQaRequest(workspaceId: string): void {
  pendingRequests.delete(workspaceId);
}

/** Starts listening for requests; returns the function that stops. */
function subscribeRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The request waiting for this workspace's Q&A panel, or null when there is none. */
export function usePendingQaRequest(workspaceId: string): QaRequest | null {
  return useSyncExternalStore(
    subscribeRequests,
    () => pendingRequests.get(workspaceId) ?? null,
  );
}
