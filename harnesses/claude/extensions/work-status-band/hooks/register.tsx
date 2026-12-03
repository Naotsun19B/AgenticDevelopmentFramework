// work-status-band: one line above the prompt that says, without spending a
// token, whether an Unreal build is running and how far it got, and how much
// of the Claude and Codex rate limits is used.
//
// Every source is polled on its own timer into module state, and the render
// hook only draws that state. A source that fails shows nothing; the others
// keep drawing. The only file written is the shared usage cache, and only by
// the claim protocol the ai-usage-status VS Code extension already follows, so
// the two never fire the rate-limited endpoint together.
//
// Nothing runs unless the session draws on a surface that shows the band (the
// terminal or the desktop app). A VS Code session has no band to draw, and its
// status bar already shows the usage, so there the polling, the usage fetch and
// the toasts all stay off. The surfaces are checked at start and whenever a
// client attaches or detaches, since an SDK host attaches only after start.

import type { EngineInterface, PluginOptions, Register, Timer } from 'claude-code';

import { bandSegments, bandText, hasBandSurface } from './helpers/band';
import {
  type BuildProgress,
  type BuildResult,
  buildToast,
  type BuildView,
  parseBuildProgress,
  parseBuildResult,
  PROGRESS_FILE,
  RESULT_FILE,
  viewBuild,
} from './vendored-modules/unreal-toolbox/build-status';
import {
  CLAUDE_CACHE_FILE,
  CODEX_CACHE_FILE,
  parseStatuslineCache,
  parseUsageCache,
  parseUsageResponse,
  readingOf,
  shouldFetch,
  STATUSLINE_CACHE_FILE,
  USAGE_CACHE_DIRECTORY,
  USAGE_ENDPOINT,
  type UsageCache,
  type UsageReading,
  withClaim,
  withFetchResult,
} from './helpers/usage';

/** The slash command that shows each source's state. */
const STATUS_COMMAND = 'status-band';

/** How often the build files are checked. */
const BUILD_POLL_MS = 2000;

/** How often the usage caches are read. */
const USAGE_POLL_MS = 60_000;

/** The shortest gap between two usage fetches, shared with the VS Code extension. */
const FETCH_INTERVAL_MS = 180_000;

/** How long one usage request may take. */
const FETCH_TIMEOUT_MS = 15_000;

/** The plugin's userConfig, defaults filled in. */
interface BandConfig {
  /** Whether the build section is drawn. */
  shouldShowBuild: boolean;

  /** Whether the usage sections are drawn. */
  shouldShowUsage: boolean;

  /** How long a finished build stays in the band. */
  keepResultMs: number;

  /** Whether this session refreshes the Claude usage cache when it is stale. */
  shouldFetchUsage: boolean;

  /** Whether a finished build raises a toast. */
  shouldToastOnBuildEnd: boolean;
}

/** One polled file: what was read and when it last changed. */
interface PolledFile<TValue> {
  /** Modification time of the copy that was read. */
  modifiedMs: number;

  /** The parsed content, or undefined when it did not parse. */
  value: TValue | undefined;
}

/** Reads the options, falling back to the defaults for anything unset or invalid. */
function readConfig(options: PluginOptions): BandConfig {
  const flag = (key: string): boolean => {
    const value = options[key];

    return (typeof value === 'boolean' ? value : true);
  };
  const keepSeconds = options.keepResultSeconds;

  return {
    shouldShowBuild: flag('showBuild'),
    shouldShowUsage: flag('showUsage'),
    keepResultMs: (typeof keepSeconds === 'number' && keepSeconds >= 0 ? keepSeconds : 120) * 1000,
    shouldFetchUsage: flag('fetchUsage'),
    shouldToastOnBuildEnd: flag('toastOnBuildEnd'),
  };
}

// Options as register() received them.
let config: BandConfig = {
  shouldShowBuild: true,
  shouldShowUsage: true,
  keepResultMs: 120_000,
  shouldFetchUsage: true,
  shouldToastOnBuildEnd: true,
};

// The user's `.claude` directory, forward slashes, once known.
let claudeDirectory: string | undefined;

// The folder of the shared usage caches, forward slashes, once known.
let usageDirectory: string | undefined;

// The project root the build files were last looked for under.
let projectRoot: string | undefined;

