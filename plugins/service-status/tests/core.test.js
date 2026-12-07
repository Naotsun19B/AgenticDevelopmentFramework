'use strict';

// Tests of the service status core on its own: the reduction of the official
// status summary, the elapsed-time text, the rules that tell a local overload
// from other failures, the health tracker and the precedence between the two
// signals. They use only Node's built-in test runner and need no editor, no
// harness and no network.
//
// Run from the repository root:
//
//   node --test plugins/service-status/tests/core.test.js
//
// The checks run top to bottom and share their fixtures, so each one reports
// through fail() and every section becomes one test at the end.

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');

const CORE = path.join(__dirname, '..', 'core');
const { parseSummary } = require(path.join(CORE, 'status/statusParser.js'));
const { parseFeed } = require(path.join(CORE, 'status/feeds.js'));
const officialState = require(path.join(CORE, 'status/officialState.js'));
const {
    CLAUDE_PROVIDER,
    CODEX_PROVIDER,
    COPILOT_PROVIDER,
    GEMINI_PROVIDER,
    providerOf,
} = require(path.join(CORE, 'providers/index.js'));
const { buildTooltipMarkdown } = require(path.join(CORE, 'ui/tooltipBuilder.js'));
const { formatElapsed } = require(path.join(CORE, 'ui/elapsedFormatter.js'));
const { classifyFailure } = require(path.join(CORE, 'local/localTypes.js'));
const { LocalHealthTracker, emptySnapshot } = require(path.join(CORE, 'local/localHealthTracker.js'));
const { StateCoordinator } = require(path.join(CORE, 'state/stateCoordinator.js'));

// What went wrong in each section, in the order the sections ran.
const failuresBySection = new Map();
let currentSection = '';

/** Starts a section; the failures that follow belong to it. */
function section(name) {
    currentSection = name;
    failuresBySection.set(name, []);
}

const fail = (message) => failuresBySection.get(currentSection).push(message);
const ok = () => {};

section('official state reducer');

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

// An incident that names no components does not count for Claude, whose page
// always names them.
const componentless = JSON.parse(JSON.stringify(summaryFixture));
componentless.components.forEach((component) => { component.status = 'operational'; });
componentless.incidents = [Object.assign({}, summaryFixture.incidents[0], { components: [] })];
if (officialState.evaluate(parseSummary(componentless), CLAUDE_PROVIDER).state !== 'operational') {
    fail('a component-less incident counted for a provider without an incident rule');
} else {
    ok('a component-less incident does not count for Claude');
}

section('provider definitions and feeds');

if (providerOf('claude') !== CLAUDE_PROVIDER || providerOf('codex') !== CODEX_PROVIDER || providerOf('nobody') !== null) {
    fail('providerOf does not find the definitions by ID');
} else {
    ok('providerOf finds each definition and answers null for an unknown ID');
}

// The shape status.openai.com's incidents.json has: no components, no started_at.
const incidentListFixture = {
    page: { id: 'p', name: 'OpenAI', url: '', updated_at: '' },
    incidents: [
        {
            id: 'o-codex', name: 'Elevated errors with Codex thread creation', status: 'investigating', impact: 'major',
            created_at: '2026-08-24T14:00:00Z', updated_at: '', resolved_at: null,
            incident_updates: [{ id: 'ou1', status: 'investigating', body: 'Looking into it.', created_at: '2026-08-24T14:01:00Z' }],
        },
        {
            id: 'o-api', name: 'Slow Responses API', status: 'identified', impact: 'minor',
            created_at: '2026-08-24T13:00:00Z', updated_at: '', resolved_at: null, incident_updates: [],
        },
        {
            id: 'o-voice', name: 'Voice mode unavailable', status: 'investigating', impact: 'critical',
            created_at: '2026-08-24T12:00:00Z', updated_at: '', resolved_at: null, incident_updates: [],
        },
        {
            id: 'o-done', name: 'Codex was down', status: 'resolved', impact: 'critical',
            created_at: '2026-08-23T12:00:00Z', updated_at: '', resolved_at: '2026-08-23T13:00:00Z', incident_updates: [],
        },
    ],
};

const codexSummary = parseFeed(CODEX_PROVIDER.feed.kind, incidentListFixture);
if (codexSummary.incidents.length !== 4 || codexSummary.components.length !== 0 || codexSummary.maintenances.length !== 0) {
    fail('the incident list parser did not keep the incidents alone');
} else {
    ok('the incident list parses into a summary with incidents only');
}

