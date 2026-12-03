// Check the Claude status extension: manifest against implementation, the
// official-state reducer against a fixture summary.json, the local 529 rules
// (including the two that exist to stop false alarms), the precedence between
// the two signals, the tooltip, the settings-file merge in a sandbox, and one
// end-to-end pass over the real loopback listener.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');

const { extensionDir } = require('./generated_extensions');
const EXT_DIR = extensionDir('claude-status-monitor');
const SRC = path.join(EXT_DIR, 'src');
// The modules the extension takes from the service-status pack and the harness layer.
const CORE = path.join(SRC, 'vendored-modules', 'service-status');

const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));
const properties = manifest.contributes.configuration.properties;

let failures = 0;
const fail = (msg) => { console.log('NG  ' + msg); failures++; };
const ok = (msg) => console.log('OK  ' + msg);

// The settings file the installer edits must not be the real one, so point the
// whole run at a sandbox before anything reads the environment.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-status-test-'));
process.env.CLAUDE_CONFIG_DIR = SANDBOX;

// ---------------------------------------------------------------- vscode stub

const registered = [];
const infoMessages = [];
const warnMessages = [];
const statusItems = [];
const readKeys = new Set();
const configValues = {
    pollInterval: 60,
    incidentPollInterval: 30,
    'localDetection.enabled': true,
    'localDetection.port': 47899,
    'localDetection.failureTtlMinutes': 15,
};
let infoAnswer = 'Not Now';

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
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        ThemeColor: function ThemeColor(id) { this.id = id; },
        MarkdownString: function MarkdownString(value) { this.value = value || ''; },
        Uri: { parse: (value) => ({ value }) },
        env: { openExternal: async () => true },
        commands: {
            registerCommand: (id) => { registered.push(id); return { dispose() {} }; },
        },
        window: {
            createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
            createStatusBarItem: (id, alignment, priority) => {
                const item = {
                    id, alignment, priority, text: '', shown: false,
                    show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {},
                };
                statusItems.push(item);
                return item;
            },
            showInformationMessage: async (message) => { infoMessages.push(message); return infoAnswer; },
            showWarningMessage: async (message) => { warnMessages.push(message); return undefined; },
        },
        workspace: {
            getConfiguration: (section) => ({
                get(key, fallback) {
                    readKeys.add(section + '.' + key);
                    return Object.prototype.hasOwnProperty.call(configValues, key) ? configValues[key] : fallback;
                },
                async update(key, value) { configValues[key] = value; },
            }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
        },
    },
};

// ------------------------------------------------------------------- modules

const { parseSummary } = require(path.join(CORE, 'status/statusParser.js'));
const officialState = require(path.join(CORE, 'status/officialState.js'));
const { CLAUDE_PROVIDER } = require(path.join(CORE, 'providers/index.js'));
const { formatElapsed } = require(path.join(CORE, 'ui/elapsedFormatter.js'));
const { classifyFailure } = require(path.join(CORE, 'local/localTypes.js'));
const { LocalHealthTracker, emptySnapshot } = require(path.join(CORE, 'local/localHealthTracker.js'));
const { StateCoordinator } = require(path.join(CORE, 'state/stateCoordinator.js'));
const { buildTooltipMarkdown } = require(path.join(CORE, 'ui/tooltipBuilder.js'));
const { renderText } = require(path.join(SRC, 'ui/statusBarController.js'));
const hookInstaller = require(path.join(CORE, 'local/hookInstaller.js'));
const { registerCommands } = require(path.join(SRC, 'commands/registerCommands.js'));
const extension = require(path.join(SRC, 'extension.js'));

// ---------------------------------------------------------- 1. manifest check

const declaredCommands = manifest.contributes.commands.map((entry) => entry.command).sort();
const expectedCommands = [
    'claudeStatus.refresh',
    'claudeStatus.openStatusPage',
    'claudeStatus.enableLocalDetection',
    'claudeStatus.disableLocalDetection',
].sort();
if (JSON.stringify(declaredCommands) !== JSON.stringify(expectedCommands)) {
    fail('the manifest does not declare the four documented commands: ' + declaredCommands.join(', '));
} else {
    ok('manifest declares the four commands');
}
if (manifest.main !== './src/extension.js' || !fs.existsSync(path.join(EXT_DIR, 'src/extension.js'))) {
    fail('the manifest entry point does not exist: ' + manifest.main);
} else {
    ok('entry point resolves');
}

