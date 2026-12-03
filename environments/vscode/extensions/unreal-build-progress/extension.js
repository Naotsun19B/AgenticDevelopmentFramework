'use strict';

/** Status bar progress for the UE build that unreal-toolbox's build.py runs.
 *
 * The build is started in the background by an agent, so nothing in VS Code
 * otherwise says whether one is in flight - which is indistinguishable, from the
 * chat side, from the agent having simply stopped talking. This reads the two
 * files build.py already writes and turns them into one always-visible entry.
 *
 * It never starts, stops or otherwise touches a build: it only reads. That is
 * deliberate - the build is owned by the cross-session lease in
 * session-coordination, and a second way to launch one would work around it.
 * Stopping lives in unreal-task-bar's stop button, which asks build.py to stop
 * rather than working around the lease.
 *
 * Which phase a build is in is not decided here: unreal-toolbox's
 * build-status.js decides it, copied in at deploy time, so this status bar
 * agrees with the other displays that copy it (the Paseo plugin and the Claude
 * Code status band). This file gathers what that decision takes beside the
 * record - whether build.py's process is alive, and when the log last changed
 * - and draws the result.
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const vscode = require('vscode');

// unreal-toolbox's build-status.js, an ES module. Copied in under an .mjs name
// so Node loads it as one whatever this package's own module type is; a
// CommonJS extension can only reach it through a dynamic import().
const BUILD_STATUS_MODULE = path.join(__dirname, 'vendored-modules', 'unreal-toolbox', 'build-status.mjs');

// Written by unreal-toolbox/scripts/build.py. The result file is rewritten twice
// per build - once as 'running' before Build.bat starts, once as 'completed'
// after it exits - and the log is streamed to for the whole build.
const RESULT_DIR = path.join('Saved', 'UnrealToolbox');
const RESULT_FILENAME = 'last-build.json';
const LOG_FILENAME = 'last-build.log';

// UBT prints one line per finished action, numbered against the total it planned:
//   [312/519] Compile [x64] Foo.cpp
// The total only exists once the action graph is built, so the opening stretch of
// a build - the makefile check, UHT, module compiles - has no percentage at all
// and is reported as a phase rather than a number.
const ACTION_LINE = /^\[(\d+)\/(\d+)\]\s+(.+)$/;

// Cap the bytes consumed per poll. A build that writes faster than the poll
// interval catches up over the next few polls instead of blocking one of them on
// a multi-megabyte read.
const MAX_READ_BYTES = 1024 * 1024;

const FILLED = '█';
const EMPTY = '░';

// The progress of a build that has printed no action line yet.
const NO_PROGRESS = { done: 0, total: 0, action: '' };

let output;
let timer;
let currentAlignment;

// The loaded build-status.js, once activate has imported it.
let buildStatus;

// Project root -> everything being tracked for it.
const watches = new Map();

/** Load build-status.js. Resolves to its exports; a failure rejects activate. */
function loadBuildStatus() {
    return import(pathToFileURL(BUILD_STATUS_MODULE).href);
}

function config() {
    return vscode.workspace.getConfiguration('unrealBuildProgress');
}

function readText(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (error) {
        return null;
    }
}

function parseJson(text) {
    try {
        return JSON.parse(text);
    } catch (error) {
        return null;
    }
}

/** Is the process that wrote a 'running' record still there?
 *
 * build.py records its own PID precisely so a crashed build can be told from a
 * slow one: without this check, a build that died leaves 'running' on disk
 * forever and the bar spins for the rest of the session. Undefined when the
 * record names no process; build-status.js then judges the build by time alone.
 */
function writerAliveOf(result) {
    return buildStatus.isWriterAlive(result.pid, (pid) => process.kill(pid, 0));
}

/** Decide how one project's build stands, through build-status.js.
 *
 * `observed` is what this extension saw beside the record: whether build.py is
 * alive, and when the log and the record last changed. The two minute settings
 * replace build-status.js's limits; their defaults are the same. A finished
 * build is kept here for as long as the 'keepResultSeconds' setting says, so
 * build-status.js is asked to keep every result.
 */
