// Reads and releases leases through the session-coordination pack's coord.py.
//
// The coordination state belongs to the pack: where it lives, how a key is made
// and how a lease is removed without taking away somebody else's new one are all
// decided there. This plugin only runs the pack's `overview` and `evict` and
// turns their JSON into the shapes the screen draws.

import { execFile } from 'node:child_process';
import os from 'node:os';

import type { RpcInput, RpcOutput } from '@getpaseo/plugin';

import {
  type LeaseKeyView,
  type LeasesSnapshot,
  type LeaseState,
  type LeaseView,
  type LiveSessionView,
  type PresentSessionView,
  RELEASE_OUTCOMES,
  type ReleaseOutcome,
  type sessionLeasesRelease,
} from '../../shared/leases-contracts';
import { COORD_SCRIPT, COORDINATION_PACK, LAUNCHER } from './pack-scripts';
import { pythonCommand } from '../vendored-modules/python-command/python-command';

/** How long one call to the coordinator gets; it reads or removes a handful of small files. */
const COORD_TIMEOUT_MS = 20000;

/** Who the pack's event log names as the remover. */
const REQUESTER_NAME = 'paseo plugin-settings';

/** The reason recorded when the person gives none. */
const DEFAULT_REASON = 'released by hand from Plugin Settings > Session Leases in Paseo';

/** Every lease state the pack prints. */
const LEASE_STATES: readonly LeaseState[] = ['held', 'expired', 'holder-gone'];

/** A JSON object as the pack printed it, before its fields are checked. */
type JsonObject = Record<string, unknown>;

/** The value as an object, or an empty one. */
function objectOf(value: unknown): JsonObject {
  return ((typeof value === 'object' && value !== null && !Array.isArray(value)) ? value as JsonObject : {});
}

/** The value as a list of objects, leaving out anything else. */
function objectsOf(value: unknown): JsonObject[] {
  return (Array.isArray(value) ? value.map(objectOf) : []);
}

/** The value as a string, or `fallback`. */
function textOf(value: unknown, fallback: string): string {
  return (typeof value === 'string' ? value : fallback);
}

/** The value as a string, or null. */
function textOrNull(value: unknown): string | null {
  return (typeof value === 'string' && value !== '' ? value : null);
}

/** The value as a finite number, or null. */
function numberOrNull(value: unknown): number | null {
  return (typeof value === 'number' && Number.isFinite(value) ? value : null);
}

/** The value as a boolean, or null. */
function booleanOrNull(value: unknown): boolean | null {
  return (typeof value === 'boolean' ? value : null);
}

/** One lease of the pack's overview. */
function leaseOf(lease: JsonObject): LeaseView {
  const state = LEASE_STATES.find((candidate) => candidate === lease.state) ?? 'held';
  return {
    resource: textOf(lease.resource, ''),
    holder: textOf(lease.holder, ''),
    holderName: textOrNull(lease.holder_name),
    isHolderSessionLive: lease.is_holder_session_live === true,
    purpose: textOf(lease.purpose, ''),
    acquiredAt: textOf(lease.acquired_at, ''),
    expiresAt: textOf(lease.expires_at, ''),
    remainingSeconds: numberOrNull(lease.remaining_seconds),
    pid: numberOrNull(lease.pid),
    isPidAlive: booleanOrNull(lease.is_pid_alive),
    state,
    isHolderLive: lease.is_holder_live === true,
    projectRoot: textOrNull(lease.project_root),
  };
}

/** One present session of the pack's overview. */
function presentSessionOf(presence: JsonObject): PresentSessionView {
  return {
    session: textOf(presence.session, ''),
    name: textOrNull(presence.name),
    isLive: presence.is_live === true,
    ageSeconds: numberOrNull(presence.age_seconds),
  };
}

/** One repository or shared resource of the pack's overview. */
function keyOf(keyEntry: JsonObject): LeaseKeyView {
  return {
    key: textOf(keyEntry.key, ''),
    kind: (keyEntry.kind === 'shared' ? 'shared' : 'repository'),
    path: textOrNull(keyEntry.path),
    pathSource: textOrNull(keyEntry.path_source),
    leases: objectsOf(keyEntry.leases).map(leaseOf),
    presentSessions: objectsOf(keyEntry.present_sessions).map(presentSessionOf),
  };
}

/** One live session of the pack's overview. */
function liveSessionOf(record: JsonObject): LiveSessionView {
  return {
    session: textOf(record.session, ''),
    name: textOrNull(record.name),
    status: textOrNull(record.status),
    cwd: textOrNull(record.cwd),
  };
}

/**
 * Runs coord.py with the arguments and resolves with its printed JSON.
 *
 * coord.py fails open: when coordination is unavailable it exits with 0 and
 * prints nothing on stdout, only the reason on stderr. An empty stdout is
 * therefore an error here, whatever the exit code. A non-zero exit code with
 * JSON on stdout is an answer (`evict` exits with 4 when it removed nothing).
 */
function runCoord(coordArguments: readonly string[]): Promise<JsonObject> {
  const scriptArguments = [LAUNCHER, COORDINATION_PACK, COORD_SCRIPT, ...coordArguments];

  return new Promise((resolve, reject) => {
    execFile(
      pythonCommand(),
      scriptArguments,
      { cwd: os.homedir(), timeout: COORD_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        let printed: unknown;
        try {
          printed = (stdout.trim() === '' ? undefined : JSON.parse(stdout));
        } catch {
          printed = undefined;
        }

        if (typeof printed === 'object' && printed !== null) {
          resolve(objectOf(printed));
          return;
        }

        const reason = (stderr.trim() || error?.message || 'coord.py printed nothing').trim();
        console.error(`[plugin-settings] coord.py ${coordArguments[0]} gave no answer: ${reason}`);
        reject(new Error(`The session-coordination pack gave no answer: ${reason}`));
      },
    );
  });
}

/** Reads every lease and present session under the state root, and the live sessions. */
export async function readOverview(): Promise<LeasesSnapshot> {
  const overview = await runCoord(['overview']);
  return {
    stateRoot: textOf(overview.state_root, ''),
    generatedAt: textOf(overview.generated_at, ''),
    keys: objectsOf(overview.keys).map(keyOf),
    idleKeyCount: numberOrNull(overview.idle_key_count) ?? 0,
    sessions: objectsOf(overview.sessions).map(liveSessionOf),
  };
}

/** Releases one lease whoever holds it, if it is still the one the person saw. */
export async function releaseLease(
  input: RpcInput<typeof sessionLeasesRelease>,
): Promise<RpcOutput<typeof sessionLeasesRelease>> {
  const reason = input.reason.trim();

  // Each value is joined to its option, so a value that starts with '-' is never read as an option.
  const printed = await runCoord([
    'evict',
    input.resource,
    `--key=${input.key}`,
    `--holder=${input.holder}`,
    `--acquired-at=${input.acquiredAt}`,
    `--reason=${(reason === '' ? DEFAULT_REASON : reason)}`,
    `--requested-by=${REQUESTER_NAME}`,
  ]);

  const outcome: ReleaseOutcome = RELEASE_OUTCOMES.find((candidate) => candidate === printed.outcome) ?? 'failed';
  const lease = objectOf(printed.lease);
  return {
    outcome,
    wasHolderLive: booleanOrNull(printed.was_holder_live),
    currentHolder: (outcome === 'changed' ? textOrNull(lease.holder) : null),
    error: textOf(printed.error, ''),
  };
}