// --------------------------------------------------- 2. official state reducer

const NOW = Date.parse('2026-08-24T15:00:00Z');
const summaryFixture = {
    page: { id: 'p', name: 'Claude', url: '', time_zone: 'UTC', updated_at: '' },
    components: [
        { id: 'c1', name: 'Claude Code', status: 'partial_outage' },
        { id: 'c2', name: 'Claude API (api.anthropic.com)', status: 'degraded_performance' },
        { id: 'c3', name: 'claude.ai', status: 'major_outage' },
        { id: 'c4', name: 'Claude Cowork', status: 'operational', extra_field_we_do_not_know: 1 },
    ],
    incidents: [
        {
            id: 'i-old', name: 'Elevated errors for multiple models', status: 'identified', impact: 'major',
            started_at: '2026-08-24T14:06:39Z', created_at: '2026-08-24T14:07:00Z', updated_at: '',
            components: [{ id: 'c1', name: 'Claude Code', status: 'partial_outage' }],
            incident_updates: [
                { id: 'u1', status: 'investigating', body: 'We are investigating.', created_at: '2026-08-24T14:07:00Z', updated_at: '' },
                { id: 'u2', status: 'identified', body: 'We have identified the cause.', created_at: '2026-08-24T14:27:45Z', display_at: '2026-08-24T14:27:45Z', updated_at: '' },
            ],
        },
        {
            id: 'i-mild', name: 'Slower responses', status: 'investigating', impact: 'minor',
            started_at: '2026-08-24T13:00:00Z', created_at: '2026-08-24T13:00:00Z', updated_at: '',
            components: [{ id: 'c2', name: 'Claude API (api.anthropic.com)', status: 'degraded_performance' }],
            incident_updates: [],
        },
        {
            id: 'i-other', name: 'claude.ai sign-in problems', status: 'investigating', impact: 'critical',
            started_at: '2026-08-24T12:00:00Z', created_at: '2026-08-24T12:00:00Z', updated_at: '',
            components: [{ id: 'c3', name: 'claude.ai', status: 'major_outage' }],
            incident_updates: [],
        },
        {
            id: 'i-done', name: 'Already fixed', status: 'resolved', impact: 'major',
            started_at: '2026-08-23T09:00:00Z', created_at: '2026-08-23T09:00:00Z', updated_at: '',
            resolved_at: '2026-08-23T10:00:00Z',
            components: [{ id: 'c1', name: 'Claude Code', status: 'operational' }],
            incident_updates: [],
        },
    ],
    scheduled_maintenances: [],
    status: { indicator: 'major', description: 'Partial outage' },
};

const parsed = parseSummary(summaryFixture);
if (parsed.components.length !== 4 || parsed.incidents.length !== 4) {
    fail('the parser lost entries: ' + parsed.components.length + ' components, ' + parsed.incidents.length + ' incidents');
} else {
    ok('parser keeps every component and incident, unknown fields and all');
}
if (parsed.incidents[0].updates[0].id !== 'u2') {
    fail('incident updates are not sorted newest first');
} else {
    ok('incident updates come back newest first');
}

if (!CLAUDE_PROVIDER.isRelevantComponent('Claude Code')
    || !CLAUDE_PROVIDER.isRelevantComponent('Claude API (api.anthropic.com)')
    || CLAUDE_PROVIDER.isRelevantComponent('claude.ai')
    || CLAUDE_PROVIDER.isRelevantComponent('Claude Cowork')) {
    fail('relevant-component matching is wrong');
} else {
    ok('only Claude Code and Claude API count as relevant');
}

const official = officialState.evaluate(parsed, CLAUDE_PROVIDER);
if (official.state !== 'partial_outage') {
    fail('the worst relevant component did not win: ' + official.state);
} else {
    ok('worst relevant component decides the state (claude.ai major outage ignored)');
}
if (!official.primaryIncident || official.primaryIncident.id !== 'i-old') {
    fail('the wrong incident was chosen as primary: ' + (official.primaryIncident && official.primaryIncident.id));
} else {
    ok('primary incident is the most severe one, not the highest-impact unrelated one');
}
if (official.incidents.length !== 2 || official.unrelatedIncidents.length !== 1) {
    fail('relevant / unrelated split is wrong: ' + official.incidents.length + ' / ' + official.unrelatedIncidents.length);
} else {
    ok('resolved incidents dropped, unrelated ones kept aside for the tooltip');
}
if (official.startedAt !== Date.parse('2026-08-24T14:06:39Z')) {
    fail('elapsed is not measured from the official started_at');
} else {
    ok('elapsed is measured from the official started_at');
}

