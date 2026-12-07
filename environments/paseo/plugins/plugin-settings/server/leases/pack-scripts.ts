// Where the session-coordination pack's coordinator is reached from. This plugin
// never locates the pack itself: the launcher in the user data area knows where
// packs are installed, runs a script of one by the pack's name, and passes it
// what it needs to know about the installed agents (where their live session
// records are, which names the holders by).

import os from 'node:os';
import path from 'node:path';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(os.homedir(), '.adf');

/** The launcher that runs a script of an installed pack. */
export const LAUNCHER = path.join(USER_DATA_DIRECTORY, 'bin', 'adf_launch.py');

/** The pack that keeps the leases. */
export const COORDINATION_PACK = 'session-coordination';

/** The pack's coordinator, as the launcher addresses it. */
export const COORD_SCRIPT = 'scripts/coord.py';
