// Stops a running UE build through the unreal-toolbox pack's stop_build.py.
//
// The build's record and its stop request belong to the pack, so this plugin
// writes neither: it names the build by its start time and the script decides
// how to stop it. A build other sessions may be waiting on is asked to stop
// itself, so it releases its leases on the way out; any other build has its
// process tree ended and is recorded as cancelled.

import { execFile } from 'node:child_process';

import type { UnrealStopOutcome } from '../shared/contracts';
import { LAUNCHER, TOOLBOX_PACK } from './pack-scripts';
import { pythonCommand } from './vendored-modules/python-command/python-command';

/** The pack's script that stops a build, as the launcher addresses it. */
const STOP_SCRIPT = 'scripts/stop_build.py';

/** Who the stop request and the cancelled record name as the stopper. */
const STOPPER_NAME = 'paseo unreal-build';

/** How long the script gets; ending a process tree and waiting for it takes a few seconds. */
const STOP_TIMEOUT_MS = 30000;

/** Every outcome the script prints. */
const STOP_OUTCOMES: readonly UnrealStopOutcome[] = ['not-running', 'requested', 'ended', 'needs-force'];

/** The outcome in the script's output: the last line is `{"outcome": "..."}`. */
function outcomeOf(output: string): UnrealStopOutcome {
  const lastLine = output.trim().split(/\r?\n/).pop() ?? '';
  let outcome: unknown;
  try {
    outcome = (JSON.parse(lastLine) as { outcome?: unknown }).outcome;
  } catch {
    outcome = undefined;
  }

  const known = STOP_OUTCOMES.find((candidate) => candidate === outcome);
  if (known === undefined) {
    throw new Error(`The stop script printed no outcome: ${lastLine}`);
  }

  return known;
}

/**
 * Stops the build of `startedAt` in a project. A shared build is asked to stop
 * unless `isForced`; the caller offers a force stop when it has not ended in time.
 */
export function stopBuild(projectRoot: string, startedAt: string, isForced: boolean): Promise<UnrealStopOutcome> {
  const scriptArguments = [
    LAUNCHER,
    TOOLBOX_PACK,
    STOP_SCRIPT,
    '--started-at',
    startedAt,
    '--requested-by',
    STOPPER_NAME,
    ...(isForced ? ['--force'] : []),
  ];

  return new Promise((resolve, reject) => {
    execFile(
      pythonCommand(),
      scriptArguments,
      { cwd: projectRoot, timeout: STOP_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) {
          const reason = (stderr || error.message).trim();
          console.error(`[unreal-build] could not stop the build: ${reason}`);
          reject(new Error(`Could not stop the build: ${reason}`));
          return;
        }

        try {
          resolve(outcomeOf(stdout));
        } catch (parseError: unknown) {
          reject(parseError);
        }
      },
    );
  });
}
