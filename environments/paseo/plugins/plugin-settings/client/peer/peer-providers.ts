// What the providers of the Paseo host mean for the peer pack's routing: which
// harnesses can ask, and which peers can be offered. A harness of the peer pack
// has the same name as its provider in Paseo.

import type { PeerDefinitionView, PeerRouting, UseView } from '../../shared/peer-contracts';

/** The part of a provider's snapshot entry that says whether it can be used. */
export interface ProviderEntry {
  /** The provider's name. */
  provider: string;

  /** Whether the provider is turned on in Paseo; on when absent. */
  enabled?: boolean;

  /** The state of the provider, such as `ready` or `unavailable`. */
  status?: string;
}

/** The providers the Paseo host knows, by whether a chat can be opened with them. */
export interface KnownProviders {
  /** The providers that are on and whose CLI is there. */
  usable: string[];

  /** The providers that are off or whose CLI is missing. */
  unusable: string[];
}

/** The providers as they stand when the host could not say: none known, so nothing is added or hidden. */
export const NO_KNOWN_PROVIDERS: KnownProviders = { usable: [], unusable: [] };

/**
 * Whether a provider can be used. One whose CLI is not installed still counts
 * as enabled, and only its status tells. One that is loading or failed for now
 * counts as usable, so its section does not come and go.
 */
export function isProviderUsable(entry: ProviderEntry): boolean {
  return entry.enabled !== false && entry.status !== 'unavailable';
}

/** Sorts the providers of a snapshot by whether they can be used. */
export function knownProvidersOf(entries: readonly ProviderEntry[]): KnownProviders {
  return {
    usable: entries.filter((entry) => isProviderUsable(entry)).map((entry) => entry.provider),
    unusable: entries.filter((entry) => !isProviderUsable(entry)).map((entry) => entry.provider),
  };
}

/**
 * The asking harnesses to show for the given uses. One that Paseo cannot use is
 * left out, unless a use holds values of its own for it, which would otherwise
 * apply unseen.
 */
export function shownHarnesses(
  harnesses: readonly string[],
  uses: readonly UseView[],
  providers: KnownProviders,
): string[] {
  return harnesses.filter((harness) => (
    !providers.unusable.includes(harness) ||
    uses.some((use) => use.byHarness[harness] !== undefined)
  ));
}

/** The pack's own definitions the settings lack, for the harnesses Paseo can use. */
export function undefinedPeers(routing: PeerRouting, providers: KnownProviders): PeerDefinitionView[] {
  return (routing.availablePeers ?? []).filter((peer) => (
    peer.harness !== null && providers.usable.includes(peer.harness)
  ));
}

/**
 * The peers that can be added to a list: the defined ones, except those of a
 * harness Paseo cannot use, then those the settings do not define yet.
 */
export function offeredPeers(routing: PeerRouting, providers: KnownProviders): PeerDefinitionView[] {
  const definedPeers = routing.peers.filter((peer) => (
    peer.harness === null || !providers.unusable.includes(peer.harness)
  ));
  return [...definedPeers, ...undefinedPeers(routing, providers)];
}

/** The usable providers no peer belongs to, neither defined nor among the pack's own definitions. */
export function providersWithoutPeer(routing: PeerRouting, providers: KnownProviders): string[] {
  const peers = [...routing.peers, ...(routing.availablePeers ?? [])];
  return providers.usable.filter((provider) => !peers.some((peer) => peer.harness === provider));
}
