// Opens a plugin's own Explorer panel in each workspace that carries the panel's mark (see
// marks.ts), once: the mark is cleared first, then the panel is opened, which also moves the app
// to that workspace. A panel that opens after others waits until their marks are gone, so the
// tabs come up in order and the last one ends in front; it opens anyway after a while, so a
// panel whose plugin is not running does not hold the others back.

import type { PluginClientContext } from '@getpaseo/plugin/client';

import { isMarkLive, markKeyOf, markedPanelsOf, type OpenOnCreatePanel, panelsOpenedBefore } from './marks';

/** How long a panel waits for the panels that open before it, from when it first saw its mark. */
const EARLIER_PANELS_TIMEOUT_MS = 5000;

/**
 * How long a panel that opens after others waits once their marks are gone. Their plugins clear
 * a mark before opening, so the cleared mark can arrive here a moment before their tab opens.
 */
const AFTER_EARLIER_PANELS_DELAY_MS = 750;

/** How many workspaces one page of the listing asks for. */
const WORKSPACE_PAGE_LIMIT = 200;

/** Waits the given time. */
function sleep(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

/**
 * Watches the workspaces for the given panel's mark and calls `openPanel` once for each marked
 * workspace. Looks at the workspaces already there when it starts, then at every update.
 * Returns the cleanup that stops watching.
 */
export function watchOpenOnCreate(
  client: PluginClientContext,
  panel: OpenOnCreatePanel,
  openPanel: (workspaceId: string) => void,
): () => void {
  // The panels that open before this one.
  const earlierPanels = panelsOpenedBefore(panel);

  // The latest metadata of each workspace that carries a mark, by workspace ID.
  const markedMetadata = new Map<string, unknown>();

  // When this client first saw the mark of each workspace still waiting for earlier panels.
  const firstSeenAtMs = new Map<string, number>();

  // The pending second look at each workspace still waiting for earlier panels.
  const recheckTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // The workspaces whose mark this client already took, so it opens the panel only once.
  const claimed = new Set<string>();

  // Set once the plugin stops, so nothing opens afterwards.
  let isStopped = false;

  const forgetWaiting = (workspaceId: string): void => {
    clearTimeout(recheckTimers.get(workspaceId));
    recheckTimers.delete(workspaceId);
    firstSeenAtMs.delete(workspaceId);
  };

  // Clears the mark, then opens the panel unless the mark had run out.
  const claim = async (workspaceId: string, shouldOpen: boolean): Promise<void> => {
    try {
      await client.paseo.workspaces.ref(workspaceId).setMetadata({ [markKeyOf(panel)]: null });
    } catch (error: unknown) {
      console.error(`Open on create: could not clear the ${panel} mark of ${workspaceId}`, error);
    }

    if (!shouldOpen) {
      return;
    }

    if (earlierPanels.length > 0) {
      await sleep(AFTER_EARLIER_PANELS_DELAY_MS);
    }

    if (!isStopped) {
      openPanel(workspaceId);
    }
  };

  const consider = (workspaceId: string): void => {
    if (isStopped || claimed.has(workspaceId)) {
      return;
    }

    const marks = markedPanelsOf(markedMetadata.get(workspaceId));
    const markedAtMs = marks.get(panel);
    if (markedAtMs === undefined) {
      forgetWaiting(workspaceId);
      return;
    }

    const nowMs = Date.now();
    const isLive = isMarkLive(markedAtMs, nowMs);
    const seenAtMs = firstSeenAtMs.get(workspaceId) ?? nowMs;
    const waitedMs = nowMs - seenAtMs;
    const isWaitingForEarlier = earlierPanels.some((earlier) => {
      const earlierMarkedAtMs = marks.get(earlier);
      return (earlierMarkedAtMs !== undefined && isMarkLive(earlierMarkedAtMs, nowMs));
    });
    if (isLive && isWaitingForEarlier && waitedMs < EARLIER_PANELS_TIMEOUT_MS) {
      firstSeenAtMs.set(workspaceId, seenAtMs);
      if (!recheckTimers.has(workspaceId)) {
        recheckTimers.set(workspaceId, setTimeout(() => {
          recheckTimers.delete(workspaceId);
          consider(workspaceId);
        }, EARLIER_PANELS_TIMEOUT_MS - waitedMs));
      }

      return;
    }

    forgetWaiting(workspaceId);
    claimed.add(workspaceId);
    void claim(workspaceId, isLive);
  };

  // Keeps the metadata of a workspace that carries a mark, and looks at it. A descriptor without
  // metadata says nothing about the marks, so the ones already known are kept.
  const observe = (workspaceId: string, metadata: unknown): void => {
    if (metadata === undefined) {
      consider(workspaceId);
      return;
    }

    if (markedPanelsOf(metadata).size === 0) {
      markedMetadata.delete(workspaceId);
    } else {
      markedMetadata.set(workspaceId, metadata);
    }

    consider(workspaceId);
  };

  const unsubscribe = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === 'upsert') {
      observe(update.workspace.id, update.workspace.metadata);
    }
  });

  // The workspaces marked while this app was not running, or before the plugin started.
  const scanExisting = async (): Promise<void> => {
    let cursor: string | undefined;
    do {
      const listing = await client.paseo.workspaces.list({ page: { limit: WORKSPACE_PAGE_LIMIT, cursor } });
      if (isStopped) {
        return;
      }

      for (const workspace of listing.entries) {
        if (!workspace.archivingAt) {
          observe(workspace.id, workspace.metadata);
        }
      }
      cursor = (listing.pageInfo.hasMore ? (listing.pageInfo.nextCursor ?? undefined) : undefined);
    } while (cursor !== undefined);
  };
  scanExisting().catch((error: unknown) => console.error('Open on create: could not list workspaces', error));

  return () => {
    isStopped = true;
    unsubscribe();
    for (const timer of recheckTimers.values()) {
      clearTimeout(timer);
    }
    recheckTimers.clear();
  };
}