// The polling timers of this session.
let timers: Timer[] = [];

// Whether polling runs: some surface of the session draws the band.
let isPolling = false;

// The session's surfaces as last checked, for `/status-band`.
let knownSurfaces: readonly string[] = [];

// The last copies of the build files.
let resultFile: PolledFile<BuildResult> | undefined;
let progressFile: PolledFile<BuildProgress> | undefined;

// What the band draws.
let buildView: BuildView | undefined;
let claudeReading: UsageReading | undefined;
let codexReading: UsageReading | undefined;

// The band's text as last drawn, to redraw only on a change.
let drawnText = '';

// Set while this session's usage request is in flight.
let isFetching = false;

// The last failure per source, for `/status-band`.
const errors: Record<'build' | 'usage' | 'fetch', string | undefined> = {
  build: undefined,
  usage: undefined,
  fetch: undefined,
};

// When each source was last read, for `/status-band`.
const lastReadAtMs: Record<'build' | 'usage', number | undefined> = { build: undefined, usage: undefined };

/** Reads a file, or undefined when it is missing or unreadable. */
async function readOptional($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path);
  } catch {
    return undefined;
  }
}

/** Rereads a polled file only when its modification time moved. */
async function pollFile<TValue>(
  $: EngineInterface,
  path: string,
  previous: PolledFile<TValue> | undefined,
  parse: (text: string) => TValue | undefined,
): Promise<PolledFile<TValue> | undefined> {
  let modifiedMs: number;
  try {
    modifiedMs = (await $.fs.stat(path)).mtimeMs;
  } catch {
    return undefined;
  }

  if (previous !== undefined && previous.modifiedMs === modifiedMs) {
    return previous;
  }

  const text = await readOptional($, path);

  return { modifiedMs, value: (text === undefined ? undefined : parse(text)) };
}

/** Asks for a redraw when the band's text changed. */
function redrawIfChanged($: EngineInterface): void {
  const text = bandText(bandSegments(buildView, [claudeReading, codexReading]));
  if (text !== drawnText) {
    drawnText = text;
    $.ui.invalidate('ui.render');
  }
}

/** Checks the build files and updates the build section. */
async function pollBuild($: EngineInterface): Promise<void> {
  const root = (await $.session.root()).replace(/\\/g, '/');
  projectRoot = root;
  const nowMs = await $.clock.now();
  resultFile = await pollFile($, `${root}/${RESULT_FILE}`, resultFile, parseBuildResult);

  const result = resultFile?.value;
  if (result?.state === 'running') {
    progressFile = await pollFile($, `${root}/${PROGRESS_FILE}`, progressFile, parseBuildProgress);
  }

  const previous = buildView;
  buildView = (result === undefined ? undefined : viewBuild(result, progressFile?.value, nowMs, config.keepResultMs));
  lastReadAtMs.build = nowMs;
  errors.build = undefined;

  // A build this session watched running has just finished. A wait counts: an
  // up-to-date build can end between two polls right after the engine frees up.
  const wasRunning = (
    previous?.phase === 'waiting' ||
    previous?.phase === 'running' ||
    previous?.phase === 'stalled'
  );
  const isFinished = (buildView?.phase === 'succeeded' || buildView?.phase === 'failed');
  if (wasRunning && isFinished && buildView !== undefined && buildView.startedAt === previous?.startedAt) {
    if (config.shouldToastOnBuildEnd) {
      $.ui.toast(buildToast(buildView), { timeoutMs: 10_000 });
    }
  }

  redrawIfChanged($);
}

