// Watches the service status of each connected provider with a definition in
// the service-status pack: its status page, and for Claude the loopback listener
// Claude Code's hook posts 529s to. The pack's modules are vendored in
// unchanged, so the listener speaks the same protocol as the VS Code extension:
// whichever of the daemon and the VS Code windows binds port 47821 first owns
// it, and the others read its state over /v1/state.

import { type ProviderStatusView } from '../shared/contracts';
import * as hookInstaller from './vendored-modules/service-status/local/hookInstaller.js';
import { HookServer } from './vendored-modules/service-status/local/hookServer.js';
import { LocalHealthTracker, emptySnapshot } from './vendored-modules/service-status/local/localHealthTracker.js';
import { STATUS_PROVIDERS } from './vendored-modules/service-status/providers/index.js';
import { StateCoordinator } from './vendored-modules/service-status/state/stateCoordinator.js';
import { describe, isTrouble } from './vendored-modules/service-status/state/displayState.js';
import { evaluate } from './vendored-modules/service-status/status/officialState.js';
import { StatusClient } from './vendored-modules/service-status/status/statusClient.js';
import { formatElapsed } from './vendored-modules/service-status/ui/elapsedFormatter.js';
import { buildTooltipMarkdown } from './vendored-modules/service-status/ui/tooltipBuilder.js';
import { Repeater } from './vendored-modules/service-status/util/timers.js';

/** A provider's definition, as the pack's providers/index.js declares it. */
type StatusProvider = (typeof STATUS_PROVIDERS)[number];

/**
 * The status provider of each usage source, keyed by the source ID the daemon's
 * usage reports carry. A source missing here shows its usage alone.
 */
const STATUS_PROVIDER_BY_SOURCE: Readonly<Record<string, string>> = {
  claude: 'claude',
  codex: 'codex',
  copilot: 'copilot',
  'copilot-quotas': 'copilot',
  antigravity: 'gemini',
  gemini: 'gemini',
};

/** The loopback port Claude Code's hook posts to; the VS Code extension's default. */
const HOOK_PORT = 47821;

/** How long a session's 529 stays counted without a success or an end; the extension's default. */
const FAILURE_TTL_MINUTES = 15;

/** Seconds between status page reads while nothing is wrong, and while something is. */
const POLL_INTERVAL_SECONDS = 60;
const INCIDENT_POLL_INTERVAL_SECONDS = 30;

/** The version the listener reports on /health and the status page request names. */
const MONITOR_VERSION = 'paseo-provider-status-0.1.0';

/** A logger shaped like the pack's, writing to the plugin's log. */
interface MonitorLogger {
  // Writes a line of progress.
  info(message: string): void;

  // Writes a failure and what came with it.
  error(message: string, detail?: unknown): void;
}

/** A logger whose lines name the provider they are about. */
function loggerOf(providerId: string): MonitorLogger {
  return {
    info: (message: string): void => console.log(`[provider-status] ${providerId}: ${message}`),
    error: (message: string, detail?: unknown): void => console.error(`[provider-status] ${providerId}: ${message}`, detail ?? ''),
  };
}

/** The state of a provider's local 529 detection, as the pack's StateCoordinator takes it. */
interface LocalDetection {
  // Whether detection is turned on; always on in the daemon.
  enabled: boolean;

  // How the listener is doing: `owner`, `secondary`, `port_conflict` and so on.
  listener: string;

  // Whether Claude Code's settings hold the hook, on this port.
  hookInstalled: boolean;

  // Why the hook is not there, when it is not.
  hookReason: string | null;

  // The port the hook posts to.
  port: number;
}

/** The status monitors of every defined provider, watched as their sources come and go. */
export interface StatusMonitorSet {
  /** Reads the pages of exactly these usage sources from now on; an empty list stops every read. */
  setWatched(sourceIds: readonly string[]): void;

  /** Reads every watched page once more. */
  refreshWatched(): Promise<void>;

  /** Rebuilds every view, so the elapsed times move. */
  render(): void;

  /** The status of each watched source, in the definitions' order. */
  views(): ProviderStatusView[];

  /** Stops every timer and closes the listener. */
  dispose(): void;
}

/** One provider's status page reading, and for Claude its local 529 detection. */
class StatusMonitor {
  // The usage source the status belongs to.
  readonly sourceId: string;

  // The provider's definition.
  private readonly provider: StatusProvider;

  // Reads the status page.
  private readonly client: InstanceType<typeof StatusClient>;

  // Turns the readings into one view.
  private readonly coordinator: InstanceType<typeof StateCoordinator>;

  // Reads the page again while the source is watched.
  private readonly pollTimer: InstanceType<typeof Repeater>;

  // Counts local 529s; null for a provider without local detection.
  private readonly tracker: InstanceType<typeof LocalHealthTracker> | null;

  // Receives Claude Code's hook posts; null for a provider without local detection.
  private readonly hookServer: InstanceType<typeof HookServer> | null;

  // Called when the view changes.
  private readonly onChange: () => void;

  // Writes the monitor's lines to the plugin's log.
  private readonly logger: MonitorLogger;

  // Whether Claude Code's settings hold the hook, read again on every page read.
  private hookInfo: ReturnType<typeof hookInstaller.inspect> | null;

  // Whether the source is connected and a client is watching.
  private isWatched = false;

  // The view last built.
  private lastView: ProviderStatusView;

