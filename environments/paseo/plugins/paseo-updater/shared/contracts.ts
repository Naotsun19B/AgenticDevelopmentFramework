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

/** An AI that can prepare an update. */
const UPDATE_PROVIDER = z.object({
  // The shared ID of its command line tool, such as `codex`, whichever integration runs it.
  id: z.string(),
  label: z.string(),
});

export type UpdateProvider = z.output<typeof UPDATE_PROVIDER>;

export const UPDATE_STATUS = z.object({
  // Whether this daemon can run a checked update at all: Windows, and a repository is configured.
  isAvailable: z.boolean(),
  // The daemon's computer. Only the app on the same computer may hand its update over.
  deviceName: z.string(),
  // The running or last update, or null when there is none to show.
  state: UPDATE_STATE.nullable(),
  // A newer version that can be updated to and that the person has not put off, or null.
  offer: VERSION.nullable(),
  // The AIs to choose from and the ID of the chosen one, filled in only while there is an offer.
  providers: z.array(UPDATE_PROVIDER),
  provider: z.string().nullable(),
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

/** Remembers which AI prepares updates. */
export const chooseProvider = defineRpc({
  name: 'paseo-updater.choose-provider',
  input: z.object({ provider: z.string().min(1) }),
  output: UPDATE_STATUS,
});

/** Hides the offer of one version. A later version is offered again. */
export const dismissOffer = defineRpc({
  name: 'paseo-updater.dismiss-offer',
  input: z.object({ version: VERSION }),
  output: UPDATE_STATUS,
});

/** Stops an update that has not begun to replace Paseo, or clears a finished one. */
export const cancelUpdate = defineRpc({
  name: 'paseo-updater.cancel',
  input: z.object({}),
  output: UPDATE_STATUS,
});
