// What the app and the daemon tell each other about a checked update. The phases are also written
// by environments/paseo/updater, which runs the update outside Paseo.

import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** A released version, such as 0.23.3 or 0.24.0-nightly.1. It becomes part of paths and branch names. */
export const VERSION = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/);

export const PHASE = z.enum(['preparing', 'waiting', 'switching', 'done', 'failed', 'cancelled']);

/** How far an update has come. */
export type Phase = z.output<typeof PHASE>;

/** The state file. Keys this version does not know are kept out of the reply. */
export const UPDATE_STATE = z.object({
  phase: PHASE,
  version: VERSION,
  // The chat that prepares the update and is told the result.
  agentId: z.string().nullable().default(null),
  // Why the update stopped, for the person to read.
  message: z.string().default(''),
  // When the state was last written. The switch script renews it while it waits.
  updatedAt: z.string(),
});

export type UpdateState = z.output<typeof UPDATE_STATE>;

export const UPDATE_STATUS = z.object({
  // Whether this daemon can run a checked update at all: Windows, and a repository is configured.
  isAvailable: z.boolean(),
  // The daemon's computer. Only the app on the same computer may hand its update over.
  deviceName: z.string(),
  // The running or last update, or null when there is none to show.
  state: UPDATE_STATE.nullable(),
  // Whether the update claims to be waiting or switching but its script has stopped renewing the state.
  isStalled: z.boolean(),
});

export type UpdateStatus = z.output<typeof UPDATE_STATUS>;

export const readUpdate = defineRpc({
  name: 'paseo-updater.read',
  input: z.object({}),
  output: UPDATE_STATUS,
});

/** Starts the preparation in a new chat, or returns the update that is already under way. */
export const startUpdate = defineRpc({
  name: 'paseo-updater.start',
  input: z.object({ version: VERSION }),
  output: UPDATE_STATUS,
});

/** Stops an update that has not begun to replace Paseo, or clears a finished one. */
export const cancelUpdate = defineRpc({
  name: 'paseo-updater.cancel',
  input: z.object({}),
  output: UPDATE_STATUS,
});
