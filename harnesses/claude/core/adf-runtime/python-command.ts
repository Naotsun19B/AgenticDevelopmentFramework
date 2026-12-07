// The program that runs Python on this machine, for the hooks of Claude Code
// extensions that start a script. Ubuntu and macOS ship `python3` without a
// `python`, so the deploy decides which name runs Python and records it in
// <user data area>/dist/runtime.json as {"python": "<command>"}.
//
// The record is read on every call, not once per session, so a redeploy that
// changes the command is picked up by a session that is already running. When
// there is no usable record, the command is `python`, as it was before the
// deploy wrote one.
//
// The user data area is also found here, for the extensions that keep files
// in it. It is ADF_HOME when that is set, else `.adf` below the home folder.
//
// Each extension that needs this copies the file into its own
// `vendored-modules`; the engine scans the `$` calls made here as the calling
// hooks module's own.

import type { EngineInterface } from 'claude-code';

/** The command used when the deploy has recorded none, or the record cannot be used. */
export const DEFAULT_PYTHON_COMMAND = 'python';

/** The user data area below the home folder, when ADF_HOME does not move it. */
const USER_DATA_DIRECTORY = '.adf';

/** The file the deploy records the runtime it chose in, relative to the user data area. */
const RUNTIME_RECORD_PATH = 'dist/runtime.json';

/** A byte order mark at the start of a file, which JSON.parse rejects. */
const BYTE_ORDER_MARK = /^﻿/;

/**
 * The framework's user data area with forward slashes, or undefined when
 * neither ADF_HOME nor a home folder is known.
 */
export async function resolveUserDataDirectory($: EngineInterface): Promise<string | undefined> {
  const configured = await $.env.get('ADF_HOME');
  if (configured !== undefined && configured !== '') {
    return configured.replace(/\\/g, '/');
  }

  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'));

  return (home === undefined ? undefined : `${home.replace(/\\/g, '/')}/${USER_DATA_DIRECTORY}`);
}

/** The file the deploy records the runtime in, below a user data area given with forward slashes. */
export function runtimeRecordPath(userDataDirectory: string): string {
  return `${userDataDirectory}/${RUNTIME_RECORD_PATH}`;
}

/**
 * The command a runtime record names. A record that is not a JSON object, or
 * whose `python` is not a non-empty string, gives `python`.
 */
export function parsePythonCommand(recordText: string): string {
  let record: unknown;
  try {
    record = JSON.parse(recordText.replace(BYTE_ORDER_MARK, ''));
  } catch {
    return DEFAULT_PYTHON_COMMAND;
  }

  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return DEFAULT_PYTHON_COMMAND;
  }

  const recordedCommand = (record as { python?: unknown }).python;
  if (typeof recordedCommand !== 'string' || recordedCommand.trim() === '') {
    return DEFAULT_PYTHON_COMMAND;
  }

  return recordedCommand.trim();
}

/**
 * The program that runs Python, as the deploy recorded it. Pass the user data
 * area when the caller already knows it; otherwise it is looked up. Never
 * throws: a missing or unreadable record gives `python`.
 */
export async function readPythonCommand($: EngineInterface, userDataDirectory?: string): Promise<string> {
  try {
    const directory = userDataDirectory ?? (await resolveUserDataDirectory($));
    if (directory === undefined) {
      return DEFAULT_PYTHON_COMMAND;
    }

    return parsePythonCommand(await $.fs.read(runtimeRecordPath(directory)));
  } catch {
    return DEFAULT_PYTHON_COMMAND;
  }
}