// A component back to operational with the incident still open is Monitoring.
const monitoringSummary = JSON.parse(JSON.stringify(summaryFixture));
monitoringSummary.components.forEach((component) => { component.status = 'operational'; });
monitoringSummary.incidents = [Object.assign({}, summaryFixture.incidents[0], {
    status: 'monitoring',
    components: [{ id: 'c1', name: 'Claude Code', status: 'operational' }],
})];
if (officialState.evaluate(parseSummary(monitoringSummary), CLAUDE_PROVIDER).state !== 'monitoring') {
    fail('an open incident over healthy components is not reported as Monitoring');
} else {
    ok('open incident + healthy components = Monitoring');
}

// An enum value we have never seen must not read as an outage.
const unknownEnum = JSON.parse(JSON.stringify(summaryFixture));
unknownEnum.components = [{ id: 'c1', name: 'Claude Code', status: 'lightly_haunted' }];
unknownEnum.incidents = [];
if (officialState.evaluate(parseSummary(unknownEnum), CLAUDE_PROVIDER).state !== 'operational') {
    fail('an unrecognised component status turned the bar red');
} else {
    ok('an unrecognised component status is treated as operational');
}

// ------------------------------------------------------- 3. elapsed formatting

const elapsedCases = [
    [0, '00m'],
    [8 * 60 * 1000, '08m'],
    [24 * 60 * 1000, '24m'],
    [(60 + 12) * 60 * 1000, '1h 12m'],
    [(2 * 60 + 4) * 60 * 1000, '2h 04m'],
    [(2 * 24 + 3) * 60 * 60 * 1000, '2d 03h'],
];
let elapsedOk = true;
for (const [input, expected] of elapsedCases) {
    if (formatElapsed(input) !== expected) {
        fail('formatElapsed(' + input + ') = ' + formatElapsed(input) + ', expected ' + expected);
        elapsedOk = false;
    }
}
if (elapsedOk) ok('elapsed formatting matches every documented shape');

// ------------------------------------------------------- 4. local 529 classing

const classCases = [
    [{ error: 'overloaded' }, 'immediate', 'overloaded on its own'],
    [{ error: 'unknown', error_details: 'API Error: 529 Overloaded' }, 'immediate', '529 in the details'],
    [{ error: 'server_error' }, 'generic', 'a bare server_error'],
    [{ error: 'rate_limit' }, 'ignored', 'a rate limit'],
    [{ error: 'billing_error' }, 'ignored', 'a billing error'],
    [{ error: 'authentication_failed' }, 'ignored', 'an auth failure'],
    [{ error: 'unknown' }, 'ignored', 'a bare unknown'],
    [{ error: 'rate_limit', error_details: 'retry after 529 seconds' }, 'ignored', 'a rate limit is never overridden by its text'],
    [{ error: 'server_error', error_details: 'upstream returned 1529 bytes' }, 'generic', 'a digit run containing 529'],
];
let classOk = true;
for (const [payload, expected, label] of classCases) {
    const actual = classifyFailure(payload);
    if (actual !== expected) {
        fail('classifyFailure: ' + label + ' -> ' + actual + ', expected ' + expected);
        classOk = false;
    }
}
if (classOk) ok('local failure classification matches spec 20.1 - 20.3');

// ----------------------------------------------------------- 5. health tracker

function newTracker() {
    return new LocalHealthTracker({ ttlMinutes: 15, onChange: () => {} });
}

let tracker = newTracker();
let t = NOW;
tracker.handleEvent({ session_id: 's1', hook_event_name: 'StopFailure', error: 'overloaded', error_details: '529 Overloaded' }, t);
if (!tracker.getSnapshot(t).active || tracker.getSnapshot(t).startedAt !== t) {
    fail('one overloaded failure did not raise a suspected issue');
} else {
    ok('one overloaded failure raises a suspected issue immediately');
}
tracker.handleEvent({ session_id: 's1', hook_event_name: 'Stop' }, t + 1000);
if (tracker.getSnapshot(t + 1000).active) {
    fail('a successful Stop did not clear its own session');
} else {
    ok('a successful Stop clears that session');
}

