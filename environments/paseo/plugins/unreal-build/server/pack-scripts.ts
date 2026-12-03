// Where the scripts of the unreal-toolbox pack are reached from. This plugin
// never locates the pack itself: the launcher in the user data area knows where
// packs are installed, and runs a script of one by the pack's name.

import os from 'node:os';
import path from 'node:path';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(os.homedir(), '.adf');

/** The launcher that runs a script of an installed pack. */
export const LAUNCHER = path.join(USER_DATA_DIRECTORY, 'bin', 'adf_launch.py');

/** The pack whose scripts build, test and stop a UE project. */
export const TOOLBOX_PACK = 'unreal-toolbox';

/** The folder this plugin keeps its own state in. */
export const STATE_DIRECTORY = path.join(USER_DATA_DIRECTORY, 'state', 'paseo', 'unreal-build');
