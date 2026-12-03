// Check the build progress extension: manifest against implementation, the log
// parser against a real UBT log, and the phase table that decides whether a
// 'running' record on disk still means a build is running.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const { extensionDir } = require('./generated_extensions');
const EXT_DIR = extensionDir('unreal-build-progress');
// Optional: a directory holding UE projects, used to parse a real UBT log.
// Set UE_PROJECTS_ROOT to enable that part of the run; it is skipped otherwise.
const PROJECT_ROOT = process.env.UE_PROJECTS_ROOT || '';

const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf8');
const properties = manifest.contributes.configuration.properties;
// The project list a folder above its UE projects carries is unreal-task-bar's
// setting; this extension reads it too, so it is checked against that manifest.
const taskBarProperties = JSON.parse(fs.readFileSync(
    path.join(extensionDir('unreal-task-bar'), 'package.json'), 'utf8'
)).contributes.configuration.properties;

let failures = 0;
const fail = (msg) => { console.log('NG  ' + msg); failures++; };
const ok = (msg) => console.log('OK  ' + msg);

// extension.js requires 'vscode', which only exists inside the host. The stub is
// deliberately strict about configuration: every key the implementation reads has
// to be declared in the manifest, or the lookup throws instead of quietly
// yielding undefined.
const readKeys = new Set();
const disposables = [];
const statusItems = [];
const registered = [];
const handlers = {};

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
    if (request === 'vscode') return 'vscode';
    return originalResolve.call(this, request, ...args);
};
require.cache['vscode'] = {
    id: 'vscode',
    filename: 'vscode',
    loaded: true,
    exports: {
        StatusBarAlignment: { Left: 1, Right: 2 },
        ProgressLocation: { Notification: 15, Window: 10 },
        ThemeColor: function ThemeColor(id) { this.id = id; },
        Uri: { file: (p) => ({ fsPath: p }) },
        commands: {
            registerCommand: (id, handler) => { registered.push(id); handlers[id] = handler; return { dispose() {} }; },
            executeCommand: async () => {},
        },
        window: {
            createOutputChannel: () => ({
                append() {}, clear() {}, show() {}, appendLine() {}, dispose() {},
            }),
            createStatusBarItem: (alignment, priority) => {
                const item = { alignment, priority, shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} };
                statusItems.push(item);
                return item;
            },
            withProgress: async () => {},
            showInformationMessage: () => {},
            showWarningMessage: () => {},
            showErrorMessage: () => {},
            showTextDocument: () => {},
        },
        workspace: {
            workspaceFolders: undefined,
            getConfiguration: (section) => ({
                get(key) {
                    if (section === 'unrealTaskBar') {
                        const borrowed = taskBarProperties['unrealTaskBar.' + key];
                        if (!borrowed) throw new Error('undeclared unreal-task-bar setting read: ' + key);
                        return borrowed.default;
                    }
                    const declared = properties['unrealBuildProgress.' + key];
                    if (!declared) throw new Error('undeclared setting read: ' + key);
                    readKeys.add(key);
                    return declared.default;
                },
            }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
            onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
        },
    },
};

const extension = require(path.join(EXT_DIR, 'extension.js'));
const { parseActions, renderBar, formatClock, phaseOf, describe, heartbeatLimitMinutes, ACTION_LINE } = extension.__test;
ok('extension.js loads and exports activate/deactivate');

// 1. activate registers exactly the commands the manifest declares
extension.activate({ subscriptions: disposables });
const declared = manifest.contributes.commands.map((c) => c.command);
for (const id of declared) {
    if (!registered.includes(id)) fail('command declared but not registered: ' + id);
}
for (const id of registered) {
    if (!declared.includes(id)) fail('command registered but not declared: ' + id);
}
if (!failures) ok(declared.length + ' commands declared and registered');