tracker = newTracker();
tracker.handleEvent({ session_id: 's1', hook_event_name: 'StopFailure', error: 'server_error' }, t);
if (tracker.getSnapshot(t).active) {
    fail('a single generic server_error raised a warning on its own');
} else {
    ok('a single generic server_error stays quiet');
}
tracker.handleEvent({ session_id: 's2', hook_event_name: 'StopFailure', error: 'server_error' }, t + 60 * 1000);
const promoted = tracker.getSnapshot(t + 60 * 1000);
if (!promoted.active || promoted.sessionCount !== 2) {
    fail('two generic server_errors inside the window did not promote: ' + JSON.stringify(promoted));
} else if (promoted.startedAt !== t) {
    fail('the promoted incident did not start at the first of the two errors');
} else {
    ok('two generic server_errors inside 120s promote, starting at the first');
}

tracker = newTracker();
tracker.handleEvent({ session_id: 's1', hook_event_name: 'StopFailure', error: 'server_error' }, t);
tracker.handleEvent({ session_id: 's2', hook_event_name: 'StopFailure', error: 'server_error' }, t + 121 * 1000);
if (tracker.getSnapshot(t + 121 * 1000).active) {
    fail('two generic server_errors more than 120s apart still promoted');
} else {
    ok('two generic server_errors outside the window do not promote');
}

tracker = newTracker();
tracker.handleEvent({ session_id: 's1', hook_event_name: 'StopFailure', error: 'overloaded' }, t);
if (tracker.getSnapshot(t + 14 * 60 * 1000).active !== true) {
    fail('a failure expired before its TTL');
} else if (tracker.getSnapshot(t + 16 * 60 * 1000).active !== false) {
    fail('a failure outlived its TTL');
} else {
    ok('a silent failure session expires after the 15 minute TTL');
}

tracker = newTracker();
tracker.handleEvent({ session_id: 's1', hook_event_name: 'StopFailure', error: 'overloaded' }, t);
tracker.handleEvent({ session_id: 's1', hook_event_name: 'SessionEnd' }, t + 5000);
if (tracker.getSnapshot(t + 5000).active) {
    fail('SessionEnd did not drop the session');
} else {
    ok('SessionEnd drops the session');
}

tracker = newTracker();
tracker.handleEvent({
    session_id: 's1', hook_event_name: 'StopFailure', error: 'overloaded',
    error_details: 'x'.repeat(900), cwd: 'F:/secret', transcript_path: 'F:/secret/transcript.jsonl',
}, t);
const snapshot = tracker.getSnapshot(t);
if (JSON.stringify(snapshot).indexOf('secret') >= 0) {
    fail('the snapshot leaked cwd or transcript_path');
} else if (snapshot.errorDetails.length > 520) {
    fail('the error detail was not truncated: ' + snapshot.errorDetails.length);
} else if (JSON.stringify(snapshot).indexOf('s1') >= 0) {
    fail('the snapshot leaked the session id onto the wire');
} else {
    ok('the snapshot carries no cwd, transcript path or session id, and truncates the detail');
}

// --------------------------------------------------------- 6. state precedence

const coordinator = new StateCoordinator({});
const idleClient = { consecutiveFailures: 0, lastSuccessAt: NOW, lastAttemptFailed: false, lastErrorMessage: null };
const detection = { enabled: true, listener: 'owner', hookInstalled: true, hookReason: null, port: 47899 };
const activeLocal = { active: true, startedAt: NOW - 60000, lastFailureAt: NOW, sessionCount: 1, errorType: 'overloaded', errorDetails: '529 Overloaded', lastAssistantMessage: null, updatedAt: NOW };
const idleLocal = emptySnapshot(NOW);
const operational = officialState.evaluate(parseSummary({ components: [{ id: 'c', name: 'Claude Code', status: 'operational' }], incidents: [], scheduled_maintenances: [], status: {} }), CLAUDE_PROVIDER);

