'use strict';

/** Owns the one status bar entry and keeps it in step with the resolved view.
 *
 * The entry is created on activation and never hidden: an extension that only
 * appears when something is wrong cannot be trusted to be watching, because a
 * missing entry and a broken extension look identical.
 */

const vscode = require('vscode');

const { describe } = require('../vendored-modules/service-status/state/displayState');
const { formatElapsed } = require('../vendored-modules/service-status/ui/elapsedFormatter');
const { buildTooltipMarkdown } = require('../vendored-modules/service-status/ui/tooltipBuilder');
const { CLAUDE_PROVIDER } = require('../vendored-modules/service-status/providers/index');

/** The page the status bar entry stands for. */
const STATUS_PAGE_URL = CLAUDE_PROVIDER.statusPageUrl;

const ITEM_ID = 'claudeStatusMonitor.status';
const PRIORITY = 100;

/** The status bar text for a view: '$(warning) Claude: Partial Outage · 1h 12m'. */
function renderText(view, now) {
    const meta = describe(view.state);
    let text = meta.icon + ' Claude: ' + meta.label;
    if (meta.timed && view.elapsedFrom) {
        text += ' · ' + formatElapsed(now - view.elapsedFrom);
    }
    return text;
}

class StatusBarController {
    constructor() {
        this.item = vscode.window.createStatusBarItem(ITEM_ID, vscode.StatusBarAlignment.Right, PRIORITY);
        this.item.name = 'Claude Status';
        // One destination whatever the state: several incidents at once must not
        // change where a click lands.
        this.item.command = 'claudeStatus.openStatusPage';
        this.item.tooltip = new vscode.MarkdownString('**Claude Status**\n\nStarting...');
        this.item.text = '$(sync~spin) Claude: Checking';
        this.item.show();
    }

    render(view, now) {
        const at = typeof now === 'number' ? now : Date.now();
        const meta = describe(view.state);

        this.item.text = renderText(view, at);
        this.item.color = meta.color ? new vscode.ThemeColor(meta.color) : undefined;
        this.item.accessibilityInformation = { label: 'Claude status: ' + meta.label };

        const tooltip = new vscode.MarkdownString(buildTooltipMarkdown(view, at, CLAUDE_PROVIDER));
        tooltip.supportThemeIcons = true;
        this.item.tooltip = tooltip;
    }

    dispose() {
        this.item.dispose();
    }
}

module.exports = { StatusBarController, renderText, ITEM_ID, STATUS_PAGE_URL };