function viewOf(result, progress, nowMs, observed, settings) {
    if (!result) {
        return undefined;
    }
    // The log's own action count stands in for build-progress.json. It was
    // written when the log last changed, and it belongs to this build: the
    // count is reset whenever a new build starts.
    const progressRecord = progress.total > 0 && typeof observed.logModifiedMs === 'number'
        ? Object.assign({}, progress, { updatedAt: new Date(observed.logModifiedMs).toISOString() })
        : undefined;
    return buildStatus.viewBuild(result, progressRecord, nowMs, Infinity, {
        isWriterAlive: observed.isWriterAlive,
        lastActivityMs: observed.logModifiedMs,
        recordChangedMs: observed.recordChangedMs,
    }, {
        stalledAfterMs: settings.stalledAfterMinutes * 60000,
        abandonedAfterMs: settings.staleAfterMinutes * 60000,
    });
}

function formatClock(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const pad = (value) => String(value).padStart(2, '0');
    if (total < 3600) {
        return Math.floor(total / 60) + ':' + pad(total % 60);
    }
    return Math.floor(total / 3600) + ':' + pad(Math.floor(total / 60) % 60) + ':' + pad(total % 60);
}

function renderBar(percent, width) {
    if (width <= 0) {
        return '';
    }
    const clamped = Math.min(100, Math.max(0, percent));
    const filled = Math.round((clamped / 100) * width);
    return FILLED.repeat(filled) + EMPTY.repeat(width - filled);
}

/** Fold a chunk of log into the running action count.
 *
 * Only the last action line in the chunk decides the number, but the whole chunk
 * is scanned so the tooltip can name the action currently being reported. Kept
 * pure so the checks can drive it with a captured log.
 */
function parseActions(text, progress) {
    const next = { done: progress.done, total: progress.total, action: progress.action };
    for (const line of text.split('\n')) {
        const match = ACTION_LINE.exec(line.trim());
        if (!match) {
            continue;
        }
        // UBT re-plans mid-build in some configurations, which restarts the
        // numbering. Take the later line as authoritative rather than assuming
        // the count only ever grows.
        next.done = Number(match[1]);
        next.total = Number(match[2]);
        next.action = match[3].trim();
    }
    return next;
}

/** The 'engine_wait' block of a running record, or null.
 *
 * build.py writes it while another build holds the engine installation and drops
 * it the moment it takes the lease, so its presence alone means "not compiling
 * yet, and knows why".
 */
function engineWaitOf(record) {
    if (!record || record.state !== 'running') {
        return null;
    }
    const wait = record.engine_wait;
    return wait && typeof wait === 'object' ? wait : null;
}

/** Build the status bar text and tooltip for one project.
 *
 * Returns colour and background as theme-colour *names* rather than ThemeColor
 * objects so this stays callable outside the extension host.
 */
function describe(record, progress, phase, elapsedSeconds, options) {
    const percent = progress.total > 0
        ? Math.min(100, (progress.done / progress.total) * 100)
        : 0;
    const target = record && record.build_target ? record.build_target : 'UE';
    const label = options.showTarget ? target + ' ' : '';
    const clock = formatClock(elapsedSeconds);

    let text;
    let color;
    let background;
    if (phase === 'running' && progress.total > 0) {
        const bar = renderBar(percent, options.barWidth);
        const gap = bar ? bar + ' ' : '';
        text = '$(sync~spin) ' + label + gap + Math.floor(percent) + '% ' + clock;
    } else if (phase === 'running') {
        text = '$(sync~spin) ' + label + 'Build starting ' + clock;
    } else if (phase === 'waiting') {
        // Not painted as a warning: waiting behind another build is the
        // coordination working, not something going wrong. elapsedSeconds is the
        // length of the wait here, not of the build.
        text = '$(clock) ' + label + 'Waiting for engine ' + Math.floor(Math.max(0, elapsedSeconds) / 60) + 'm';
    } else if (phase === 'stalled') {
        // Says what was measured, not why. The reason is usually another build
        // holding UnrealBuildTool's mutex, but nothing here can establish that,
        // and a wrong reason is worse than none.
        const still = Math.floor(options.stillMinutes || 0);
        text = '$(clock) ' + label + 'Build stalled ' + still + 'm ' + clock;
        background = 'statusBarItem.warningBackground';
    } else if (phase === 'succeeded') {
        text = '$(check) ' + label + 'Build ' + clock;
        color = 'descriptionForeground';
    } else if (phase === 'cancelled') {
        text = '$(debug-stop) ' + label + 'Build cancelled';
        color = 'descriptionForeground';
    } else if (phase === 'failed') {
        const errors = record && record.error_count ? record.error_count : 0;
        // Compiled, but a post-build hook failed: there are no errors to count.
        const cause = record && record.failure_stage === 'post_build_hook' ? ' (post-build hook)' : '';
        text = '$(error) ' + label + 'Build failed' + (errors ? ' ' + errors : '') + cause;
        background = 'statusBarItem.errorBackground';
    } else if (phase === 'abandoned') {
        text = '$(warning) ' + label + 'Build abandoned ' + clock;
        background = 'statusBarItem.warningBackground';
    } else {
        text = '$(warning) ' + label + 'Build interrupted';
        background = 'statusBarItem.warningBackground';
    }

    return {
        text,
        tooltip: tooltipFor(record, progress, phase, elapsedSeconds, options.stillMinutes,
                            typeof options.now === 'number' ? options.now : Date.now()),
        color,
        background,
        percent,
    };
}