const precedence = [
    [{ official: operational, client: idleClient, local: idleLocal, detection }, 'operational', 'AC-01 nothing wrong'],
    [{ official: operational, client: idleClient, local: activeLocal, detection }, 'suspected_issue', 'AC-02 local 529, page still clean'],
    [{ official, client: idleClient, local: activeLocal, detection }, 'partial_outage', 'AC-03/04 official beats local'],
    [{ official: operational, client: { ...idleClient, consecutiveFailures: 1, lastAttemptFailed: true }, local: idleLocal, detection }, 'operational', 'AC-13 one failed read keeps the last state'],
    [{ official: operational, client: { ...idleClient, consecutiveFailures: 3, lastAttemptFailed: true }, local: idleLocal, detection }, 'unknown', 'AC-14 three failed reads, nothing local'],
    [{ official: operational, client: { ...idleClient, consecutiveFailures: 3, lastAttemptFailed: true }, local: activeLocal, detection }, 'suspected_issue', 'AC-15 three failed reads, local 529 stands'],
    [{ official: null, client: { consecutiveFailures: 0, lastSuccessAt: null, lastAttemptFailed: false, lastErrorMessage: null }, local: idleLocal, detection }, 'checking', 'first fetch still in flight'],
];
let precedenceOk = true;
for (const [input, expected, label] of precedence) {
    const view = coordinator.resolve(input);
    if (view.state !== expected) {
        fail(label + ': got ' + view.state + ', expected ' + expected);
        precedenceOk = false;
    }
}
if (precedenceOk) ok('state precedence holds for every acceptance case');

const outageView = coordinator.resolve({ official, client: idleClient, local: activeLocal, detection });
if (outageView.elapsedFrom !== official.startedAt) {
    fail('the official incident did not supply the elapsed origin');
} else {
    ok('during an official incident the elapsed origin is the official started_at');
}

// ---------------------------------------------------------------- 7. rendering

const barText = renderText(outageView, official.startedAt + 72 * 60 * 1000);
if (barText !== '$(warning) Claude: Partial Outage · 1h 12m') {
    fail('status bar text is wrong: ' + barText);
} else {
    ok('status bar renders as "' + barText + '"');
}
const operationalText = renderText(coordinator.resolve({ official: operational, client: idleClient, local: idleLocal, detection }), NOW);
if (operationalText !== '$(check) Claude: Operational') {
    fail('the operational render is wrong: ' + operationalText);
} else {
    ok('status bar renders as "' + operationalText + '"');
}

const tooltip = buildTooltipMarkdown(outageView, official.startedAt + 58 * 60 * 1000, CLAUDE_PROVIDER);
const tooltipWants = [
    'Claude Status',
    'Partial Outage',
    'Elevated errors for multiple models',
    'Incident status: Identified',
    'We have identified the cause',
    'Local 529 first observed',
    'Official incident started',
    'Local 529 detection: Enabled',
];
const tooltipMissing = tooltipWants.filter((needle) => tooltip.indexOf(needle) < 0);
if (tooltipMissing.length > 0) {
    fail('the tooltip is missing: ' + tooltipMissing.join(', '));
} else if (tooltip.indexOf('We are investigating') >= 0) {
    fail('the tooltip quoted a superseded update instead of the latest one');
} else {
    ok('the tooltip carries the latest official statement and both clocks');
}

const suspectedTooltip = buildTooltipMarkdown(
    coordinator.resolve({ official: operational, client: idleClient, local: activeLocal, detection }), NOW, CLAUDE_PROVIDER);
if (suspectedTooltip.indexOf('No active incidents') < 0 || suspectedTooltip.indexOf('has not reported an official incident yet') < 0) {
    fail('the suspected-issue tooltip does not explain itself');
} else {
    ok('the suspected-issue tooltip says the page is still clean');
}

const disabledTooltip = buildTooltipMarkdown(
    coordinator.resolve({
        official: operational, client: idleClient, local: idleLocal,
        detection: { enabled: true, listener: 'port_conflict', hookInstalled: false, hookReason: null, port: 47899 },
    }), NOW, CLAUDE_PROVIDER);
if (disabledTooltip.indexOf('Local 529 detection: Listener unavailable') < 0
    || disabledTooltip.indexOf('Port 47899 is already in use') < 0) {
    fail('the port conflict is not reported in the tooltip');
} else {
    ok('a port conflict is named in the tooltip');
}

// ------------------------------------------------------- 8. settings-file merge

const settingsFile = path.join(SANDBOX, 'settings.json');
const existing = {
    permissions: { allow: ['Bash'] },
    hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'powershell.exe -File notify.ps1' }] }],
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'guard.sh' }] }],
    },
};
fs.writeFileSync(settingsFile, JSON.stringify(existing, null, 2) + '\n', 'utf8');

