// The program that runs Python on this machine. Ubuntu and macOS ship `python3`
// without a `python`, so the deploy decides which name runs Python and records it
// in <user data area>/dist/runtime.json as {"python": "<command>"}. Every plugin
// that starts a pack script through the launcher takes the command from here.
//
// The record is read on every call, not once per process, so a redeploy that
// changes the command is picked up without restarting the daemon. When there is no
// usable record, the command is `python`, as it was before the deploy wrote one.

import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The command used when the deploy has recorded none, or the record cannot be used. */
export const DEFAULT_PYTHON_COMMAND = 'python';

/** The framework's user data area: ADF_HOME when it is set, else ~/.adf. */
export function userDataDirectory(): string {
  return process.env.ADF_HOME || path.join(os.homedir(), '.adf');
}

/** The file the deploy records the runtime it chose in, below a user data area. */
export function runtimeRecordPath(dataDirectory: string = userDataDirectory()): string {
  return path.join(dataDirectory, 'dist', 'runtime.json');
}

/**
 * The program that runs Python, as the deploy recorded it below `dataDirectory`.
 * A record that is missing, unreadable, not a JSON object, or whose `python` is not
 * a non-empty string gives `python`.
 */
export function pythonCommand(dataDirectory: string = userDataDirectory()): string {
  let record: unknown;
  try {
    // A byte order mark is dropped, since JSON.parse rejects it.
    const recordText = readFileSync(runtimeRecordPath(dataDirectory), 'utf8').replace(/^﻿/, '');
    record = JSON.parse(recordText);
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
