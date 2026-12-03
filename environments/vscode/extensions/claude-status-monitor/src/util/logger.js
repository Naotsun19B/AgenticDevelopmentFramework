'use strict';

/** The single output channel for this extension.
 *
 * Everything that gets recorded goes through here for one reason: the hook
 * payload this extension receives carries `cwd`, `transcript_path` and the
 * assistant's own words, and none of that may end up in a log the user might
 * paste somewhere. Callers hand over short strings they have already reduced to
 * a classification; nothing in this module reaches back into a payload to read
 * more than it was given.
 */

const vscode = require('vscode');

const CHANNEL_NAME = 'Claude Status Monitor';

function timestamp() {
    return new Date().toTimeString().slice(0, 8);
}

function createLogger() {
    const channel = vscode.window.createOutputChannel(CHANNEL_NAME);

    return {
        /** A line worth keeping: activation, a state transition, a listener event. */
        info(message) {
            channel.appendLine(timestamp() + '  ' + message);
        },

        /** A failure. `error` is reduced to its message; stacks are noise here. */
        error(message, error) {
            const detail = error && error.message ? ': ' + error.message : '';
            channel.appendLine(timestamp() + '  ERROR ' + message + detail);
        },

        show() {
            channel.show(true);
        },

        dispose() {
            channel.dispose();
        },
    };
}

module.exports = { createLogger, CHANNEL_NAME };
