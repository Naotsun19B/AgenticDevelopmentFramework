import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/**
 * How a lease stands.
 *
 * `expired` is past its expiry time; `holder-gone` is inside it, but the process
 * the lease names has ended. Every other lease is `held`, including one that
 * names no process, whose holder is taken to be working until the expiry.
 */
export type LeaseState = 'held' | 'expired' | 'holder-gone';

/** What a key of the coordination state stands for. */
export type LeaseKeyKind = 'repository' | 'shared';

/** One lease, as the pack's `overview` describes it. */
export interface LeaseView {
  /** The resource the lease is for, such as `build`, `index`, `editor` or `engine-build`. */
  resource: string;

  /** The identity of the session holding it. */
  holder: string;

  /** The name the holder can be messaged by; null when no live session record names it. */
  holderName: string | null;

  /** Whether a live agent session has the holder's identity. */
  isHolderSessionLive: boolean;

  /** What the holder said it holds the lease for; '' when it said nothing. */
  purpose: string;

  /** When the lease was taken, as the pack wrote it; with the holder, identifies the lease. */
  acquiredAt: string;

  /** When the lease runs out unless renewed; '' when unreadable. */
  expiresAt: string;

  /** Seconds left until the expiry when the list was read, negative once past; null when unreadable. */
  remainingSeconds: number | null;

  /** The process the lease names; null when it names none. */
  pid: number | null;

  /** Whether that process is still running; null when the lease names none. */
  isPidAlive: boolean | null;

  /** How the lease stands. */
  state: LeaseState;

  /** True while the holder may still be working: inside the lifetime and its process, if any, running. */
  isHolderLive: boolean;

  /** Where the holder works, for a lease that recorded it; null otherwise. */
  projectRoot: string | null;
}

/** A session present under one key: it coordinated there recently. */
export interface PresentSessionView {
  /** The session's identity. */
  session: string;

  /** The name the session can be messaged by; null when no live session record names it. */
  name: string | null;

  /** Whether a live agent session has this identity. */
  isLive: boolean;

  /** Seconds since the session last coordinated there. */
  ageSeconds: number | null;
}

/** One repository or shared resource with a lease or a present session. */
export interface LeaseKeyView {
  /** The key's directory name in the state root; names the key to the release RPC. */
  key: string;

  /** Whether the key stands for a repository or a shared resource. */
  kind: LeaseKeyKind;

  /** The repository's top level or the shared resource's path, normalized; null when no record names it. */
  path: string | null;

  /** Which record named the path (`presence`, `lease` or `session-cwd`); null when none did. */
  pathSource: string | null;

  /** The leases under the key. */
  leases: LeaseView[];

  /** The sessions present under the key. */
  presentSessions: PresentSessionView[];
}

/** A live agent session, from the records the agents keep. */
export interface LiveSessionView {
  /** The session's identity. */
  session: string;

  /** The name the session can be messaged by; null when it has none. */
  name: string | null;

  /** What the agent says the session is doing, such as `busy` or `idle`; null when unknown. */
  status: string | null;

  /** The directory the session works in; null when unknown. */
  cwd: string | null;
}

/** Everything the screen shows, read in one go. */
export interface LeasesSnapshot {
  /** The directory the coordination state lives in. */
  stateRoot: string;

  /** When the pack read the state. */
  generatedAt: string;

  /** Repositories first, then shared resources. */
  keys: LeaseKeyView[];

  /** Keys with neither leases nor present sessions, left out of `keys`. */
  idleKeyCount: number;

  /** The live agent sessions. */
  sessions: LiveSessionView[];
}

/** Every outcome of a release by hand. */
export const RELEASE_OUTCOMES = ['released', 'absent', 'changed', 'busy', 'failed'] as const;

/** How a release by hand ended. */
export type ReleaseOutcome = typeof RELEASE_OUTCOMES[number];

/** Reads every lease and present session under the state root, and the live sessions. */
export const sessionLeasesOverview = defineRpc({
  name: 'plugin-settings.leases.overview',
  input: z.object({}),
  output: z.custom<LeasesSnapshot>((value) => typeof value === 'object' && value !== null),
});

/** Releases one lease whoever holds it, if it is still the one the person saw. */
export const sessionLeasesRelease = defineRpc({
  name: 'plugin-settings.leases.release',
  input: z.object({
    // The key directory the lease is under, as the overview named it.
    key: z.string().min(1),

    // The resource the lease is for.
    resource: z.string().min(1),

    // The holder the person saw.
    holder: z.string(),

    // The acquisition time the person saw.
    acquiredAt: z.string(),

    // Why the person releases it; recorded in the pack's event log.
    reason: z.string(),
  }),
  output: z.object({
    // How the release ended.
    outcome: z.enum(RELEASE_OUTCOMES),

    // Whether the holder was still live at the moment of removal; null unless released.
    wasHolderLive: z.boolean().nullable(),

    // The holder of the lease that is there now, when a different lease took its place; null otherwise.
    currentHolder: z.string().nullable(),

    // Why the lease could not be removed, when the pack said; '' otherwise.
    error: z.string(),
  }),
});
