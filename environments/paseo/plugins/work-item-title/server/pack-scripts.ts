// Where the workflow pack's title script is reached from. This plugin never
// locates the pack itself: the launcher in the user data area knows where packs
// are installed, and runs a script of one by the pack's name.

import os from 'node:os';
import path from 'node:path';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(os.homedir(), '.adf');

/** The launcher that runs a script of an installed pack. */
export const LAUNCHER = path.join(USER_DATA_DIRECTORY, 'bin', 'adf_launch.py');

/** The pack whose skills name the work items. */
export const WORKFLOW_PACK = 'workflow';

/** The pack's script that decides the title, as the launcher addresses it. */
export const TITLE_SCRIPT = 'scripts/work_item_title.py';
