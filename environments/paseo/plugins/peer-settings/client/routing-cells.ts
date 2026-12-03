// What one cell of the tab means: the values that apply to the requests of a
// use asked from one harness, and whether they can reach any peer at all.

import type { HarnessOverrideView, PeerDefinitionView, UseView } from '../shared/contracts';
import type { Translate } from './translations';

/** The values that apply to the requests of a use asked from one harness. */
export interface EffectiveCell {
  /** The override of the harness, or null when the cell follows the use's default. */
  override: HarnessOverrideView | null;

  /** The peers tried in order; empty for none. */
  peerNames: readonly string[];

  /** Whether the peers come from the use's default rather than from the override. */
  isPeerFromUse: boolean;

  /** Whether a peer of the asking harness may take the request. */
  allowsSameHarness: boolean;

  /** Whether the permission comes from the use's default rather than from the override. */
  isSameHarnessFromUse: boolean;
}

/** The values that apply to the requests of `use` asked from `harness`, as peer.py resolves them. */
export function effectiveCell(use: UseView, harness: string): EffectiveCell {
  const override = use.byHarness[harness] ?? null;
  const overridePeers = override?.peer ?? null;
  const overridePermission = override?.allowSameHarness ?? null;
  return {
    override,
    peerNames: overridePeers ?? use.peer,
    isPeerFromUse: (overridePeers === null),
    allowsSameHarness: overridePermission ?? use.allowSameHarness,
    isSameHarnessFromUse: (overridePermission === null),
  };
}

/** The harness a defined peer belongs to, or null when it belongs to none or is not defined. */
export function harnessOf(peers: readonly PeerDefinitionView[], peerName: string): string | null {
  return peers.find((peer) => peer.name === peerName)?.harness ?? null;
}

/**
 * Whether the cell can never reach a peer because of the same-harness rule:
 * it lists peers, every one of them belongs to the asking harness, and that
 * harness is not allowed to take its own requests.
 */
export function isStuckOnSameHarness(
  peers: readonly PeerDefinitionView[],
  harness: string,
  cell: EffectiveCell,
): boolean {
  return (
    !cell.allowsSameHarness &&
    cell.peerNames.length > 0 &&
    cell.peerNames.every((peerName) => harnessOf(peers, peerName) === harness)
  );
}

/** The cell's values in one line, for a cell that follows the use's default. */
export function cellSummary(cell: EffectiveCell, t: Translate): string {
  const peerText = (cell.peerNames.length > 0 ? cell.peerNames.join(' → ') : t('cell.noPeer'));
  const permissionText = (cell.allowsSameHarness ? t('cell.sameHarnessAllowed') : t('cell.sameHarnessDenied'));
  return t('cell.summary', { peers: peerText, permission: permissionText });
}