const codexOfficial = officialState.evaluate(codexSummary, CODEX_PROVIDER);
if (codexOfficial.state !== 'partial_outage') {
    fail('a major component-less Codex incident did not read as Partial Outage: ' + codexOfficial.state);
} else {
    ok('a component-less incident is as bad as its impact (major -> Partial Outage)');
}
if (!codexOfficial.primaryIncident || codexOfficial.primaryIncident.id !== 'o-codex') {
    fail('the Codex primary incident is wrong: ' + (codexOfficial.primaryIncident && codexOfficial.primaryIncident.id));
} else {
    ok('the most severe relevant incident is primary, not the critical unrelated one');
}
if (codexOfficial.incidents.length !== 2 || codexOfficial.unrelatedIncidents.length !== 1) {
    fail('the Codex relevant / unrelated split by name is wrong: ' + codexOfficial.incidents.length + ' / ' + codexOfficial.unrelatedIncidents.length);
} else {
    ok('Codex incidents are told apart by name; resolved ones are dropped');
}
if (codexOfficial.startedAt !== Date.parse('2026-08-24T14:00:00Z')) {
    fail('the elapsed origin of a list without started_at is not created_at');
} else {
    ok('without started_at the elapsed time is measured from created_at');
}

const quietList = { incidents: [Object.assign({}, incidentListFixture.incidents[0], { impact: 'none' })] };
if (officialState.evaluate(parseFeed('statuspage-incidents', quietList), CODEX_PROVIDER).state !== 'monitoring') {
    fail('an open incident of impact none did not read as Monitoring');
} else {
    ok('an open component-less incident of impact none reads as Monitoring');
}

let unknownKindThrew = false;
try {
    parseFeed('no-such-kind', {});
} catch (error) {
    unknownKindThrew = true;
}
if (!unknownKindThrew) {
    fail('an unknown feed kind was read without complaint');
} else {
    ok('an unknown feed kind is refused');
}

if (providerOf('copilot') !== COPILOT_PROVIDER) {
    fail('providerOf does not find the Copilot definition');
} else {
    ok('providerOf finds the Copilot definition');
}

// The shape www.githubstatus.com's summary.json has: the whole of GitHub, and
// incidents that sometimes name no components.
const githubSummaryFixture = {
    page: { id: 'g', name: 'GitHub', url: '', time_zone: 'UTC', updated_at: '' },
    components: [
        { id: 'g1', name: 'Actions', status: 'major_outage' },
        { id: 'g2', name: 'Copilot', status: 'operational' },
        { id: 'g3', name: 'Copilot AI Model Providers', status: 'operational' },
    ],
    incidents: [],
    scheduled_maintenances: [],
};
const githubWith = (componentStatuses, incidents) => {
    const summary = JSON.parse(JSON.stringify(githubSummaryFixture));
    summary.components.forEach((component) => {
        component.status = componentStatuses[component.name] || component.status;
    });
    summary.incidents = incidents;
    return officialState.evaluate(parseFeed(COPILOT_PROVIDER.feed.kind, summary), COPILOT_PROVIDER);
};
const githubIncident = (id, name, componentNames) => ({
    id, name, status: 'investigating', impact: 'minor',
    started_at: '2026-08-24T14:00:00Z', created_at: '2026-08-24T14:00:00Z', updated_at: '', resolved_at: null,
    components: componentNames.map((componentName) => ({ id: componentName, name: componentName, status: 'degraded_performance' })),
    incident_updates: [],
});

const actionsOnly = githubWith({}, [githubIncident('g-actions', 'Incident with Actions', ['Actions'])]);
if (actionsOnly.state !== 'operational' || actionsOnly.incidents.length !== 0) {
    fail('an Actions outage counted for Copilot: ' + actionsOnly.state);
} else {
    ok('an outage of another GitHub product does not count for Copilot');
}

const modelProviders = githubWith(
    { 'Copilot AI Model Providers': 'degraded_performance' },
    [githubIncident('g-model', 'Disruption with some GitHub services', ['Copilot AI Model Providers'])],
);
if (modelProviders.state !== 'degraded_performance' || modelProviders.incidents.length !== 1) {
    fail('a degraded Copilot model provider did not read as Degraded: ' + modelProviders.state);
} else {
    ok('the Copilot AI Model Providers component counts for Copilot');
}

const componentlessGithub = githubWith({}, [
    githubIncident('g-connectors', 'Temporary degradation of Copilot Connectors (Preview)', []),
    githubIncident('g-mail', 'Disruption with Email Delivery', []),
]);
if (componentlessGithub.incidents.length !== 1 || componentlessGithub.incidents[0].id !== 'g-connectors') {
    fail('component-less GitHub incidents were not told apart by name: ' + componentlessGithub.incidents.length);
} else {
    ok('a component-less GitHub incident counts for Copilot only when its name says Copilot');
}