// 2. a full refresh pass over a real project on this machine. This is what
//    exercises the file reading, the settings and the status bar entry together;
//    the pure checks below cannot reach any of it.
function findProject() {
    if (!fs.existsSync(PROJECT_ROOT)) return null;
    for (const name of fs.readdirSync(PROJECT_ROOT)) {
        const root = path.join(PROJECT_ROOT, name);
        if (fs.existsSync(path.join(root, 'Saved', 'UnrealToolbox', 'last-build.json'))) return root;
    }
    return null;
}
const project = findProject();
if (project) {
    require.cache['vscode'].exports.workspace.workspaceFolders = [{ uri: { fsPath: project } }];
    handlers['unrealBuildProgress.refresh']();
    const item = statusItems[statusItems.length - 1];
    if (!item || !item.shown) fail('a real build record produced no visible status bar entry');
    else if (!item.text || !item.tooltip) fail('the status bar entry has no text or tooltip');
    else ok('real project ' + path.basename(project) + ' renders as: ' + item.text);
} else {
    console.log('--  no UE project with a build record on this machine; refresh pass skipped');
}

// 4. the parser, against the real log this extension exists to read
const logFile = project ? path.join(project, 'Saved', 'UnrealToolbox', 'last-build.log') : null;
if (logFile && fs.existsSync(logFile)) {
    const text = fs.readFileSync(logFile, 'utf8');
    const parsed = parseActions(text, { done: 0, total: 0, action: '' });
    if (parsed.total <= 0) {
        // Not a failure on its own: a build still in its prologue has not emitted
        // the action graph yet, and an already-up-to-date build never emits one.
        // Only the fixture below can assert the format, because only it is fixed.
        console.log('--  the captured log has no [n/m] line yet (' + text.length + ' chars)');
    } else if (parsed.done > parsed.total) {
        fail('parsed ' + parsed.done + ' of ' + parsed.total + ' actions, which is impossible');
    } else if (!parsed.action) {
        fail('an action line was matched but its description came back empty');
    } else {
        ok('real log: ' + parsed.done + ' / ' + parsed.total + ' - ' + parsed.action);
    }
} else {
    console.log('--  no captured build log on this machine; parser checked against the fixture only');
}

// 5. the parser on a fixture, including the lines that must NOT count
const fixture = [
    'Determining max actions to execute in parallel (16 physical cores, 24 logical cores)',
    '[UAIP] Plugin \'Niagara\' => Enabled=True (source: .uproject explicit entry)',
    '[1/519] Compile [x64] Module.UAIPCore.1.cpp',
    '[2/519] Link [x64] UnrealEditor-UAIPCore.lib',
    '  [3/519] Compile [x64] Module.UAIPArtifacts.cpp',
    'Total time in Parallel executor: 512.34 seconds',
].join('\n');
const fromFixture = parseActions(fixture, { done: 0, total: 0, action: '' });
if (fromFixture.done !== 3 || fromFixture.total !== 519) {
    fail('fixture parsed as ' + fromFixture.done + '/' + fromFixture.total + ', expected 3/519');
} else if (fromFixture.action !== 'Compile [x64] Module.UAIPArtifacts.cpp') {
    fail('fixture action came back as: ' + fromFixture.action);
} else {
    ok('fixture parses to 3/519 and ignores the [UAIP] plugin lines');
}
// A plugin tag line is the shape most likely to be mistaken for progress.
if (ACTION_LINE.test('[UAIP] Plugin \'Niagara\' => Enabled=True')) {
    fail('the action pattern matches a [UAIP] plugin line');
} else {
    ok('the action pattern rejects bracketed non-progress lines');
}
// A chunk with no action lines must leave the previous count alone rather than
// resetting the bar to zero between polls.
const carried = parseActions('Nothing to see here\n', fromFixture);
if (carried.done !== 3 || carried.total !== 519) fail('a chunk without action lines reset the progress');
else ok('a chunk without action lines carries the previous count forward');