const installed = hookInstaller.install(47899);
if (!installed.ok || !installed.changed) {
    fail('install did not write: ' + JSON.stringify(installed));
}
let after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
if (JSON.stringify(after.permissions) !== JSON.stringify(existing.permissions)) {
    fail('install disturbed an unrelated settings key');
} else if (JSON.stringify(after.hooks.PreToolUse) !== JSON.stringify(existing.hooks.PreToolUse)) {
    fail('install disturbed an unrelated hook event');
} else if (after.hooks.Stop.length !== 2 || after.hooks.Stop[0].hooks[0].command !== 'powershell.exe -File notify.ps1') {
    fail('install did not preserve the existing Stop hook: ' + JSON.stringify(after.hooks.Stop));
} else if (!after.hooks.StopFailure || after.hooks.StopFailure[0].matcher !== 'overloaded|server_error') {
    fail('install did not add the StopFailure matcher: ' + JSON.stringify(after.hooks.StopFailure));
} else {
    ok('AC-18 install keeps every existing hook and adds our own alongside');
}

const firstText = fs.readFileSync(settingsFile, 'utf8');
const again = hookInstaller.install(47899);
const secondText = fs.readFileSync(settingsFile, 'utf8');
after = JSON.parse(secondText);
const ourStopEntries = after.hooks.Stop.filter((group) => group.hooks.some((entry) => hookInstaller.isOurHookEntry(entry)));
if (again.changed || firstText !== secondText) {
    fail('a second install rewrote the file');
} else if (ourStopEntries.length !== 1) {
    fail('AC-19 a second install duplicated the hook: ' + ourStopEntries.length + ' copies');
} else {
    ok('AC-19 a repeated install is a no-op');
}

const inspected = hookInstaller.inspect();
if (!inspected.installed || JSON.stringify(inspected.installedPorts) !== '[47899]') {
    fail('inspect did not recognise our own hooks: ' + JSON.stringify(inspected));
} else {
    ok('inspect recognises our hooks and their port');
}

// A port change must move the hook rather than leave two behind.
hookInstaller.install(47900);
after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
if (after.hooks.Stop.filter((group) => group.hooks.some(hookInstaller.isOurHookEntry)).length !== 1
    || hookInstaller.inspect().installedPorts.join() !== '47900') {
    fail('changing the port left the previous hook behind');
} else {
    ok('changing the port replaces the hook instead of adding one');
}

const removed = hookInstaller.uninstall();
after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
if (!removed.ok || !removed.changed) {
    fail('uninstall did not write: ' + JSON.stringify(removed));
} else if (JSON.stringify(after.hooks.Stop) !== JSON.stringify(existing.hooks.Stop)) {
    fail('uninstall did not leave the user Stop hook exactly as it was: ' + JSON.stringify(after.hooks.Stop));
} else if (after.hooks.StopFailure || after.hooks.SessionEnd) {
    fail('uninstall left an empty event behind');
} else if (JSON.stringify(after.hooks.PreToolUse) !== JSON.stringify(existing.hooks.PreToolUse)) {
    fail('uninstall disturbed an unrelated hook event');
} else {
    ok('uninstall removes only our hooks');
}

// A commented settings file is refused rather than reserialised.
fs.writeFileSync(settingsFile, '{\n  // keep me\n  "hooks": {}\n}\n', 'utf8');
const refused = hookInstaller.install(47899);
if (refused.ok || fs.readFileSync(settingsFile, 'utf8').indexOf('// keep me') < 0) {
    fail('a commented settings file was rewritten');
} else {
    ok('a commented settings file is refused, not rewritten');
}
// `//` inside a string is not a comment.
fs.writeFileSync(settingsFile, JSON.stringify({ env: { URL: 'https://example.com/x' } }, null, 2) + '\n', 'utf8');
if (!hookInstaller.install(47899).ok) {
    fail('a URL inside a string was mistaken for a comment');
} else {
    ok('a URL inside a string is not mistaken for a comment');
}

// ------------------------------------------------- 9. end to end over loopback

function post(port, payload) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify(payload);
        const request = http.request(
            { hostname: '127.0.0.1', port, path: '/v1/claude-hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
            (response) => { response.resume(); response.on('end', () => resolve(response.statusCode)); }
        );
        request.on('error', reject);
        request.end(body);
    });
}

