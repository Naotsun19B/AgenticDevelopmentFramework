'use strict';

/** The program that runs Python on this machine.
 *
 * Ubuntu and macOS ship `python3` without a `python`, so the deploy decides which
 * name runs Python and records it in <user data area>/dist/runtime.json as
 * {"python": "<command>"}. Every extension that starts a pack script through the
 * launcher takes the command from here.
 *
 * The record is read on every call, not once per window, so a redeploy that
 * changes the command is picked up without reloading VS Code. When there is no
 * usable record, the command is `python`, as it was before the deploy wrote one.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// The command used when the deploy has recorded none, or the record cannot be used.
const DEFAULT_PYTHON_COMMAND = 'python';

/** The framework's user data area: ADF_HOME when it is set, else ~/.adf. */
function userDataDirectory() {
    return process.env.ADF_HOME || path.join(os.homedir(), '.adf');
}

/** The file the deploy records the runtime it chose in, below a user data area. */
function runtimeRecordPath(dataDirectory = userDataDirectory()) {
    return path.join(dataDirectory, 'dist', 'runtime.json');
}

/** The program that runs Python, as the deploy recorded it below dataDirectory.
 *
 * A record that is missing, unreadable, not a JSON object, or whose `python` is
 * not a non-empty string gives `python`.
 */
function pythonCommand(dataDirectory = userDataDirectory()) {
    let record;
    try {
        // A byte order mark is dropped, since JSON.parse rejects it.
        const recordText = fs.readFileSync(runtimeRecordPath(dataDirectory), 'utf8').replace(/^﻿/, '');
        record = JSON.parse(recordText);
    } catch (error) {
        return DEFAULT_PYTHON_COMMAND;
    }

    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
        return DEFAULT_PYTHON_COMMAND;
    }

    const recordedCommand = record.python;
    if (typeof recordedCommand !== 'string' || recordedCommand.trim() === '') {
        return DEFAULT_PYTHON_COMMAND;
    }

    return recordedCommand.trim();
}

module.exports = { DEFAULT_PYTHON_COMMAND, pythonCommand, runtimeRecordPath, userDataDirectory };