// 6. the phase table. The case that matters is a record left saying 'running' by
//    a build that died: without the liveness check the bar spins forever.
const running = { state: 'running', pid: 1, succeeded: false };
const completed = (succeeded) => ({ state: 'completed', succeeded });
const cases = [
    ['live process, fresh record', phaseOf(running, true, 3, 240), 'running'],
    ['live process, older than the stale window', phaseOf(running, true, 900, 240), 'interrupted'],
    ['dead process', phaseOf(running, false, 3, 240), 'interrupted'],
    ['unparseable timestamp, live', phaseOf(running, true, null, 240), 'running'],
    ['completed and succeeded', phaseOf(completed(true), false, 3, 240), 'ok'],
    ['completed and failed', phaseOf(completed(false), false, 3, 240), 'failed'],
    // A stopped build also reports succeeded: false, but it is not a code failure.
    ['completed and cancelled', phaseOf({ ...completed(false), cancelled: true }, false, 3, 240), 'cancelled'],
    ['no record at all', phaseOf(null, false, null, 240), 'none'],
    // The 53-minute case: record says running, process is alive, and the log has
    // not grown. Before 'stalled' existed this rendered as 'Build starting' for
    // the whole wait, which is why nobody could tell it apart from a slow start.
    ['live, log silent past the window', phaseOf(running, true, 60, 240, 53, 10), 'stalled'],
    ['live, log silent but inside the window', phaseOf(running, true, 60, 240, 4, 10), 'running'],
    ['live, log silent exactly at the window', phaseOf(running, true, 60, 240, 10, 10), 'stalled'],
    // A build that never writes a byte still has a measured silence, so the
    // 0-byte log the incident left behind is not a special case.
    ['silence beats a missing action count', phaseOf(running, true, 1, 240, 30, 10), 'stalled'],
    // Liveness still decides first: a dead process is interrupted, not stalled.
    ['dead process with a silent log', phaseOf(running, false, 3, 240, 99, 10), 'interrupted'],
    // Without a measurement the old behaviour stands rather than guessing.
    ['no silence measurement', phaseOf(running, true, 3, 240, null, 10), 'running'],
];

// 6b. the engine wait. build.py writes 'engine_wait' while another build holds
//     the engine and rewrites its heartbeat every poll. The incident this covers:
//     a build waited 30+ minutes for another project and was shown as stalled
//     the whole time, which read as a broken lease.
const waitingRecord = {
    state: 'running', pid: 1, started_at: '2026-10-13T01:15:00+09:00',
    engine_wait: { since: '2026-10-13T01:15:01+09:00', updated_at: '2026-10-13T01:40:00+09:00', heartbeat_seconds: 20 },
};
const afterWait = { state: 'running', pid: 1, build_started_at: '2026-10-13T01:45:00+09:00', engine_wait_seconds: 1799 };
cases.push(
    // Log silence is ignored while waiting: the log cannot grow until the wait ends.
    ['waiting, heartbeat fresh, log silent for 30 min', phaseOf(waitingRecord, true, 30, 240, 30, 10, 0.3), 'waiting'],
    ['waiting, process dead', phaseOf(waitingRecord, false, 30, 240, 30, 10, 0.3), 'interrupted'],
    // The heartbeat stopped while the PID still answers: the wait is no longer
    // believed, but nothing says the process is gone.
    ['waiting, heartbeat stopped', phaseOf(waitingRecord, true, 30, 240, 30, 10, 5), 'stalled'],
    ['waiting, heartbeat stopped and the record is old', phaseOf(waitingRecord, true, 300, 240, 30, 10, 5), 'interrupted'],
    // A moving heartbeat proves life, so a wait longer than the stale window is
    // still a wait rather than a PID suspected of reuse.
    ['waiting longer than the stale window', phaseOf(waitingRecord, true, 300, 240, 300, 10, 0.3), 'waiting'],
    ['waiting, heartbeat unmeasurable', phaseOf(waitingRecord, true, 30, 240, 30, 10, null), 'waiting'],
    // After the wait, silence is a stall again - measured from when compiling started.
    ['after the wait, log silent past the window', phaseOf(afterWait, true, 15, 240, 15, 10), 'stalled'],
    ['after the wait, log silent inside the window', phaseOf(afterWait, true, 2, 240, 2, 10), 'running'],
    ['after the wait, process dead', phaseOf(afterWait, false, 2, 240, 2, 10), 'interrupted'],
    // A record from before the wait existed has no 'engine_wait' and behaves as it
    // always did, whatever heartbeat value a caller passes.
    ['old record, silent log, heartbeat argument ignored', phaseOf(running, true, 60, 240, 53, 10, 0.1), 'stalled'],
    // Only a running record can be waiting; a finished one that kept the block is finished.
    ['completed record that still carries a wait', phaseOf(Object.assign({}, waitingRecord, { state: 'completed', succeeded: true }), false, 3, 240, null, 10, 99), 'ok'],
);
if (heartbeatLimitMinutes({ heartbeat_seconds: 20 }) !== 3) fail('a 20s heartbeat should be doubted after the 3-minute floor');
else if (heartbeatLimitMinutes({ heartbeat_seconds: 60 }) !== 6) fail('a 60s heartbeat should be doubted after six missed beats');
else if (heartbeatLimitMinutes({}) !== 3) fail('a wait that states no heartbeat should fall back to the floor');
else ok('heartbeat limit is six missed beats, never under three minutes');
let phaseFailures = 0;
for (const [label, actual, expected] of cases) {
    if (actual !== expected) { fail(label + ': got ' + actual + ', expected ' + expected); phaseFailures++; }
}
if (!phaseFailures) ok(cases.length + ' phase cases resolve as expected');