const HEADINGS = {
    running: 'Building',
    waiting: 'Waiting for another build to release the engine',
    stalled: 'Build stalled',
    succeeded: 'Build succeeded',
    failed: 'Build failed',
    cancelled: 'Build cancelled',
    interrupted: 'Build interrupted (the build process is gone)',
    abandoned: 'Build still marked running long after build.py would have ended (its process may have died)',
    none: 'No build recorded',
};

/** The tooltip heading of a failed build: says when a post-build hook, not the compile, failed. */
function headingOf(record, phase) {
    if (phase === 'failed' && record && record.failure_stage === 'post_build_hook') {
        return 'Build failed (a post-build hook failed)';
    }
    return HEADINGS[phase];
}

/** "13:05:12 (in 19 min)" for a timestamp, relative to now. */
function describeMoment(isoString, now) {
    const moment = Date.parse(isoString);
    if (Number.isNaN(moment)) {
        return String(isoString);
    }
    const minutes = Math.round((moment - now) / 60000);
    const relative = minutes >= 0 ? 'in ' + minutes + ' min' : Math.abs(minutes) + ' min ago';
    return new Date(moment).toLocaleTimeString() + ' (' + relative + ')';
}

/** The lines that say what an engine wait is waiting for. */
function engineWaitLines(wait, now) {
    const lines = [];
    lines.push('holder: ' + (wait.holder_purpose || wait.holder || 'unknown'));
    if (wait.holder_project_root) {
        lines.push('holder project: ' + wait.holder_project_root);
    }
    // The holder renews its lease while it is alive, so an expiry that keeps
    // moving forward is what a healthy holder looks like.
    if (wait.holder_expires_at) {
        lines.push('holder lease expires: ' + describeMoment(wait.holder_expires_at, now));
    }
    const progress = wait.holder_progress;
    if (progress && progress.total > 0) {
        const updated = progress.updated_at ? ', updated ' + describeMoment(progress.updated_at, now) : '';
        lines.push('holder progress: ' + progress.done + ' / ' + progress.total + updated);
    } else if (wait.holder_project_root) {
        lines.push('holder progress: none reported yet');
    }
    return lines;
}

function tooltipFor(record, progress, phase, elapsedSeconds, stillMinutes, now) {
    if (!record) {
        return 'No build has been recorded for this project yet.';
    }
    const lines = [headingOf(record, phase), ''];
    lines.push((
        (record.build_target || '?') + ' - ' + (record.platform || '?') + ' ' + (record.configuration || '')
    ).trim());
    if (record.engine) {
        lines.push('engine: ' + record.engine);
    }
    const wait = engineWaitOf(record);
    if (phase === 'waiting' && wait) {
        lines.push('waiting: ' + formatClock(elapsedSeconds));
        lines.push(...engineWaitLines(wait, typeof now === 'number' ? now : Date.now()));
        lines.push('');
        lines.push('Compiling starts when the holder releases the engine.');
        return lines.join('\n');
    }
    if (progress.total > 0) {
        lines.push('actions: ' + progress.done + ' / ' + progress.total);
    }
    if (progress.action) {
        lines.push('current: ' + progress.action);
    }
    const running = phase === 'running' || phase === 'stalled';
    lines.push((running ? 'elapsed: ' : 'duration: ') + formatClock(elapsedSeconds));
    if (typeof record.engine_wait_seconds === 'number' && record.engine_wait_seconds > 0) {
        lines.push('waited for the engine: ' + formatClock(record.engine_wait_seconds));
    }
    if (phase === 'stalled' && wait) {
        // Says what was measured: the wait stopped being reported. Whether the
        // script is hung or its coordination calls are, nothing here can tell.
        lines.push('the wait for the engine has not been updated for ' + Math.floor(stillMinutes || 0) + ' minutes');
    } else if (phase === 'stalled') {
        lines.push('no log output for ' + Math.floor(stillMinutes || 0) + ' minutes');
    }
    if (record.state === 'completed') {
        lines.push('errors: ' + (record.error_count || 0) + '   warnings: ' + (record.warning_count || 0));
    }
    // Which role this build took in the build train. A build that holds the lease
    // is the one doing the work; sessions that rode along report this same record
    // as their own result.
    lines.push(record.coordinated
        ? 'lease: held (this build drives; other sessions ride along)'
        : 'lease: not held (uncoordinated build)');
    lines.push('');
    lines.push('Click to tail the build log.');
    return lines.join('\n');
}

