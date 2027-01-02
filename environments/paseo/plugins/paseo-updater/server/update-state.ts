// The files an update is tracked in, below `state/paseo/paseo-updater` in the framework's user data
// area, and the settings that say which checkout prepares it. The switch script writes the same
// state file, so both sides replace it in one step.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { type Phase, UPDATE_STATE, type UpdateState } from '../shared/contracts';
import { userDataDirectory } from './vendored-modules/python-command/python-command';

/** How long the state may go without being renewed before its script counts as stopped. */
const STALL_LIMIT_MS = 5 * 60 * 1000;

/** The longest switch: stopping, copying the home folder, installing and checking every plugin. */
const SWITCH_LIMIT_MS = 45 * 60 * 1000;

/** What the settings file holds. */
export interface UpdaterSettings {
  /** The framework checkout that updates are prepared from. */
  repository: string;

  /** Whether to record a start without creating a chat, as the check of the notice does. */
  isRehearsal: boolean;
}

function stateDirectory(): string {
  return join(userDataDirectory(), 'state', 'paseo', 'paseo-updater');
}

/** The JSON object in a file, or null when the file is missing. Throws when it holds something else. */
function readObject(path: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }

  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object.`);
  }

  return parsed as Record<string, unknown>;
}

function writeObject(path: string, value: object): void {
  mkdirSync(stateDirectory(), { recursive: true });
  const pendingPath = `${path}.${process.pid}.pending`;
  writeFileSync(pendingPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(pendingPath, path);
}

/** The settings, or null when the person has not set the updater up. */
export function readSettings(): UpdaterSettings | null {
  const document = readObject(join(userDataDirectory(), 'config', 'paseo-updater.json'));
  const repository = document?.repository;
  if (typeof repository !== 'string' || !isAbsolute(repository)) {
    return null;
  }

  return { repository, isRehearsal: document?.isRehearsal === true };
}

/** The tracked update, or null when there is none. */
export function readState(): UpdateState | null {
  const document = readObject(join(stateDirectory(), 'state.json'));
  return (document === null || document.phase === 'idle' ? null : UPDATE_STATE.parse(document));
}

export function writeState(state: Omit<UpdateState, 'updatedAt'>): void {
  writeObject(join(stateDirectory(), 'state.json'), { ...state, updatedAt: new Date().toISOString() });
}

/** Forgets a finished update. */
export function clearState(): void {
  writeObject(join(stateDirectory(), 'state.json'), { phase: 'idle' });
}

/** Asks the waiting switch script to stop. The script answers by writing the cancelled phase. */
export function requestCancel(): void {
  writeObject(join(stateDirectory(), 'cancel.json'), { requestedAt: new Date().toISOString() });
}

/** Whether a phase that a script should be working on has gone without a sign of it. */
export function isStalled(state: Readonly<UpdateState> | null, now: number = Date.now()): boolean {
  const limits: Partial<Record<Phase, number>> = { waiting: STALL_LIMIT_MS, switching: SWITCH_LIMIT_MS };
  const limit = (state === null ? undefined : limits[state.phase]);
  return state !== null && limit !== undefined && now - Date.parse(state.updatedAt) > limit;
}