// 7. rendering
if (renderBar(0, 10) !== '░'.repeat(10)) fail('renderBar(0) is not empty');
if (renderBar(100, 10) !== '█'.repeat(10)) fail('renderBar(100) is not full');
if (renderBar(50, 10).length !== 10) fail('renderBar does not keep a constant width');
if (renderBar(250, 10) !== '█'.repeat(10)) fail('renderBar does not clamp above 100');
if (renderBar(50, 0) !== '') fail('a width of 0 should render no bar');
ok('renderBar clamps, keeps its width, and honours a width of 0');

if (formatClock(59) !== '0:59') fail('formatClock(59) = ' + formatClock(59));
if (formatClock(3599) !== '59:59') fail('formatClock(3599) = ' + formatClock(3599));
if (formatClock(3600) !== '1:00:00') fail('formatClock(3600) = ' + formatClock(3600));
ok('formatClock rolls over to hours only past 3600s');

const options = { barWidth: 10, showTarget: false };
const record = {
    state: 'running', pid: 1, build_target: 'UAIPPluginEditor', platform: 'Win64',
    configuration: 'Development', engine: '5.8 (++UE5+Release-5.8)', coordinated: true,
};
const live = describe(record, { done: 312, total: 519, action: 'Compile [x64] Foo.cpp' }, 'running', 300, options);
if (!live.text.includes('$(sync~spin)')) fail('a running build has no spinner');
if (!live.text.includes('60%')) fail('312/519 did not render as 60%: ' + live.text);
if (!live.tooltip.includes('312 / 519')) fail('the tooltip omits the action count');
if (!live.tooltip.includes('lease: held')) fail('the tooltip omits the build-train role');
ok('running render: ' + live.text);

const preparing = describe(record, { done: 0, total: 0, action: '' }, 'running', 42, options);
if (!preparing.text.includes('Build starting')) fail('the pre-action phase does not say so: ' + preparing.text);
if (preparing.text.includes('%')) fail('the pre-action phase shows a percentage it cannot know');
ok('pre-action render: ' + preparing.text);

const failed = describe({ state: 'completed', succeeded: false, error_count: 3 }, { done: 0, total: 0, action: '' }, 'failed', 480, options);
if (failed.background !== 'statusBarItem.errorBackground') fail('a failed build is not painted as an error');
if (!failed.text.includes('3')) fail('a failed build does not show its error count: ' + failed.text);
ok('failed render: ' + failed.text);

const interrupted = describe(record, { done: 10, total: 519, action: '' }, 'interrupted', 60, options);
if (interrupted.background !== 'statusBarItem.warningBackground') fail('an interrupted build is not painted as a warning');
if (interrupted.text.includes('$(sync~spin)')) fail('an interrupted build still spins');
ok('interrupted render: ' + interrupted.text);

const stalled = describe(record, { done: 0, total: 0, action: '' }, 'stalled', 3180,
                         Object.assign({}, options, { stillMinutes: 53 }));
