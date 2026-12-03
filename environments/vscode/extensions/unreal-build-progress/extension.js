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
 */

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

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

// While build.py waits for another build to release the engine, it rewrites
// 'engine_wait.updated_at' on every poll (every 'heartbeat_seconds'). A wait whose
// heartbeat has not moved for this many missed beats is no longer believed. The
// floor covers one poll that spends its two coordination calls running into their
// 30-second timeouts on top of the sleep, which a healthy wait can do.
const WAIT_HEARTBEAT_MISSED_BEATS = 6;
const WAIT_HEARTBEAT_FLOOR_MINUTES = 3;

let output;
let timer;
let currentAlignment;

// Project root -> everything being tracked for it.
const watches = new Map();

function config() {
    return vscode.workspace.getConfiguration('unrealBuildProgress');
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return null;
    }
}

/** Is the process that wrote a 'running' record still there?
 *
 * build.py records its own PID precisely so a crashed build can be told from a
 * slow one: without this check, a build that died leaves 'running' on disk
 * forever and the bar spins for the rest of the session.
 */
function processAlive(pid) {
    if (!pid) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM means the PID is taken by a process this user cannot signal,
        // which for a liveness question is the same answer as alive.
        return error.code === 'EPERM';
    }
}

function minutesSince(isoString) {
    if (!isoString) {
        return null;
    }
    const started = Date.parse(isoString);
    if (Number.isNaN(started)) {
        return null;
    }
    return (Date.now() - started) / 60000;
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

/** How long the wait's heartbeat may stand still before the wait is doubted. */
function heartbeatLimitMinutes(wait) {
    const beatSeconds = wait && typeof wait.heartbeat_seconds === 'number' ? wait.heartbeat_seconds : 0;
    return Math.max(WAIT_HEARTBEAT_FLOOR_MINUTES, (beatSeconds * WAIT_HEARTBEAT_MISSED_BEATS) / 60);
}

/** Which of the display states this project is in.
 *
 * 'stalled' exists because a build waiting on UnrealBuildTool's mutex looks
 * exactly like one that has just started: the record says running, the process
 * is alive, and no action lines have been written yet. One was observed sitting
 * that way for 53 minutes while the status bar said 'Build starting' the whole
 * time. What separates the two is not elapsed time - a clean build can be
 * legitimately silent for minutes through UHT and makefile checks - but whether
 * the log is still growing.
 *
 * 'waiting' is the case where the build knows it is not compiling yet because
 * another build holds the engine, and has written that down. Its log cannot grow
 * until the wait ends, so log silence says nothing about it; what is checked
 * instead is that the wait is still being reported. waitSilentMinutes is how long
 * ago the wait's heartbeat last moved, or null when it cannot be measured.
 */
function phaseOf(record, alive, ageMinutes, staleAfterMinutes, stillMinutes, stalledAfterMinutes, waitSilentMinutes) {
    if (!record) {
        return 'none';
    }
    if (record.state === 'completed') {
        // Stopped on purpose, by the stop button or a stop request: not a failure
        // of the code, so it is not painted as one.
        if (record.cancelled) {
            return 'cancelled';
        }
        return record.succeeded ? 'ok' : 'failed';
    }
    if (record.state !== 'running') {
        return 'none';
    }
    // An unparseable timestamp gives no reason to doubt the record, so only a
    // known-old one is treated as a PID that has since been handed to something
    // else. Both conditions have to hold for the build to count as live.
    const stale = ageMinutes !== null && ageMinutes > staleAfterMinutes;
    const wait = engineWaitOf(record);
    if (wait) {
        if (!alive) {
            return 'interrupted';
        }
        // A heartbeat that is still moving proves life on its own - a dead
        // build.py cannot write it - so the age guard against reused PIDs only
        // matters once it has stopped. Without a measurement the record is taken
        // at its word, as for log silence below.
        const beating = typeof waitSilentMinutes !== 'number' || waitSilentMinutes < heartbeatLimitMinutes(wait);
        if (beating) {
            return 'waiting';
        }
        return stale ? 'interrupted' : 'stalled';
    }
    if (!alive || stale) {
        return 'interrupted';
    }
    const silent = typeof stillMinutes === 'number'
        && typeof stalledAfterMinutes === 'number'
        && stillMinutes >= stalledAfterMinutes;
    return silent ? 'stalled' : 'running';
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
    } else if (phase === 'ok') {
        text = '$(check) ' + label + 'Build ' + clock;
        color = 'descriptionForeground';
    } else if (phase === 'cancelled') {
        text = '$(debug-stop) ' + label + 'Build cancelled';
        color = 'descriptionForeground';
    } else if (phase === 'failed') {
        const errors = record && record.error_count ? record.error_count : 0;
        text = '$(error) ' + label + 'Build failed' + (errors ? ' ' + errors : '');
        background = 'statusBarItem.errorBackground';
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
    ok: 'Build succeeded',
    failed: 'Build failed',
    cancelled: 'Build cancelled',
    interrupted: 'Build interrupted (the build process is gone)',
    none: 'No build recorded',
};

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
    const lines = [HEADINGS[phase], ''];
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
            record: null,
            progress: { done: 0, total: 0, action: '' },
            startedKey: '',
            // Size of the log at the last poll, and when it was last seen to
            // change. A build whose log never reaches one byte still has a
            // "last grew" moment - the point we started watching it - so the
            // 0-byte case is measured like any other.
            logSize: -1,
            logGrewAt: 0,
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
        watch.record = readJson(resultPath);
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
        watch.progress = { done: 0, total: 0, action: '' };
        watch.offset = 0;
        watch.finishedAt = 0;
        watch.logSize = -1;
        watch.logGrewAt = Date.now();
        if (watch.tailing) {
            output.clear();
        }
    }

    // The log on disk during an engine wait is the previous build's. Reading it
    // would only put that build's action count back on screen.
    const wait = engineWaitOf(record);
    let logSize = 0;
    try {
        logSize = wait ? 0 : fs.statSync(logPath).size;
    } catch (error) {
        logSize = 0;
    }
    if (wait) {
        watch.offset = 0;
        watch.progress = { done: 0, total: 0, action: '' };
    }
    if (logSize < watch.offset) {
        // Truncated by a build that has not rewritten the record yet.
        watch.offset = 0;
        watch.progress = { done: 0, total: 0, action: '' };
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

    // Growth, not size, is the signal: a log that sits at the same length is
    // telling us nothing is being written, whether that length is 0 or 40 MB.
    if (logSize !== watch.logSize) {
        watch.logSize = logSize;
        watch.logGrewAt = Date.now();
    }
    const logStillMinutes = watch.logGrewAt ? (Date.now() - watch.logGrewAt) / 60000 : null;
    const waitSilentMinutes = wait ? minutesSince(wait.updated_at) : null;

    const alive = processAlive(record && record.pid);
    // Measured from when compiling started where the record says so, so a long
    // wait for the engine is not mistaken for a build old enough to distrust.
    const age = minutesSince(record && (record.build_started_at || record.started_at));
    const phase = phaseOf(record, alive, age, config().get('staleAfterMinutes'),
                          logStillMinutes, config().get('stalledAfterMinutes'), waitSilentMinutes);

    if (phase === 'none') {
        watch.item.hide();
        finishNotification(watch);
        return;
    }

    // Elapsed comes from the wall clock while running and from the recorded
    // duration afterwards, so a finished build reports what it actually took
    // rather than how long ago it was. A wait counts from when it began.
    let elapsed;
    if (phase === 'waiting') {
        const waited = minutesSince(wait.since || record.started_at);
        elapsed = waited === null ? 0 : waited * 60;
    } else if (phase === 'running' || phase === 'stalled') {
        elapsed = age === null ? 0 : age * 60;
    } else {
        elapsed = record.duration_seconds || (age === null ? 0 : age * 60);
    }

    const rendered = describe(record, watch.progress, phase, elapsed, {
        barWidth: config().get('barWidth'),
        showTarget: config().get('showTarget'),
        // A stalled wait is measured by its heartbeat, not by the log.
        stillMinutes: wait ? waitSilentMinutes : logStillMinutes,
    });

    // Keeping a finished result on screen is the default: it answers "did the
    // build the agent started actually pass?", which outlives the build itself.
    const keepSeconds = config().get('keepResultSeconds');
    if (phase !== 'running' && phase !== 'waiting' && keepSeconds > 0) {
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

function activate(context) {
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
    // with a captured build log instead of a live editor.
    __test: { parseActions, renderBar, formatClock, phaseOf, describe, heartbeatLimitMinutes, ACTION_LINE },
};
