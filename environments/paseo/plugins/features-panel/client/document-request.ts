import { useSyncExternalStore } from 'react';

/** The ID of the panel that shows one .ai-work document in its own workspace tab. */
export const DOCUMENT_PANEL_ID = 'document';

/** The Features panel's ID, shared by its registration and the document tab, which opens among its tabs. */
export const FEATURES_PANEL_ID = 'features';

/** A document to show in the document tab, and the item's line in it when opened from one. */
export interface DocumentTarget {
  /** The document's path. */
  file: string;

  /** The zero-based line of the item it was opened from, if any. */
  line?: number;
}

/**
 * Hands a document to the document tab. Paseo opens a workspace panel without
 * parameters (it accepts none), so the request waits here until the document tab of
 * the same workspace takes it; every panel runs in this plugin's one client bundle.
 */
interface DocumentRequest {
  // The workspace whose document tab the request is for.
  workspaceId: string;

  // The document to show.
  target: DocumentTarget;
}

// The request not taken yet, by workspace ID.
const pendingRequests = new Map<string, DocumentRequest>();

// The document tabs listening for requests.
const listeners = new Set<() => void>();

/** Leaves a request for the document tab of a workspace and wakes the tabs that are open. */
export function requestDocument(workspaceId: string, target: DocumentTarget): void {
  pendingRequests.set(workspaceId, { workspaceId, target });
  for (const listener of listeners) {
    listener();
  }
}

/** Removes the request once a tab has shown it, so a tab restored later keeps its own document. */
export function takeDocumentRequest(workspaceId: string): void {
  pendingRequests.delete(workspaceId);
}

/** Starts listening for requests; returns the function that stops. */
function subscribeRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The document waiting for this workspace's document tab, or null when there is none. */
export function usePendingDocumentRequest(workspaceId: string): DocumentTarget | null {
  return useSyncExternalStore(
    subscribeRequests,
    () => pendingRequests.get(workspaceId)?.target ?? null,
  );
}
