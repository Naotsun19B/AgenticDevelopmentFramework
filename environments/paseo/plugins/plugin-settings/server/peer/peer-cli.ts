// Reads and changes the routing of the peer pack through its own peer.py. The
// settings file belongs to the pack, so this plugin never reads or writes it:
// `routing` prints it as JSON, and `set-routing` checks the changes and writes
// them together. The launcher in the user data area knows where packs are
// installed, and runs a script of one by the pack's name.

import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import type { PeerRouting, RoutingAnswer, RoutingChange } from '../../shared/peer-contracts';
import { pythonCommand } from '../vendored-modules/python-command/python-command';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(os.homedir(), '.adf');

/** The launcher that runs a script of an installed pack. */
const LAUNCHER = path.join(USER_DATA_DIRECTORY, 'bin', 'adf_launch.py');

/** The pack whose settings the tab edits. */
const PEER_PACK = 'peer';

/** The pack's script, as the launcher addresses it. */
const PEER_SCRIPT = 'scripts/peer.py';

/** How long one call gets; describing the peers looks each program up on the search path. */
const CALL_TIMEOUT_MS = 30000;

/** The most output one call may print. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** The prefix peer.py puts before the reason it prints on standard error. */
const ERROR_PREFIX = 'error: ';

/** The reason a failed call gives: peer.py's own lines without their prefix, else the process error. */
function reasonOf(standardError: string, fallback: string): string {
  const lines = standardError
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => (line.startsWith(ERROR_PREFIX) ? line.slice(ERROR_PREFIX.length) : line));
  return (lines.length > 0 ? lines.join(' ') : fallback);
}

/** Runs peer.py with arguments and an optional standard input; resolves with its output, rejects with its reason. */
function runPeerScript(scriptArguments: readonly string[], standardInput: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      pythonCommand(),
      [LAUNCHER, PEER_PACK, PEER_SCRIPT, ...scriptArguments],
      { timeout: CALL_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error !== null) {
          const reason = reasonOf(stderr, error.message);
          console.error(`[plugin-settings] peer.py ${scriptArguments.join(' ')} failed: ${reason}`);
          reject(new Error(reason));
          return;
        }

        resolve(stdout);
      },
    );
    child.stdin?.end(standardInput, 'utf8');
  });
}

/** The routing in peer.py's output; throws when the output is not the JSON object it prints. */
function routingOf(output: string): PeerRouting {
  const parsed: unknown = JSON.parse(output);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('peer.py printed something other than the routing');
  }

  return parsed as PeerRouting;
}

/** The message of anything thrown. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The arguments that make peer.py describe the given asking harnesses too. */
function harnessArguments(harnesses: readonly string[]): string[] {
  return harnesses.map((harness) => `--harness=${harness}`);
}

/** Reads the routing, with the given asking harnesses described too; answers why when it cannot be read. */
export async function readRouting(harnesses: readonly string[]): Promise<RoutingAnswer> {
  try {
    const output = await runPeerScript(['routing', ...harnessArguments(harnesses)], '');
    return { routing: routingOf(output), reason: null };
  } catch (error: unknown) {
    return { routing: null, reason: messageOf(error) };
  }
}

/**
 * Applies changes, all or none. Answers the routing after them, or, when they
 * were refused, the routing as it stands and why.
 */
export async function changeRouting(
  changes: readonly RoutingChange[],
  harnesses: readonly string[],
): Promise<RoutingAnswer> {
  try {
    const output = await runPeerScript(
      ['set-routing', ...harnessArguments(harnesses)],
      JSON.stringify({ changes }),
    );
    return { routing: routingOf(output), reason: null };
  } catch (error: unknown) {
    const current = await readRouting(harnesses);
    return { routing: current.routing, reason: messageOf(error) };
  }
}