if (providerOf('gemini') !== GEMINI_PROVIDER) {
    fail('providerOf does not find the Gemini definition');
} else {
    ok('providerOf finds the Gemini definition');
}

if (!GEMINI_PROVIDER.isRelevantComponent('Gemini on Agent Platform')
    || !GEMINI_PROVIDER.isRelevantComponent('Vertex Gemini API')
    || !GEMINI_PROVIDER.isRelevantComponent('Google Antigravity for enterprises')
    || !GEMINI_PROVIDER.isRelevantComponent('Gemini Code Assist')
    || GEMINI_PROVIDER.isRelevantComponent('Gemini in BigQuery')
    || GEMINI_PROVIDER.isRelevantComponent('Cloud SQL')) {
    fail('Gemini relevant-component matching is wrong');
} else {
    ok('Gemini matches model API, Antigravity and Code Assist products, ignoring unrelated ones');
}

// The shape status.cloud.google.com's incidents.json has: a top-level array of
// incidents carrying affected_products, severity and status_impact.
const googleCloudFixture = [
    {
        id: 'gc-gemini-outage',
        begin: '2026-08-24T14:00:00+00:00',
        created: '2026-08-24T14:05:00+00:00',
        modified: '2026-08-24T14:20:00+00:00',
        external_desc: 'Elevated error rates on Gemini API global endpoint.',
        status_impact: 'SERVICE_OUTAGE',
        severity: 'medium',
        service_name: 'Multiple Products',
        affected_products: [
            { id: 'Z0FZJAMvEB4j3NbCJs6B', title: 'Vertex Gemini API', current_title: 'Gemini on Agent Platform' },
        ],
        most_recent_update: {
            when: '2026-08-24T14:20:00+00:00',
            text: 'Engineers are mitigating the issue.',
            status: 'SERVICE_OUTAGE',
        },
        updates: [
            {
                when: '2026-08-24T14:05:00+00:00',
                text: 'Investigating elevated errors.',
                status: 'SERVICE_DISRUPTION',
            },
            {
                when: '2026-08-24T14:20:00+00:00',
                text: 'Engineers are mitigating the issue.',
                status: 'SERVICE_OUTAGE',
            },
        ],
    },
    {
        id: 'gc-bigquery',
        begin: '2026-08-24T12:00:00+00:00',
        created: '2026-08-24T12:00:00+00:00',
        external_desc: 'Gemini in BigQuery query failures.',
        status_impact: 'SERVICE_OUTAGE',
        severity: 'high',
        affected_products: [
            { id: 'B6UVSigfvNU4EiMDrhP6', title: 'Gemini in BigQuery', current_title: 'Gemini in BigQuery' },
        ],
        most_recent_update: {
            when: '2026-08-24T12:10:00+00:00',
            text: 'BigQuery issue ongoing.',
            status: 'SERVICE_OUTAGE',
        },
        updates: [],
    },
    {
        id: 'gc-resolved',
        begin: '2026-08-23T10:00:00+00:00',
        created: '2026-08-23T10:05:00+00:00',
        end: '2026-08-23T11:30:00+00:00',
        external_desc: 'Past Antigravity outage.',
        status_impact: 'SERVICE_OUTAGE',
        severity: 'high',
        affected_products: [
            { id: 'hZpxrZf6wIdajCN6y30V', title: 'Google Antigravity for enterprises', current_title: 'Google Antigravity for enterprises' },
        ],
        most_recent_update: {
            when: '2026-08-23T11:30:00+00:00',
            text: 'Resolved.',
            status: 'AVAILABLE',
        },
        updates: [],
    },
];

const geminiSummary = parseFeed(GEMINI_PROVIDER.feed.kind, googleCloudFixture);
const geminiOfficial = officialState.evaluate(geminiSummary, GEMINI_PROVIDER);
if (geminiOfficial.state !== 'partial_outage') {
    fail('a medium SERVICE_OUTAGE on Gemini did not read as Partial Outage: ' + geminiOfficial.state);
} else {
    ok('Google Cloud SERVICE_OUTAGE (medium) reads as Partial Outage');
}
if (!geminiOfficial.primaryIncident || geminiOfficial.primaryIncident.id !== 'gc-gemini-outage') {
    fail('the Gemini primary incident is wrong: ' + (geminiOfficial.primaryIncident && geminiOfficial.primaryIncident.id));
} else {
    ok('the active Gemini incident is chosen as primary');
}
if (geminiOfficial.incidents.length !== 1 || geminiOfficial.unrelatedIncidents.length !== 1) {
    fail('Gemini relevant / unrelated split is wrong: ' + geminiOfficial.incidents.length + ' / ' + geminiOfficial.unrelatedIncidents.length);
} else {
    ok('resolved Google Cloud incidents are dropped and unrelated products stay separate');
}
if (geminiOfficial.startedAt !== Date.parse('2026-08-24T14:00:00+00:00')) {
    fail('Gemini elapsed time is not measured from begin');
} else {
    ok('Google Cloud elapsed time is measured from begin');
}
if (geminiOfficial.primaryIncident.updates[0].body !== 'Engineers are mitigating the issue.') {
    fail('Google Cloud updates are not sorted newest first');
} else {
    ok('Google Cloud updates are sorted newest first');
}