/** Fetches the Claude usage once, following the shared cache's claim protocol. */
async function fetchClaudeUsage($: EngineInterface, cachePath: string): Promise<void> {
  if (isFetching) {
    return;
  }

  isFetching = true;
  try {
    const authorization = await $.session.authorize();
    if (authorization === null) {
      return;
    }

    // Read again right before claiming: another fetcher may have gone meanwhile.
    const claimedFromMs = await $.clock.now();
    const before = parseUsageCache(await readOptional($, cachePath));
    if (!shouldFetch(before, claimedFromMs, FETCH_INTERVAL_MS)) {
      return;
    }

    await $.fs.write(cachePath, JSON.stringify(withClaim(before, claimedFromMs)));

    let timer: Timer | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = $.clock.after(FETCH_TIMEOUT_MS, () => resolve('timeout'));
    });
    const response = await Promise.race([
      $.http.fetch(USAGE_ENDPOINT, { headers: { Accept: 'application/json' }, auth: authorization.handle }),
      timeout,
    ]).finally(() => timer?.cancel());

    let outcome: Parameters<typeof withFetchResult>[2];
    if (response === 'timeout') {
      outcome = { error: 'usage request timed out' };
    } else if (response.status === 429) {
      const retryAfter = Number(response.headers['retry-after']);
      outcome = {
        error: 'usage endpoint rate limited this client',
        retryAfterSeconds: (Number.isFinite(retryAfter) ? retryAfter : 300),
      };
    } else if (!response.ok) {
      outcome = { error: `usage endpoint returned HTTP ${response.status}` };
    } else {
      const windows = parseUsageResponse(response.text);
      outcome = (
        windows === undefined ?
        { error: 'usage response carried no five_hour / seven_day block' } :
        { windows }
      );
    }

    const after = parseUsageCache(await readOptional($, cachePath));
    await $.fs.write(cachePath, JSON.stringify(withFetchResult(after, await $.clock.now(), outcome)));
    errors.fetch = ('error' in outcome ? outcome.error : undefined);
  } catch (error) {
    errors.fetch = (error instanceof Error ? error.message : 'usage fetch failed');
  } finally {
    isFetching = false;
  }
}

/** Reads the usage caches, refreshing the Claude one when it is this session's turn. */
async function pollUsage($: EngineInterface): Promise<void> {
  if (usageDirectory === undefined) {
    return;
  }

  const nowMs = await $.clock.now();
  const claudeCachePath = `${usageDirectory}/${CLAUDE_CACHE_FILE}`;
  let claudeCache: UsageCache = parseUsageCache(await readOptional($, claudeCachePath));

  if (config.shouldFetchUsage && shouldFetch(claudeCache, nowMs, FETCH_INTERVAL_MS)) {
    await fetchClaudeUsage($, claudeCachePath);
    claudeCache = parseUsageCache(await readOptional($, claudeCachePath));
  }

  const statuslineText = (
    claudeDirectory === undefined ?
    undefined :
    await readOptional($, `${claudeDirectory}/${STATUSLINE_CACHE_FILE}`)
  );
  const statusline = parseStatuslineCache(statuslineText);
  const codexCache = parseUsageCache(await readOptional($, `${usageDirectory}/${CODEX_CACHE_FILE}`));
  claudeReading = readingOf('', claudeCache, statusline, nowMs);
  codexReading = readingOf('cx', codexCache, [], nowMs);
  lastReadAtMs.usage = nowMs;
  errors.usage = undefined;

  redrawIfChanged($);
}

/** Finds the user's `.claude` directory from the environment. */
async function findClaudeDirectory($: EngineInterface): Promise<string | undefined> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'));

  return (home === undefined ? undefined : `${home.replace(/\\/g, '/')}/.claude`);
}

/** Finds the folder of the shared usage caches, in the framework's user data area. */
async function findUsageDirectory($: EngineInterface): Promise<string | undefined> {
  const configured = await $.env.get('ADF_HOME');
  if (configured !== undefined && configured !== '') {
    return `${configured.replace(/\\/g, '/')}/${USAGE_CACHE_DIRECTORY}`;
  }

  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'));

  return (home === undefined ? undefined : `${home.replace(/\\/g, '/')}/.adf/${USAGE_CACHE_DIRECTORY}`);
}

/** Starts this session's polling; a reload of the module starts it again. */
async function startPolling($: EngineInterface): Promise<void> {
  for (const timer of timers) {
    timer.cancel();
  }

  timers = [];
  claudeDirectory = await findClaudeDirectory($);
  usageDirectory = await findUsageDirectory($);

  if (config.shouldShowBuild) {
    timers.push($.clock.every(BUILD_POLL_MS, () => {
      pollBuild($).catch((error: unknown) => {
        errors.build = String(error);
      });
    }));
  }

  if (config.shouldShowUsage) {
    timers.push($.clock.every(USAGE_POLL_MS, () => {
      pollUsage($).catch((error: unknown) => {
        errors.usage = String(error);
      });
    }));
    // The first reading should not wait a whole interval.
    pollUsage($).catch((error: unknown) => {
      errors.usage = String(error);
    });
  }
}