if (stalled.text.includes('$(sync~spin)')) fail('a stalled build still spins');
if (!stalled.text.includes('stalled')) fail('a stalled build does not say so');
if (!stalled.text.includes('53')) fail('a stalled build does not report how long it has been silent');
if (stalled.background !== 'statusBarItem.warningBackground') fail('a stalled build is not painted as a warning');
// The reason is not knowable from here, so it must not be asserted.
for (const guess of ['mutex', 'UnrealBuildTool', 'waiting for']) {
    if ((stalled.text + stalled.tooltip).includes(guess)) fail('the stalled display guesses a reason: ' + guess);
}
if (!stalled.tooltip.includes('no log output for 53 minutes')) fail('the tooltip does not state the measurement');
ok('stalled render: ' + stalled.text);

const now = Date.parse('2026-10-13T01:40:13+09:00');
const waitingForRender = Object.assign({}, record, {
    engine_wait: {
        since: '2026-10-13T01:15:00+09:00', updated_at: '2026-10-13T01:40:00+09:00', heartbeat_seconds: 20,
        holder: 'session-b037', holder_purpose: 'UnrealBuildTool (UE_5.8)',
        holder_expires_at: '2026-10-13T01:59:00+09:00', holder_project_root: 'D:/Projects/Sample',
        holder_progress: { done: 312, total: 519, action: 'Compile [x64] Foo.cpp', updated_at: '2026-10-13T01:39:50+09:00' },
    },
});
const waiting = describe(waitingForRender, { done: 0, total: 0, action: '' }, 'waiting', 25 * 60 + 13,
                         Object.assign({}, options, { now }));
if (waiting.text !== '$(clock) Waiting for engine 25m') fail('the wait renders as: ' + waiting.text);
if (waiting.background || waiting.color) fail('a wait is painted as if something were wrong');
if (!waiting.tooltip.includes('UnrealBuildTool (UE_5.8)')) fail('the wait tooltip omits the holder\'s purpose');
if (!waiting.tooltip.includes('holder lease expires:') || !waiting.tooltip.includes('in 19 min')) {
    fail('the wait tooltip omits the holder\'s lease expiry:\n' + waiting.tooltip);
}
if (!waiting.tooltip.includes('D:/Projects/Sample')) fail('the wait tooltip omits the holder\'s project');
if (!waiting.tooltip.includes('holder progress: 312 / 519')) fail('the wait tooltip omits the holder\'s progress');
if (waiting.tooltip.includes('stalled')) fail('the wait tooltip calls it stalled');
ok('waiting render: ' + waiting.text);

const bareWait = describe(Object.assign({}, record, { engine_wait: { since: '2026-10-13T01:15:00+09:00' } }),
                          { done: 0, total: 0, action: '' }, 'waiting', 60, Object.assign({}, options, { now }));
if (!bareWait.tooltip.includes('holder: unknown')) fail('a wait without a holder record does not say so');
if (bareWait.tooltip.includes('holder progress')) fail('a wait without a holder project invents progress');
ok('a wait without holder details renders without guessing them');

const stalledWait = describe(waitingForRender, { done: 0, total: 0, action: '' }, 'stalled', 1800,
                             Object.assign({}, options, { stillMinutes: 5, now }));
if (stalledWait.background !== 'statusBarItem.warningBackground') fail('a stalled wait is not painted as a warning');
if (!stalledWait.tooltip.includes('the wait for the engine has not been updated for 5 minutes')) {
    fail('a stalled wait does not say what stopped:\n' + stalledWait.tooltip);
}
if (stalledWait.tooltip.includes('no log output')) fail('a stalled wait blames the log, which was never expected to grow');
ok('stalled wait render: ' + stalledWait.text);

const builtAfterWait = describe(Object.assign({}, record, { engine_wait_seconds: 1500 }),
                                { done: 10, total: 519, action: '' }, 'running', 60, options);
if (!builtAfterWait.tooltip.includes('waited for the engine: 25:00')) fail('a build that waited does not say how long');
ok('a build that waited reports the wait in its tooltip');

