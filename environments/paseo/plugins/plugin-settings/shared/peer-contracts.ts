import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** The settings file of the peer pack, as `peer.py routing` describes it. */
export interface PeerSettingsFile {
  /** Where the file is. */
  path: string;

  /** Whether the file exists. */
  exists: boolean;

  /** Why an existing file cannot be used; empty when it can. */
  problem: string;

  /** Whether a change may be written: the file exists and could be read. */
  canBeWritten: boolean;
}

/** One peer as it is defined. The screen shows it and never changes it. */
export interface PeerDefinitionView {
  /** The peer's name. */
  name: string;

  /** Why the definition cannot be used; empty when it can. */
  problem: string;

  /** The harness the peer belongs to, or null when it belongs to none. */
  harness: string | null;

  /** The command as stored: a name, a command line, or null. */
  command: string | string[] | null;

  /** The command line that starts the peer, before its arguments. */
  startedWith: string[];

  /** Whether the program that starts it was found. */
  isFound: boolean;

  /** The arguments of a read-only request, or null when the peer takes none. */
  readArguments: string[] | null;

  /** The arguments of a request that may write, or null when the peer takes none. */
  writeArguments: string[] | null;

  /** How the last message is taken out of a run, or null when the definition cannot be used. */
  lastMessage: string | null;
}

/** What a use does differently for one asking harness. Null stands for "as the use". */
export interface HarnessOverrideView {
  /** The peers to try in order (empty for none), or null to try the use's. */
  peer: string[] | null;

  /** Whether a peer of the asking harness may take the request, or null to follow the use. */
  allowSameHarness: boolean | null;
}

/** Where a value of a use comes from: the use itself, or the use it inherits from. */
export type UseValueSource = 'use' | 'inherited';

/** Where a value that applies to one asking harness comes from: its override, the use, or the inherited use. */
export type CellValueSource = 'harness' | UseValueSource;

/** The values that apply to the requests of a use asked from one harness, as peer.py resolves them. */
export interface EffectiveHarnessView {
  /** The peers tried in order; empty for none. */
  peer: string[];

  /** Whether a peer of the asking harness may take the request. */
  allowSameHarness: boolean;

  /** Where each value comes from. */
  valueFrom: {
    /** Where the peers come from. */
    peer: CellValueSource;

    /** Where the permission comes from. */
    allowSameHarness: CellValueSource;
  };
}

/** One use: its own values and its overrides by asking harness. */
export interface UseView {
  /** The use's name. */
  name: string;

  /** Whether the framework's callers ask for it. */
  isKnown: boolean;

  /** Whether the settings hold it. */
  isStored: boolean;

  /** The direction its requests are made in (`read` or `write`), or null when it is not known. */
  mode: string | null;

  /** What the use is for; empty when it is not known. */
  description: string;

  /** The peers to try in order; empty for none. */
  peer: string[];

  /** Whether a peer of the asking harness may take the request. */
  allowSameHarness: boolean;

  /** Whether the use goes to a peer at all. */
  enabled: boolean;

  /** The overrides, by asking harness. */
  byHarness: Record<string, HarnessOverrideView>;

  /** The use whose values this one takes where it has none of its own (`opinion` for a field), or null. */
  inheritsFrom?: string | null;

  /** Where each of the use's own values comes from; absent from a pack that does not inherit. */
  valueFrom?: {
    /** Where the peers come from. */
    peer: UseValueSource;

    /** Where the permission comes from. */
    allowSameHarness: UseValueSource;

    /** Where the switch comes from. */
    enabled: UseValueSource;
  };

  /** The values that apply per asking harness; absent from a pack that does not inherit. */
  effectiveByHarness?: Record<string, EffectiveHarnessView>;
}

/** Everything the settings screen draws, as `peer.py routing` prints it. */
export interface PeerRouting {
  /** The settings file. */
  settings: PeerSettingsFile;

  /** The peers, in the order they are defined. */
  peers: PeerDefinitionView[];

  /** The pack's own definitions the settings lack; choosing one adds it. Absent from a pack that has none to offer. */
  availablePeers?: PeerDefinitionView[];

  /** The asking harnesses: those of the peers, those only an override names, then those the call named. */
  harnesses: string[];

  /** The known uses, then every other use the settings hold. */
  uses: UseView[];
}

/** One change of the routing, as `peer.py set-routing` takes it. */
export interface RoutingChange {
  /** The use. */
  use: string;

  /** The asking harness whose override changes; absent or null for the use itself. */
  harness?: string | null;

  /** The peers to try in order; empty for none. Null, for a use that inherits, takes the inherited peers again. */
  peer?: string[] | null;

  /** Whether a peer of the asking harness may take the request. Null, for a use that inherits, inherits it again. */
  allowSameHarness?: boolean | null;

  /** Whether the use is on. Only for the use itself. Null, for a use that inherits, inherits it again. */
  enabled?: boolean | null;

  /**
   * Alone, removes the whole override of the harness so the use's values apply; without a
   * harness, for a use that inherits, removes all its values so it follows the inherited use.
   */
  inherit?: boolean;
}

/** One change as it crosses the wire. */
const CHANGE_SCHEMA = z.object({
  use: z.string().min(1),
  harness: z.string().min(1).nullable().optional(),
  peer: z.array(z.string().min(1)).nullable().optional(),
  allowSameHarness: z.boolean().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  inherit: z.boolean().optional(),
});

/** The asking harnesses to describe besides those the settings name. */
const HARNESSES_SCHEMA = z.array(z.string().min(1));

/** What both calls answer: the routing as the pack read it, or why it could not be read or changed. */
const ANSWER_SCHEMA = z.object({
  routing: z.custom<PeerRouting>((value) => typeof value === 'object' && value !== null).nullable(),
  reason: z.string().nullable(),
});

/** What both calls answer. */
export type RoutingAnswer = z.infer<typeof ANSWER_SCHEMA>;

/** Reads the peers, the asking harnesses and the uses through the pack's `peer.py routing`. */
export const peerRoutingRead = defineRpc({
  name: 'plugin-settings.peer.read',
  input: z.object({ harnesses: HARNESSES_SCHEMA }),
  output: ANSWER_SCHEMA,
});

/**
 * Applies changes through the pack's `peer.py set-routing`, which checks them
 * all and writes them together or not at all. Answers the routing after the
 * change, or the routing as it stands and why the change was refused.
 */
export const peerRoutingChange = defineRpc({
  name: 'plugin-settings.peer.change',
  input: z.object({ changes: z.array(CHANGE_SCHEMA).min(1), harnesses: HARNESSES_SCHEMA }),
  output: ANSWER_SCHEMA,
});
