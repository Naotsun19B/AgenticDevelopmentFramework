'use strict';

/** Claude Status Monitor - entry point and wiring.
 *
 * Two independent inputs feed one status bar entry:
 *
 *   status.claude.com  -> polled on a timer, the authority on everything
 *   Claude Code hooks  -> pushed over loopback, an early warning only
 *
 * Everything else in this file is scheduling: when to poll, when to redraw, and
 * what to do when a setting changes underneath it.
 */

const vscode = require('vscode');

const { StatusClient } = require('./vendored-modules/service-status/status/statusClient');
const { evaluate } = require('./vendored-modules/service-status/status/officialState');
const { CLAUDE_PROVIDER } = require('./vendored-modules/service-status/providers/index');
const { LocalHealthTracker, emptySnapshot } = require('./vendored-modules/service-status/local/localHealthTracker');
const { HookServer } = require('./vendored-modules/service-status/local/hookServer');
const hookInstaller = require('./vendored-modules/service-status/local/hookInstaller');
const { StateCoordinator } = require('./vendored-modules/service-status/state/stateCoordinator');
const { isTrouble } = require('./vendored-modules/service-status/state/displayState');
const { StatusBarController } = require('./ui/statusBarController');
const { registerCommands } = require('./commands/registerCommands');
const { createLogger } = require('./util/logger');
const { Repeater } = require('./vendored-modules/service-status/util/timers');

// The bar shows minutes, so anything finer than this would redraw for nothing.
const RENDER_INTERVAL_MS = 30 * 1000;
const PROMPTED_KEY = 'claudeStatus.promptedForHooks';

class Monitor {
    constructor(context) {
        this.context = context;
        this.logger = createLogger();
        this.config = readConfig();

        const version = (context.extension && context.extension.packageJSON && context.extension.packageJSON.version) || '0.0.0';
        this.version = version;

        this.client = new StatusClient({ feed: CLAUDE_PROVIDER.feed, userAgent: 'claude-status-monitor-vscode/' + version });
        this.coordinator = new StateCoordinator({ logger: this.logger });
        this.bar = new StatusBarController();

        this.tracker = new LocalHealthTracker({
            ttlMinutes: this.config.ttlMinutes,
            logger: this.logger,
            // A 529 has to reach the bar at once; waiting for the next redraw
            // would put up to half a minute between the failure and the warning.
            onChange: () => this.render(),
        });

        this.hookServer = new HookServer({
            port: this.config.port,
            version,
            tracker: this.tracker,
            logger: this.logger,
            onChange: () => this.render(),
        });

        this.hookInfo = hookInstaller.inspect();

        this.pollTimer = new Repeater(() => { this.refresh({ reason: 'timer' }); });
        this.renderTimer = new Repeater(() => { this.render(); });
    }

    async start() {
        this.logger.info('activated, version ' + this.version);
        this.render();

        if (this.config.localEnabled) {
            await this.hookServer.start();
        }

        this.renderTimer.setPeriod(RENDER_INTERVAL_MS);
        await this.refresh({ reason: 'startup' });
        await this.maybePromptForHooks();
    }

    /** Read the page once, then redraw and re-arm the poll timer. */
    async refresh(options) {
        const result = await this.client.refresh();
        if (!result.ok) {
            this.logger.error('status fetch failed (' + this.client.consecutiveFailures + ' in a row)', { message: result.error });
        }
        this.hookInfo = hookInstaller.inspect();
        this.render();
        if (options && options.reason === 'command' && !result.ok) {
            vscode.window.showWarningMessage('Claude Status: could not read status.claude.com (' + result.error + ').');
        }
    }

    /** Which local reading applies: our own, the owner window's, or none. */
    localSnapshot(now) {
        if (!this.config.localEnabled) {
            return emptySnapshot(now);
        }
        if (this.hookServer.status === 'owner') {
            return this.tracker.getSnapshot(now);
        }
        if (this.hookServer.status === 'secondary' && this.hookServer.remoteSnapshot) {
            return this.hookServer.remoteSnapshot;
        }
        return emptySnapshot(now);
    }

    render() {
        const now = Date.now();
        const official = this.client.lastSummary ? evaluate(this.client.lastSummary, CLAUDE_PROVIDER) : null;

        const view = this.coordinator.resolve({
            official,
            client: this.client,
            local: this.localSnapshot(now),
            detection: {
                enabled: this.config.localEnabled,
                listener: this.hookServer.status,
                hookInstalled: this.hookInfo.installed && this.hookMatchesPort(),
                hookReason: this.hookInfo.reason,
                port: this.config.port,
            },
        });

        this.bar.render(view, now);
        // An incident is worth watching more closely, and so is a local 529 -
        // the sooner the official record appears, the sooner the bar can stop
        // guessing.
        const period = isTrouble(view.state) ? this.config.incidentPollInterval : this.config.pollInterval;
        this.pollTimer.setPeriod(period * 1000);
    }