// High-severity SERVICE_OUTAGE maps to major_outage; componentless fallback matches by name.
const geminiMajor = officialState.evaluate(parseFeed(GEMINI_PROVIDER.feed.kind, [
    {
        id: 'gc-major',
        begin: '2026-08-24T14:30:00+00:00',
        external_desc: 'Major Antigravity service outage.',
        status_impact: 'SERVICE_OUTAGE',
        severity: 'high',
        affected_products: [],
        most_recent_update: { when: '2026-08-24T14:35:00+00:00', text: 'Outage.', status: 'SERVICE_OUTAGE' },
    },
]), GEMINI_PROVIDER);
if (geminiMajor.state !== 'major_outage') {
    fail('a high SERVICE_OUTAGE without affected_products did not read as Major Outage: ' + geminiMajor.state);
} else {
    ok('a high SERVICE_OUTAGE without affected_products matches by name and reads as Major Outage');
}

// An incident marked AVAILABLE without an end timestamp is treated as resolved.
const geminiAvailableOnly = officialState.evaluate(parseFeed(GEMINI_PROVIDER.feed.kind, [
    {
        id: 'gc-recovered',
        begin: '2026-08-24T13:00:00+00:00',
        external_desc: 'Recovered Gemini disruption.',
        status_impact: 'SERVICE_DISRUPTION',
        severity: 'low',
        affected_products: [{ id: 'Z0FZJAMvEB4j3NbCJs6B', title: 'Vertex Gemini API', current_title: 'Gemini on Agent Platform' }],
        most_recent_update: { when: '2026-08-24T13:30:00+00:00', text: 'Recovered.', status: 'AVAILABLE' },
    },
]), GEMINI_PROVIDER);
if (geminiAvailableOnly.state !== 'operational') {
    fail('an AVAILABLE incident without end did not read as Operational: ' + geminiAvailableOnly.state);
} else {
    ok('an AVAILABLE incident without end reads as Operational');
}

section('elapsed formatting');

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

section('local 529 classing');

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

section('health tracker');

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
    error_details: 'x'.repeat(900), cwd: 'D:/secret', transcript_path: 'D:/secret/transcript.jsonl',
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

section('state precedence');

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

section('tooltip wording');

const claudeView = coordinator.resolve({ official, client: idleClient, local: activeLocal, detection });
const claudeMarkdown = buildTooltipMarkdown(claudeView, NOW, CLAUDE_PROVIDER);
if (claudeMarkdown.indexOf('**Claude Status**') !== 0 || claudeMarkdown.indexOf('Local 529 detection: Enabled') < 0) {
    fail('the Claude tooltip lost its heading or its local detection line');
} else {
    ok('the Claude tooltip keeps its heading and local detection line');
}

const codexView = coordinator.resolve({ official: codexOfficial, client: idleClient });
if (codexView.local !== null || codexView.state !== 'partial_outage') {
    fail('a provider without local detection did not resolve to a view without local: ' + JSON.stringify(codexView.local));
} else {
    ok('a provider without local detection resolves with local: null');
}
const codexMarkdown = buildTooltipMarkdown(codexView, NOW, CODEX_PROVIDER);
if (codexMarkdown.indexOf('**Codex Status**') !== 0 || codexMarkdown.indexOf('529') >= 0 || codexMarkdown.indexOf('Voice mode unavailable') < 0) {
    fail('the Codex tooltip is worded wrong: ' + codexMarkdown);
} else {
    ok('the Codex tooltip names Codex, says nothing of local detection, and lists the unrelated incident');
}

const codexQuiet = coordinator.resolve({
    official: officialState.evaluate(parseFeed('statuspage-incidents', { incidents: [] }), CODEX_PROVIDER),
    client: idleClient,
});
if (buildTooltipMarkdown(codexQuiet, NOW, CODEX_PROVIDER).indexOf('No active incidents affecting Codex or the OpenAI API.') < 0) {
    fail('the operational Codex tooltip does not name its scope');
} else {
    ok('the operational tooltip names the provider\'s scope');
}

for (const [name, failures] of failuresBySection) {
    test(name, () => assert.deepEqual(failures, []));
}