function themeColor(name) {
    return name ? new vscode.ThemeColor(name) : undefined;
}

/** The UE projects unreal-task-bar lists for a folder that sits above them.
 *
 * Builds started from such a folder run in a project below it and write their
 * record there, where the folder root alone would never find it. The list is
 * read from unreal-task-bar's setting rather than kept twice.
 */
function configuredProjectRoots(folder) {
    const entries = vscode.workspace.getConfiguration('unrealTaskBar', folder.uri).get('projects');
    if (!Array.isArray(entries)) {
        return [];
    }
    return entries
        .filter((entry) => entry && typeof entry.path === 'string' && entry.path)
        .map((entry) => path.resolve(folder.uri.fsPath, entry.path));
}

function projectRoots() {
    const folders = vscode.workspace.workspaceFolders || [];
    const roots = [];
    for (const folder of folders) {
        for (const root of [folder.uri.fsPath, ...configuredProjectRoots(folder)]) {
            if (!roots.includes(root) && fs.existsSync(path.join(root, RESULT_DIR, RESULT_FILENAME))) {
                roots.push(root);
            }
        }
    }
    return roots;
}

function alignment() {
    return config().get('alignment') === 'right'
        ? vscode.StatusBarAlignment.Right
        : vscode.StatusBarAlignment.Left;
}

function watchFor(root, priority) {
    let watch = watches.get(root);
    if (!watch) {
        watch = {
            root,
            item: vscode.window.createStatusBarItem(alignment(), priority),
            offset: 0,
            recordMtime: 0,
            // The record as written, for the tooltip, and as build-status.js parsed it.
            record: null,
            result: undefined,
            progress: NO_PROGRESS,
            startedKey: '',
            // The phase shown at the last refresh, or 'none'.
            phase: 'none',
            tailing: false,
            notify: null,
            notifyPercent: 0,
            finishedAt: 0,
        };
        watches.set(root, watch);
    }
    return watch;
}

function disposeWatch(watch) {
    finishNotification(watch);
    watch.item.dispose();
    watches.delete(watch.root);
}

function logPathFor(root) {
    return path.join(root, RESULT_DIR, LOG_FILENAME);
}

/** Read whole lines only, so a chunk boundary can never land inside a UTF-8
 * sequence and a half-written line is never parsed as an action. */
function readNewLines(file, from, to) {
    const length = Math.min(to - from, MAX_READ_BYTES);
    if (length <= 0) {
        return { text: '', next: from };
    }
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(length);
        const read = fs.readSync(fd, buffer, 0, length, from);
        const raw = buffer.toString('utf8', 0, read);
        const cut = raw.lastIndexOf('\n');
        if (cut < 0) {
            return { text: '', next: from };
        }
        const complete = raw.slice(0, cut + 1);
        return { text: complete, next: from + Buffer.byteLength(complete, 'utf8') };
    } catch (error) {
        return { text: '', next: from };
    } finally {
        if (fd !== undefined) {
            fs.closeSync(fd);
        }
    }
}

function startNotification(watch, title) {
    watch.notifyPercent = 0;
    watch.notify = {};
    vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title, cancellable: false },
        (progress) => new Promise((resolve) => {
            watch.notify.progress = progress;
            watch.notify.resolve = resolve;
        })
    );
}

function reportNotification(watch, percent, message) {
    if (!watch.notify || !watch.notify.progress) {
        return;
    }
    // VS Code takes a delta, not an absolute position.
    const increment = Math.max(0, percent - watch.notifyPercent);
    watch.notifyPercent = percent;
    watch.notify.progress.report({ increment, message });
}