    /** A hook left over from a previous port is not a working hook. */
    hookMatchesPort() {
        return this.hookInfo.installedPorts.length > 0
            && this.hookInfo.installedPorts.every((port) => port === this.config.port);
    }

    /** Offer to add the hooks, once per machine and never again. */
    async maybePromptForHooks() {
        if (!this.config.localEnabled || this.context.globalState.get(PROMPTED_KEY)) {
            return;
        }
        if (this.hookInfo.installed || !this.hookInfo.writable) {
            await this.context.globalState.update(PROMPTED_KEY, true);
            return;
        }
        // Recorded before the prompt is shown, so a second window opening at the
        // same time does not ask the same question again.
        await this.context.globalState.update(PROMPTED_KEY, true);

        const choice = await vscode.window.showInformationMessage(
            'Enable local Claude Code 529 detection? This adds three hooks to your Claude Code settings and keeps existing ones.',
            'Enable',
            'Not Now'
        );
        if (choice === 'Enable') {
            await this.enableLocalDetection({ announce: true });
        }
    }

    async enableLocalDetection(options) {
        const announce = Boolean(options && options.announce);
        const result = hookInstaller.install(this.config.port);
        this.hookInfo = hookInstaller.inspect();

        if (!result.ok) {
            this.logger.error('hook install failed', { message: result.reason });
            vscode.window.showWarningMessage('Claude Status: could not update ' + result.path + ' - ' + result.reason + '.');
        } else {
            this.logger.info('hook install: ' + (result.changed ? 'written' : 'already present') + ' (' + result.path + ')');
            if (announce) {
                vscode.window.showInformationMessage(
                    result.changed
                        ? 'Claude Status: local 529 detection enabled. Restart any running Claude Code session to pick the hooks up.'
                        : 'Claude Status: local 529 detection was already enabled.'
                );
            }
        }

        if (!this.config.localEnabled) {
            await vscode.workspace.getConfiguration('claudeStatus').update('localDetection.enabled', true, vscode.ConfigurationTarget.Global);
        } else if (this.hookServer.status === 'stopped') {
            await this.hookServer.start();
        }
        this.render();
    }

    async disableLocalDetection(options) {
        const announce = Boolean(options && options.announce);
        const result = hookInstaller.uninstall();
        this.hookInfo = hookInstaller.inspect();

        if (!result.ok) {
            this.logger.error('hook removal failed', { message: result.reason });
            vscode.window.showWarningMessage('Claude Status: could not update ' + result.path + ' - ' + result.reason + '.');
        } else {
            this.logger.info('hook removal: ' + (result.changed ? 'written' : 'nothing to remove'));
            if (announce) {
                vscode.window.showInformationMessage(
                    result.changed
                        ? 'Claude Status: local 529 detection disabled. Other Claude Code hooks were left untouched.'
                        : 'Claude Status: no hooks from this extension were present.'
                );
            }
        }
        this.render();
    }

    /** Apply a settings change without a reload. */
    async onConfigurationChanged() {
        const previous = this.config;
        this.config = readConfig();

        this.tracker.setTtlMinutes(this.config.ttlMinutes);

        if (this.config.localEnabled !== previous.localEnabled) {
            if (this.config.localEnabled) {
                await this.hookServer.start();
            } else {
                await this.hookServer.stop();
            }
        } else if (this.config.localEnabled && this.config.port !== previous.port) {
            await this.hookServer.setPort(this.config.port);
        }

        this.hookInfo = hookInstaller.inspect();
        this.render();
    }

    dispose() {
        this.pollTimer.dispose();
        this.renderTimer.dispose();
        this.hookServer.dispose();
        this.tracker.dispose();
        this.bar.dispose();
        this.logger.dispose();
    }
}

function readConfig() {
    const settings = vscode.workspace.getConfiguration('claudeStatus');
    return {
        pollInterval: Math.max(15, Number(settings.get('pollInterval', 60)) || 60),
        incidentPollInterval: Math.max(10, Number(settings.get('incidentPollInterval', 30)) || 30),
        localEnabled: settings.get('localDetection.enabled', true) !== false,
        port: Math.min(65535, Math.max(1024, Number(settings.get('localDetection.port', 47821)) || 47821)),
        ttlMinutes: Math.max(1, Number(settings.get('localDetection.failureTtlMinutes', 15)) || 15),
    };
}

let monitor;

function activate(context) {
    monitor = new Monitor(context);
    context.subscriptions.push({ dispose: () => monitor && monitor.dispose() });

    registerCommands(context, monitor);

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('claudeStatus')) {
                monitor.onConfigurationChanged();
            }
        })
    );

    monitor.start();
}

function deactivate() {
    if (monitor) {
        monitor.dispose();
        monitor = undefined;
    }
}

module.exports = { activate, deactivate, Monitor, readConfig };