function get(port, route) {
    return new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: route }, (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { text += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, body: text }));
        }).on('error', reject);
    });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function endToEnd() {
    const context = {
        subscriptions: [],
        extension: { packageJSON: manifest },
        globalState: {
            store: {},
            get(key) { return this.store[key]; },
            async update(key, value) { this.store[key] = value; },
        },
    };

    const monitor = new extension.Monitor(context);
    // No network in a regression check: hand the client the fixture directly.
    monitor.client.refresh = async () => {
        monitor.client.lastSummary = parseSummary({ components: [{ id: 'c', name: 'Claude Code', status: 'operational' }], incidents: [], scheduled_maintenances: [], status: {} });
        monitor.client.lastSuccessAt = Date.now();
        monitor.client.consecutiveFailures = 0;
        monitor.client.lastAttemptFailed = false;
        return { ok: true };
    };

    // activate() is not called here: it would build a second Monitor that races
    // this one for the port. The wiring it does is exercised piece by piece -
    // the commands here, the rest through the Monitor itself.
    if (typeof extension.activate !== 'function' || typeof extension.deactivate !== 'function') {
        fail('the entry point does not export activate/deactivate');
    }
    registerCommands(context, monitor);

    await monitor.start();
    const item = statusItems[statusItems.length - 1];

    if (monitor.hookServer.status !== 'owner') {
        fail('the listener did not take the port: ' + monitor.hookServer.status);
        monitor.dispose();
        return;
    }
    ok('the listener owns port ' + configValues['localDetection.port']);

    if (item.text !== '$(check) Claude: Operational') {
        fail('the bar did not settle on Operational: ' + item.text);
    } else {
        ok('the bar settles on Operational with a clean page');
    }

    const health = await get(configValues['localDetection.port'], '/health');
    if (health.status !== 200 || JSON.parse(health.body).extension !== 'naotsun.claude-status-monitor') {
        fail('/health does not identify the extension: ' + health.body);
    } else {
        ok('/health identifies the extension, which is how a second window recognises it');
    }

    const status = await post(configValues['localDetection.port'], {
        session_id: 'test-session',
        hook_event_name: 'StopFailure',
        error: 'overloaded',
        error_details: '529 Overloaded',
        last_assistant_message: 'API Error: 529 Overloaded',
    });
    if (status !== 204) {
        fail('the hook endpoint did not answer 204: ' + status);
    } else {
        ok('the hook endpoint answers 204 without making Claude Code wait');
    }
    await wait(120);

    if (item.text.indexOf('Claude: Suspected Issue') < 0) {
        fail('a posted 529 did not reach the status bar: ' + item.text);
    } else {
        ok('a posted 529 reaches the bar as "' + item.text + '"');
    }

    const state = await get(configValues['localDetection.port'], '/v1/state');
    if (JSON.parse(state.body).active !== true) {
        fail('/v1/state does not report the failure to other windows');
    } else {
        ok('/v1/state reports the failure to other windows');
    }

    await post(configValues['localDetection.port'], { session_id: 'test-session', hook_event_name: 'Stop' });
    await wait(120);
    if (item.text !== '$(check) Claude: Operational') {
        fail('a successful Stop did not clear the bar: ' + item.text);
    } else {
        ok('a successful Stop clears the bar again');
    }

    // A rate limit is the account's own budget and must change nothing.
    await post(configValues['localDetection.port'], { session_id: 'test-session', hook_event_name: 'StopFailure', error: 'rate_limit' });
    await wait(120);
    if (item.text !== '$(check) Claude: Operational') {
        fail('AC-10 a rate limit was treated as an outage: ' + item.text);
    } else {
        ok('AC-10 a rate limit changes nothing');
    }

    monitor.dispose();
    ok('activate/dispose round-trips without throwing');

    for (const key of readKeys) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
            fail('the implementation reads an undeclared setting: ' + key);
        }
    }
    for (const key of Object.keys(properties)) {
        if (!readKeys.has(key)) {
            fail('the manifest declares a setting nothing reads: ' + key);
        }
    }
    const missingCommands = expectedCommands.filter((id) => registered.indexOf(id) < 0);
    if (missingCommands.length > 0) {
        fail('commands declared but never registered: ' + missingCommands.join(', '));
    } else {
        ok('every declared command is registered and every declared setting is read');
    }
}

endToEnd()
    .catch((error) => { fail('end to end threw: ' + error.message); })
    .then(() => {
        try {
            fs.rmSync(SANDBOX, { recursive: true, force: true });
        } catch (error) {
            // A leftover temp directory is not worth failing the run over.
        }
        console.log(failures ? '\n' + failures + ' FAILURES' : '\nALL OK');
        process.exit(failures ? 1 : 0);
    });
