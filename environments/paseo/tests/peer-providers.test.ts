// What the providers of the Paseo host add to the peer routing screens of Plugin Settings: the asking
// harnesses and the peers that can be offered. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/peer-providers.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  NO_KNOWN_PROVIDERS,
  knownProvidersOf,
  offeredPeers,
  providersWithoutPeer,
  shownHarnesses,
  undefinedPeers,
} from '../plugins/plugin-settings/client/peer/peer-providers';
import type { PeerDefinitionView, PeerRouting, UseView } from '../plugins/plugin-settings/shared/peer-contracts';

/** A peer of a harness, as peer.py describes it. */
function peerOf(name: string, harness: string | null): PeerDefinitionView {
  return {
    name,
    problem: '',
    harness,
    command: name,
    startedWith: [name],
    isFound: true,
    readArguments: [],
    writeArguments: [],
    lastMessage: 'stdout',
  };
}

/** A use that holds values of its own for the given harnesses. */
function useWithOverrides(harnesses: readonly string[]): UseView {
  return {
    name: 'opinion',
    isKnown: true,
    isStored: true,
    mode: 'read',
    description: '',
    peer: [],
    allowSameHarness: false,
    enabled: true,
    byHarness: Object.fromEntries(harnesses.map((harness) => [harness, { peer: [], allowSameHarness: null }])),
  };
}

/** The routing of two defined peers and one of no harness, with two more the pack can define. */
const ROUTING: PeerRouting = {
  settings: { path: '', exists: true, problem: '', canBeWritten: true },
  peers: [peerOf('codex', 'codex'), peerOf('claude', 'claude'), peerOf('local', null)],
  availablePeers: [peerOf('copilot', 'copilot'), peerOf('antigravity', 'antigravity')],
  harnesses: [],
  uses: [],
};

/** The names of peers. */
function namesOf(peers: readonly PeerDefinitionView[]): string[] {
  return peers.map((peer) => peer.name);
}

describe('the providers of a snapshot', () => {
  test('one that is off or whose CLI is missing is not usable; one that is loading or failed is', () => {
    const providers = knownProvidersOf([
      { provider: 'claude', enabled: true, status: 'ready' },
      { provider: 'copilot', status: 'loading' },
      { provider: 'codex', enabled: true, status: 'error' },
      { provider: 'pi', enabled: true, status: 'unavailable' },
      { provider: 'opencode', enabled: false, status: 'ready' },
    ]);
    assert.deepEqual(providers, { usable: ['claude', 'copilot', 'codex'], unusable: ['pi', 'opencode'] });
  });
});

describe('the asking harnesses', () => {
  const providers = { usable: ['claude'], unusable: ['codex', 'pi'] };

  test('an unusable one is shown only while a use holds values of its own for it', () => {
    const harnesses = ['claude', 'codex', 'pi', 'unknown-to-paseo'];
    assert.deepEqual(shownHarnesses(harnesses, [useWithOverrides([])], providers), ['claude', 'unknown-to-paseo']);
    assert.deepEqual(
      shownHarnesses(harnesses, [useWithOverrides(['codex'])], providers),
      ['claude', 'codex', 'unknown-to-paseo'],
    );
  });

  test('all are shown when the providers are not known', () => {
    assert.deepEqual(shownHarnesses(['claude', 'codex'], [], NO_KNOWN_PROVIDERS), ['claude', 'codex']);
  });
});

describe('the peers', () => {
  test('a usable provider adds the definition of the pack, and an unusable one takes its peer away', () => {
    const providers = { usable: ['claude', 'copilot'], unusable: ['codex', 'antigravity'] };
    assert.deepEqual(namesOf(offeredPeers(ROUTING, providers)), ['claude', 'local', 'copilot']);
    assert.deepEqual(namesOf(undefinedPeers(ROUTING, providers)), ['copilot']);
  });

  test('only the defined ones are offered when the providers are not known', () => {
    assert.deepEqual(namesOf(offeredPeers(ROUTING, NO_KNOWN_PROVIDERS)), ['codex', 'claude', 'local']);
  });

  test('a usable provider without any definition is named', () => {
    const providers = { usable: ['claude', 'copilot', 'opencode'], unusable: ['pi'] };
    assert.deepEqual(providersWithoutPeer(ROUTING, providers), ['opencode']);
  });
});