// 7b. the refresh pass across a wait, on a project written here. The pure checks
//     cannot see what refresh does with the files: that it leaves the previous
//     build's log alone while waiting, and switches over when compiling starts.
const os = require('os');
const tempProject = fs.mkdtempSync(path.join(os.tmpdir(), 'ubp-wait-'));
const tempResultDir = path.join(tempProject, 'Saved', 'UnrealToolbox');
fs.mkdirSync(tempResultDir, { recursive: true });
const tempRecord = path.join(tempResultDir, 'last-build.json');
const tempLog = path.join(tempResultDir, 'last-build.log');
let recordStamp = Date.now() / 1000 - 100;
function writeRecord(payload) {
    fs.writeFileSync(tempRecord, JSON.stringify(payload));
    // refresh only re-reads the record when its mtime moves, and two writes inside
    // one timer tick would otherwise look like one.
    recordStamp += 1;
    fs.utimesSync(tempRecord, recordStamp, recordStamp);
}
try {
    const isoNow = new Date().toISOString();
    fs.writeFileSync(tempLog, '[500/519] Compile [x64] FromThePreviousBuild.cpp\n');
    writeRecord({
        state: 'running', pid: process.pid, started_at: isoNow, build_target: 'WaitEditor',
        engine_wait: { since: isoNow, updated_at: isoNow, heartbeat_seconds: 20, holder_purpose: 'UnrealBuildTool (UE_5.8)' },
    });
    require.cache['vscode'].exports.workspace.workspaceFolders = [{ uri: { fsPath: tempProject } }];
    handlers['unrealBuildProgress.refresh']();
    const waitItem = statusItems[statusItems.length - 1];
    if (!waitItem.shown || !waitItem.text.includes('Waiting for engine')) fail('refresh did not show the wait: ' + waitItem.text);
    else if (waitItem.tooltip.includes('500 / 519')) fail('refresh showed the previous build\'s progress during the wait');
    else ok('refresh shows the wait and ignores the previous build\'s log: ' + waitItem.text);

    // The lease is taken: the wait is dropped, compiling starts, the log restarts.
    fs.writeFileSync(tempLog, '');
    writeRecord({
        state: 'running', pid: process.pid, started_at: isoNow, build_target: 'WaitEditor',
        build_started_at: new Date().toISOString(), engine_wait_seconds: 0.5,
    });
    handlers['unrealBuildProgress.refresh']();
    if (!waitItem.text.includes('Build starting')) fail('refresh did not leave the wait once compiling started: ' + waitItem.text);
    else ok('refresh switches to the build once compiling starts: ' + waitItem.text);

    // Skipping the log was only for the wait: the new build's lines are read.
    fs.writeFileSync(tempLog, '[7/519] Compile [x64] Now.cpp\n');
    handlers['unrealBuildProgress.refresh']();
    if (!waitItem.tooltip.includes('7 / 519')) fail('refresh does not read the log once compiling has started');
    else ok('refresh reads the new log after the wait');
} finally {
    require.cache['vscode'].exports.workspace.workspaceFolders = undefined;
    handlers['unrealBuildProgress.refresh']();
    fs.rmSync(tempProject, { recursive: true, force: true });
}

// 3. every declared setting is actually read, and every read one is declared
//    (the stub throws on the second case, so reaching here proves it). Checked
//    after the refresh pass over the temporary project, which runs on every
//    machine; the real-project pass above only runs where UE_PROJECTS_ROOT is set.
for (const key of Object.keys(properties)) {
    const short = key.replace('unrealBuildProgress.', '');
    if (!readKeys.has(short)) fail('setting declared but never read: ' + key);
}
if (readKeys.size) ok(readKeys.size + ' settings read, all declared in the manifest');

// 8. tear the extension down again; a leaked interval keeps the host awake
for (const disposable of disposables) {
    if (disposable && typeof disposable.dispose === 'function') disposable.dispose();
}
ok('activate/dispose round-trips without throwing');

console.log(failures ? '\n' + failures + ' FAILURES' : '\nALL OK');
process.exit(failures ? 1 : 0);