  constructor(sourceId: string, provider: StatusProvider, onChange: () => void) {
    this.sourceId = sourceId;
    this.provider = provider;
    this.onChange = onChange;
    this.logger = loggerOf(provider.id);
    this.client = new StatusClient({ feed: provider.feed, userAgent: `adf-provider-status/${MONITOR_VERSION}` });
    this.coordinator = new StateCoordinator({ logger: this.logger });
    this.pollTimer = new Repeater(() => void this.refresh());

    if (provider.hasLocalDetection) {
      this.tracker = new LocalHealthTracker({
        ttlMinutes: FAILURE_TTL_MINUTES,
        logger: this.logger,
        onChange: () => this.render(),
      });
      this.hookServer = new HookServer({
        port: HOOK_PORT,
        version: MONITOR_VERSION,
        tracker: this.tracker,
        logger: this.logger,
        onChange: () => this.render(),
      });
      this.hookInfo = hookInstaller.inspect();
      // The listener starts at once, since a 529 can arrive with no client open.
      void this.hookServer.start();
    } else {
      this.tracker = null;
      this.hookServer = null;
      this.hookInfo = null;
    }

    this.lastView = this.buildView(Date.now());
  }

  /** The view last built. */
  view(): ProviderStatusView {
    return this.lastView;
  }

  /** Starts or stops reading the page; starting reads it at once. */
  setWatched(isWatched: boolean): void {
    if (isWatched === this.isWatched) {
      return;
    }

    this.isWatched = isWatched;
    if (isWatched) {
      this.pollTimer.setPeriod(POLL_INTERVAL_SECONDS * 1000);
      void this.refresh();
    } else {
      this.pollTimer.stop();
    }
  }

  /** Reads the page once, then rebuilds the view. */
  async refresh(): Promise<void> {
    const result = await this.client.refresh();
    if (!result.ok) {
      this.logger.error(`status fetch failed (${this.client.consecutiveFailures} in a row)`, result.error);
    }

    if (this.provider.hasLocalDetection) {
      this.hookInfo = hookInstaller.inspect();
    }

    this.render();
  }

  /** Rebuilds the view, retunes the poll to the state, and reports a change. */
  render(): void {
    const nextView = this.buildView(Date.now());
    if (this.isWatched) {
      const pollSeconds = (nextView.isTrouble ? INCIDENT_POLL_INTERVAL_SECONDS : POLL_INTERVAL_SECONDS);
      this.pollTimer.setPeriod(pollSeconds * 1000);
    }

    if (JSON.stringify(nextView) !== JSON.stringify(this.lastView)) {
      this.lastView = nextView;
      this.onChange();
    }
  }

  dispose(): void {
    this.pollTimer.dispose();
    this.hookServer?.dispose();
    this.tracker?.dispose();
  }

  /** The local reading that applies: this listener's own, the owner's, or none. */
  private localSnapshot(now: number): object {
    if (this.hookServer === null || this.tracker === null) {
      return emptySnapshot(now);
    }

    if (this.hookServer.status === 'owner') {
      return this.tracker.getSnapshot(now);
    }

    return (
      this.hookServer.status === 'secondary' && this.hookServer.remoteSnapshot ?
      this.hookServer.remoteSnapshot :
      emptySnapshot(now)
    );
  }

  /** The local detection's state, for a provider that has one. */
  private detection(): LocalDetection | null {
    if (this.hookServer === null || this.hookInfo === null) {
      return null;
    }

    const isHookOnPort = (
      this.hookInfo.installedPorts.length > 0 &&
      this.hookInfo.installedPorts.every((port: number) => port === HOOK_PORT)
    );
    return {
      enabled: true,
      listener: this.hookServer.status,
      hookInstalled: this.hookInfo.installed && isHookOnPort,
      hookReason: this.hookInfo.reason,
      port: HOOK_PORT,
    };
  }

  private buildView(now: number): ProviderStatusView {
    const official = (this.client.lastSummary ? evaluate(this.client.lastSummary, this.provider) : null);
    const detection = this.detection();
    const resolved = this.coordinator.resolve({
      official,
      client: this.client,
      local: (detection === null ? null : this.localSnapshot(now)),
      detection,
    });
    const meta = describe(resolved.state);

    return {
      sourceId: this.sourceId,
      state: resolved.state,
      stateLabel: meta.label,
      isTrouble: isTrouble(resolved.state) || resolved.state === 'unknown',
      elapsedText: (meta.timed && resolved.elapsedFrom ? formatElapsed(now - resolved.elapsedFrom) : null),
      markdown: buildTooltipMarkdown(resolved, now, this.provider),
      statusPageUrl: this.provider.statusPageUrl,
    };
  }
}

/** Makes a monitor for each usage source with a defined provider; `onChange` hears of every view change. */
export function createStatusMonitors(onChange: () => void): StatusMonitorSet {
  const monitors: StatusMonitor[] = [];
  for (const provider of STATUS_PROVIDERS) {
    for (const [sourceId, providerId] of Object.entries(STATUS_PROVIDER_BY_SOURCE)) {
      if (providerId === provider.id) {
        monitors.push(new StatusMonitor(sourceId, provider, onChange));
      }
    }
  }

  // The sources whose pages are read.
  let watchedIds = new Set<string>();

  return {
    setWatched(sourceIds: readonly string[]): void {
      watchedIds = new Set(sourceIds);
      for (const monitor of monitors) {
        monitor.setWatched(watchedIds.has(monitor.sourceId));
      }
    },
    async refreshWatched(): Promise<void> {
      await Promise.all(monitors.filter((monitor) => watchedIds.has(monitor.sourceId)).map((monitor) => monitor.refresh()));
    },
    render(): void {
      for (const monitor of monitors) {
        monitor.render();
      }
    },
    views(): ProviderStatusView[] {
      return monitors.filter((monitor) => watchedIds.has(monitor.sourceId)).map((monitor) => monitor.view());
    },
    dispose(): void {
      for (const monitor of monitors) {
        monitor.dispose();
      }
    },
  };
}
