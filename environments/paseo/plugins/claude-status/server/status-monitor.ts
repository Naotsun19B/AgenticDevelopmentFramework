// Runs the claude-status-monitor VS Code extension's monitor in the daemon: the
// status.claude.com poll, and the loopback listener Claude Code's hook posts 529s
// to. The extension's own modules are vendored in unchanged, so the listener
// speaks the same protocol: whichever of the daemon and the VS Code windows binds
// port 47821 first owns it, and the others read its state over /v1/state.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { type ClaudeStatusView, claudeStatusWatch } from '../shared/contracts';
import * as hookInstaller from './vendored-modules/service-status/local/hookInstaller.js';
import { HookServer } from './vendored-modules/service-status/local/hookServer.js';
import { LocalHealthTracker, emptySnapshot } from './vendored-modules/service-status/local/localHealthTracker.js';
import { StateCoordinator } from './vendored-modules/service-status/state/stateCoordinator.js';
import { describe, isTrouble } from './vendored-modules/service-status/state/displayState.js';
import { evaluate } from './vendored-modules/service-status/status/officialState.js';
import { StatusClient } from './vendored-modules/service-status/status/statusClient.js';
import { formatElapsed } from './vendored-modules/service-status/ui/elapsedFormatter.js';
import { buildTooltipMarkdown } from './vendored-modules/service-status/ui/tooltipBuilder.js';
import { Repeater } from './vendored-modules/service-status/util/timers.js';

/** The loopback port Claude Code's hook posts to; the extension's default. */
const HOOK_PORT = 47821;

/** How long a session's 529 stays counted without a success or an end; the extension's default. */
const FAILURE_TTL_MINUTES = 15;

/** Seconds between status page reads while nothing is wrong, and while something is. */
const POLL_INTERVAL_SECONDS = 60;
const INCIDENT_POLL_INTERVAL_SECONDS = 30;

/** How often the view is rebuilt, so the elapsed minutes move. */
const RENDER_INTERVAL_MS = 30 * 1000;

/** The version the listener reports on /health and the status page request names. */
const MONITOR_VERSION = 'paseo-0.1.0';

/** A logger shaped like the extension's, writing to the plugin's log. */
const LOGGER = {
  info: (message: string): void => console.log(`[claude-status] ${message}`),
  error: (message: string, detail?: unknown): void => console.error(`[claude-status] ${message}`, detail ?? ''),
};

/**
 * Starts the monitor and serves its view. The listener starts at once, since a
 * 529 can arrive with no client open; the status page is read only while a client
 * is subscribed. Answers the cleanup that stops both.
 */
export function startStatusMonitor(server: PluginServerContext): () => void {
  // The push function of each subscribed client.
  const subscribers = new Set<(event: ClaudeStatusView) => Promise<void>>();

  // The last view sent, to send again only on a change.
  let lastView: ClaudeStatusView = { state: 'checking', label: 'Claude: Checking', markdown: '**Claude Status**\n\nStarting...' };

  const client = new StatusClient({ userAgent: `claude-status-monitor-${MONITOR_VERSION}` });
  const coordinator = new StateCoordinator({ logger: LOGGER });

  // Whether Claude Code's settings hold the hook, read again on every status page read.
  let hookInfo = hookInstaller.inspect();

  const render = (): void => {
    const now = Date.now();
    const official = (client.lastSummary ? evaluate(client.lastSummary) : null);
    const local = (
      hookServer.status === 'owner' ?
      tracker.getSnapshot(now) :
      (hookServer.status === 'secondary' && hookServer.remoteSnapshot ? hookServer.remoteSnapshot : emptySnapshot(now))
    );
    const isHookOnPort = (
      hookInfo.installedPorts.length > 0 &&
      hookInfo.installedPorts.every((port: number) => port === HOOK_PORT)
    );
    const view = coordinator.resolve({
      official,
      client,
      local,
      detection: {
        enabled: true,
        listener: hookServer.status,
        hookInstalled: hookInfo.installed && isHookOnPort,
        hookReason: hookInfo.reason,
        port: HOOK_PORT,
      },
    });

    const meta = describe(view.state);
    const elapsed = (meta.timed && view.elapsedFrom ? ` · ${formatElapsed(now - view.elapsedFrom)}` : '');
    const nextView: ClaudeStatusView = {
      state: view.state,
      label: `Claude: ${meta.label}${elapsed}`,
      markdown: buildTooltipMarkdown(view, now),
    };

    if (subscribers.size > 0) {
      const pollSeconds = (isTrouble(view.state) ? INCIDENT_POLL_INTERVAL_SECONDS : POLL_INTERVAL_SECONDS);
      pollTimer.setPeriod(pollSeconds * 1000);
    }

    if (JSON.stringify(nextView) !== JSON.stringify(lastView)) {
      lastView = nextView;
      for (const push of subscribers) {
        void push(lastView);
      }
    }
  };

  const tracker = new LocalHealthTracker({ ttlMinutes: FAILURE_TTL_MINUTES, logger: LOGGER, onChange: render });
  const hookServer = new HookServer({
    port: HOOK_PORT,
    version: MONITOR_VERSION,
    tracker,
    logger: LOGGER,
    onChange: render,
  });

  const refresh = async (): Promise<void> => {
    const result = await client.refresh();
    if (!result.ok) {
      LOGGER.error(`status fetch failed (${client.consecutiveFailures} in a row)`, result.error);
    }

    hookInfo = hookInstaller.inspect();
    render();
  };

  const pollTimer = new Repeater(() => void refresh());
  const renderTimer = new Repeater(render);

  void hookServer.start();
  renderTimer.setPeriod(RENDER_INTERVAL_MS);

  // Not async: Paseo closes a subscription once its handler's promise settles, so
  // an async handler would end the stream right after the first view.
  server.handle(claudeStatusWatch, (_input, { push, signal }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => {
      subscribers.delete(push);
      if (subscribers.size === 0) {
        pollTimer.stop();
      }
    }, { once: true });

    void push(lastView);
    void refresh();
  });

  return () => {
    pollTimer.dispose();
    renderTimer.dispose();
    hookServer.dispose();
    tracker.dispose();
  };
}