/** Stops this session's polling and forgets what the band showed. */
function stopPolling(): void {
  for (const timer of timers) {
    timer.cancel();
  }

  timers = [];
  isPolling = false;
  buildView = undefined;
  claudeReading = undefined;
  codexReading = undefined;
  drawnText = '';
}

/** Starts or stops polling to match whether any of the session's surfaces draws the band. */
async function syncPolling($: EngineInterface): Promise<void> {
  knownSurfaces = await $.session.surfaces();
  const shouldPoll = hasBandSurface(knownSurfaces);
  if (shouldPoll === isPolling) {
    return;
  }

  if (shouldPoll) {
    isPolling = true;
    await startPolling($);
  } else {
    stopPolling();
  }
}

/** Renders the `/status-band` report. */
function statusText(nowMs: number): string {
  const age = (atMs: number | undefined): string => (
    atMs === undefined ?
    'never' :
    `${Math.round((nowMs - atMs) / 1000)} s ago`
  );
  const errorNote = (error: string | undefined): string => (error === undefined ? '' : `, error: ${error}`);
  const result = resultFile?.value;
  const band = (drawnText === '' ? '(nothing to show)' : drawnText);
  const fetchState = (isFetching ? 'in flight' : 'idle');
  const surfaces = (knownSurfaces.length === 0 ? 'none' : knownSurfaces.join(', '));
  const pollingState = (isPolling ? 'on' : 'off (no terminal or desktop surface)');
  const lines = [
    `Surfaces: ${surfaces}; polling ${pollingState}`,
    `Band: ${band}`,
    `Build files under: ${projectRoot ?? '-'}/Saved/UnrealToolbox`,
    `Usage caches under: ${usageDirectory ?? '-'}`,
    `Build: read ${age(lastReadAtMs.build)}${errorNote(errors.build)}`,
    `Usage: read ${age(lastReadAtMs.usage)}${errorNote(errors.usage)}`,
    `Usage fetch: ${fetchState}${errorNote(errors.fetch)}`,
  ];

  if (result !== undefined) {
    lines.push(`Last build: ${result.state}, started ${result.startedAt}`);
    for (const errorLine of (result.errors ?? []).slice(0, 5)) {
      lines.push(`  ${errorLine}`);
    }
  }

  return lines.join('\n');
}

export const register: Register = (on, options) => {
  config = readConfig(options);

  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        name: STATUS_COMMAND,
        description: 'Work status band: show each source, its last read and its last error',
      });
      await syncPolling($);
    } catch {
      // The band is a convenience; the session goes on without it.
    }

    return next(event);
  });

  on('session.attach', async ($, event, next) => {
    const attached = await next(event);
    try {
      await syncPolling($);
    } catch {
      // Keep the current polling state.
    }

    return attached;
  });

  on('session.detach', async ($, event, next) => {
    const detached = await next(event);
    try {
      await syncPolling($);
    } catch {
      // Keep the current polling state.
    }

    return detached;
  });

  on('session.end', async (_$, event, next) => {
    stopPolling();

    return next(event);
  });

  on('ui.render', { component: 'AbovePrompt' }, ($, event, next) => {
    try {
      // A surface that draws the band asked before its attach was seen: start now.
      if (!isPolling && hasBandSurface([event.surface])) {
        void syncPolling($).catch(() => undefined);
      }

      if (event.surface === 'vscode' || event.props.hasSurvey) {
        return next(event);
      }

      const segments = bandSegments(buildView, [claudeReading, codexReading]);
      if (segments.length === 0) {
        return next(event);
      }

      const { Box, Text } = $.ui.resolve(event);

      return (
        // The band draws its own `[-]` collapse control at its right edge: leave it room.
        <Box paddingRight={5}>
          <Text wrap="truncate-end">
            {segments.map((segment, index) => (
              <Text key={`segment-${index}`} color={segment.color} dimColor={segment.isDim === true}>
                {segment.text}
              </Text>
            ))}
          </Text>
        </Box>
      );
    } catch {
      return next(event);
    }
  });

  on('command.run', { command: STATUS_COMMAND }, async ($) => ({ text: statusText(await $.clock.now()) }));
};
