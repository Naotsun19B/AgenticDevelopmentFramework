// Reads and writes `config/workflow-routing.json` in the framework's user data
// area, on the daemon. The file is the user's: keys this module does not know
// are kept as they are when it rewrites the steps.

import { mkdirSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { routingOf, routingProblem, type WorkflowRouting } from './routing';

/** The settings file within the user data area. */
const ROUTING_RELATIVE_PATH = join('config', 'workflow-routing.json');

/** How often `watchRouting` checks the file for a change made in Plugin Settings or by hand. */
const ROUTING_CHECK_INTERVAL_MS = 2 * 1000;

/** The framework's user data area: `ADF_HOME`, else `.adf` in the home folder. */
function adfHome(): string {
  const configured = process.env.ADF_HOME;
  return (configured !== undefined && configured !== '' ? configured : join(homedir(), '.adf'));
}

/** Where the routing file lives. */
export function routingPath(): string {
  return join(adfHome(), ROUTING_RELATIVE_PATH);
}

/** The file's whole content as an object; empty when it is missing. Throws when it exists but is not a JSON object. */
function readDocument(): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(routingPath(), 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }

    throw error;
  }

  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${routingPath()} is not a JSON object.`);
  }

  return parsed as Record<string, unknown>;
}

/** The person's routing; empty when the file is missing. Throws when the file cannot be read as JSON. */
export function readRouting(): WorkflowRouting {
  return routingOf(readDocument());
}

/**
 * Calls `listener` whenever the file changes, appears or goes away, until the
 * returned function is called. The file's state is polled rather than watched for
 * events: a write renames a new file into place, which ends an event watch on the
 * old one, and the file may not exist yet.
 */
export function watchRouting(listener: () => void): () => void {
  const path = routingPath();
  const onChange = (): void => listener();
  watchFile(path, { interval: ROUTING_CHECK_INTERVAL_MS, persistent: false }, onChange);
  return () => unwatchFile(path, onChange);
}

/**
 * Replaces the steps in the file, keeping its other keys, through a temporary
 * file renamed into place so a reader never sees half a file. Throws when the
 * routing is invalid, when the existing file is not JSON (it is not overwritten),
 * or when the write fails.
 */
export function writeRouting(routing: Readonly<WorkflowRouting>): WorkflowRouting {
  const problem = routingProblem(routing);
  if (problem !== null) {
    throw new Error(problem);
  }

  const path = routingPath();
  const document = { ...readDocument(), steps: routing.steps };
  const temporaryPath = `${path}.${process.pid}.tmp`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  renameSync(temporaryPath, path);
  return routingOf(document);
}