function finishNotification(watch) {
    if (watch.notify && watch.notify.resolve) {
        watch.notify.resolve();
    }
    watch.notify = null;
}

function refresh(watch) {
    const resultPath = path.join(watch.root, RESULT_DIR, RESULT_FILENAME);
    const logPath = logPathFor(watch.root);

    let recordStat;
    try {
        recordStat = fs.statSync(resultPath);
    } catch (error) {
        watch.item.hide();
        return;
    }
    if (recordStat.mtimeMs !== watch.recordMtime) {
        watch.recordMtime = recordStat.mtimeMs;
        const text = readText(resultPath);
        // The raw record feeds the tooltip; the parsed one decides the phase.
        watch.record = text === null ? null : parseJson(text);
        watch.result = text === null ? undefined : buildStatus.parseBuildResult(text);
    }
    const record = watch.record;

    // A new build rewrites the result file with a fresh start time and truncates
    // the log. Either signal retires the progress that belonged to the old build.
    // 'build_started_at' appears when a build that waited for the engine finally
    // starts compiling, which is also where its log silence starts to count: the
    // whole wait was spent next to the previous build's log, which never grows.
    const startedKey = record ? record.started_at + '|' + record.pid + '|' + (record.build_started_at || '') : '';
    if (startedKey !== watch.startedKey) {
        watch.startedKey = startedKey;
        watch.progress = NO_PROGRESS;
        watch.offset = 0;
        watch.finishedAt = 0;
        if (watch.tailing) {
            output.clear();
        }
    }

    // The log on disk during an engine wait is the previous build's. Reading it
    // would only put that build's action count back on screen, and its age says
    // nothing about this build: the wait is judged by its own heartbeat.
    const wait = engineWaitOf(record);
    let logSize = 0;
    let logModifiedMs;
    try {
        if (!wait) {
            const logStat = fs.statSync(logPath);
            logSize = logStat.size;
            logModifiedMs = logStat.mtimeMs;
        }
    } catch (error) {
        logSize = 0;
    }
    if (wait) {
        watch.offset = 0;
        watch.progress = NO_PROGRESS;
    }
    if (logSize < watch.offset) {
        // Truncated by a build that has not rewritten the record yet.
        watch.offset = 0;
        watch.progress = NO_PROGRESS;
        if (watch.tailing) {
            output.clear();
        }
    }
    if (logSize > watch.offset) {
        const chunk = readNewLines(logPath, watch.offset, logSize);
        if (chunk.text) {
            watch.progress = parseActions(chunk.text, watch.progress);
            if (watch.tailing) {
                output.append(chunk.text);
            }
        }
        watch.offset = chunk.next;
    }

    // When the log last changed is the build's latest sign of life: a build held
    // up before UnrealBuildTool prints its first action line (another build
    // holding its mutex) is told from a slow start by that, not by its age.
    const result = watch.result;
    const view = viewOf(result, watch.progress, Date.now(), {
        isWriterAlive: result ? writerAliveOf(result) : undefined,
        logModifiedMs,
        recordChangedMs: recordStat.mtimeMs,
    }, {
        stalledAfterMinutes: config().get('stalledAfterMinutes'),
        staleAfterMinutes: config().get('staleAfterMinutes'),
    });
    const phase = view ? view.phase : 'none';
    watch.phase = phase;

    if (phase === 'none') {
        watch.item.hide();
        finishNotification(watch);
        return;
    }

    // A finished build reports what it actually took rather than how long ago it
    // was; a wait counts from when it began. build-status.js has measured both.
    const rendered = describe(record, watch.progress, phase, view.elapsedMs / 1000, {
        barWidth: config().get('barWidth'),
        showTarget: config().get('showTarget'),
        // How long the build has shown no sign of moving: for a wait, its heartbeat.
        stillMinutes: typeof view.silentMs === 'number' ? view.silentMs / 60000 : 0,
    });

    // Keeping a finished result on screen is the default: it answers "did the
    // build the agent started actually pass?", which outlives the build itself.
    const keepSeconds = config().get('keepResultSeconds');
    if (!buildStatus.isLivePhase(phase) && keepSeconds > 0) {
        if (!watch.finishedAt) {
            watch.finishedAt = Date.now();
        }
        if (Date.now() - watch.finishedAt > keepSeconds * 1000) {
            watch.item.hide();
            finishNotification(watch);
            return;
        }
    }

    watch.item.text = rendered.text;
    watch.item.tooltip = rendered.tooltip;
    watch.item.command = {
        command: 'unrealBuildProgress.showLog',
        title: 'UE Build: Show Log',
        arguments: [watch.root],
    };
    watch.item.color = themeColor(rendered.color);
    watch.item.backgroundColor = themeColor(rendered.background);
    watch.item.show();

    if (config().get('showNotification') && phase === 'running') {
        if (!watch.notify) {
            startNotification(watch, 'Building ' + (record.build_target || 'UE'));
        }
        reportNotification(watch, rendered.percent, watch.progress.total > 0
            ? watch.progress.done + ' / ' + watch.progress.total
            : 'preparing');
    } else {
        finishNotification(watch);
    }
}

