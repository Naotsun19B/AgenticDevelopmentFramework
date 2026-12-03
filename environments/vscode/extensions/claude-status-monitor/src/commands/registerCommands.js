'use strict';

const vscode = require('vscode');

const { CLAUDE_PROVIDER } = require('../vendored-modules/service-status/providers/index');

/** The page the "open status page" command opens. */
const STATUS_PAGE_URL = CLAUDE_PROVIDER.statusPageUrl;

/** Wire the four palette entries to the monitor.
 *
 * @param {import('vscode').ExtensionContext} context
 * @param {object} monitor the object extension.js built
 */
function registerCommands(context, monitor) {
    context.subscriptions.push(
        vscode.commands.registerCommand('claudeStatus.refresh', async () => {
            await monitor.refresh({ reason: 'command' });
        }),

        vscode.commands.registerCommand('claudeStatus.openStatusPage', async () => {
            await vscode.env.openExternal(vscode.Uri.parse(STATUS_PAGE_URL));
        }),

        vscode.commands.registerCommand('claudeStatus.enableLocalDetection', async () => {
            await monitor.enableLocalDetection({ announce: true });
        }),

        vscode.commands.registerCommand('claudeStatus.disableLocalDetection', async () => {
            await monitor.disableLocalDetection({ announce: true });
        })
    );
}

module.exports = { registerCommands };