function poll() {
    const roots = projectRoots();
    for (const watch of Array.from(watches.values())) {
        if (!roots.includes(watch.root)) {
            disposeWatch(watch);
        }
    }
    roots.forEach((root, index) => {
        // Derived from the position rather than a running counter, so an entry
        // keeps its place when an earlier project has no build to report.
        refresh(watchFor(root, 1000 - index));
    });
}

function restartTimer() {
    if (timer) {
        clearInterval(timer);
    }
    const seconds = Math.max(0.25, config().get('pollSeconds'));
    timer = setInterval(poll, seconds * 1000);
}

/** Dump the whole log into the output channel and follow it from there.
 *
 * The offset is moved to the end of what was just dumped rather than left where
 * the progress reader had it, so the channel neither repeats nor skips a line
 * when the next poll appends.
 */
function showLog(root) {
    const target = typeof root === 'string' ? root : projectRoots()[0];
    if (!target) {
        vscode.window.showInformationMessage('No UE build has been recorded in this workspace yet.');
        return;
    }
    const logPath = logPathFor(target);
    let text;
    try {
        text = fs.readFileSync(logPath, 'utf8');
    } catch (error) {
        vscode.window.showWarningMessage('Could not read ' + logPath + ': ' + error.message);
        return;
    }
    for (const watch of watches.values()) {
        watch.tailing = false;
    }
    const watch = watchFor(target, 1000);
    watch.tailing = true;
    watch.offset = Buffer.byteLength(text, 'utf8');
    output.clear();
    output.append(text);
    output.show(true);
}

function openLogFile(root) {
    const target = typeof root === 'string' ? root : projectRoots()[0];
    if (!target) {
        vscode.window.showInformationMessage('No UE build has been recorded in this workspace yet.');
        return;
    }
    vscode.window.showTextDocument(vscode.Uri.file(logPathFor(target)), { preview: true });
}

async function activate(context) {
    // Loaded before anything polls: every refresh decides its phase through it.
    buildStatus = await loadBuildStatus();

    output = vscode.window.createOutputChannel('Unreal Build Log');
    context.subscriptions.push(output);
    currentAlignment = alignment();

    context.subscriptions.push(
        vscode.commands.registerCommand('unrealBuildProgress.showLog', showLog),
        vscode.commands.registerCommand('unrealBuildProgress.openLogFile', openLogFile),
        vscode.commands.registerCommand('unrealBuildProgress.refresh', poll)
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration('unrealBuildProgress')) {
                return;
            }
            // Alignment is fixed when an item is created, so a change to it can
            // only be applied by rebuilding every entry.
            if (alignment() !== currentAlignment) {
                currentAlignment = alignment();
                for (const watch of Array.from(watches.values())) {
                    disposeWatch(watch);
                }
            }
            restartTimer();
            poll();
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(poll)
    );

    context.subscriptions.push({
        dispose() {
            if (timer) {
                clearInterval(timer);
            }
            for (const watch of Array.from(watches.values())) {
                disposeWatch(watch);
            }
        },
    });

    restartTimer();
    poll();
}

function deactivate() {}

module.exports = {
    activate,
    deactivate,
    // Exposed for tests/verify_build_progress.js, which drives the pure parts
    // with a captured build log instead of a live editor, and reads back the
    // phase a refresh decided for a project.
    __test: {
        parseActions,
        renderBar,
        formatClock,
        describe,
        ACTION_LINE,
        phaseShownFor: (root) => (watches.has(root) ? watches.get(root).phase : 'none'),
    },
};
