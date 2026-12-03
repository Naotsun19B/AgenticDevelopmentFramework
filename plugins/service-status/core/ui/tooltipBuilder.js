'use strict';

/** Builds the hover text as markdown.
 *
 * Kept free of any vscode import so it can be exercised directly: the tooltip
 * is the only place the official statement is ever shown, so its wording is
 * worth being able to test without a running extension host.
 *
 * Everything that came off the network is escaped before it goes in. The
 * MarkdownString the caller wraps this in is untrusted, so a command link
 * cannot fire, but an unescaped incident title would still be free to reflow
 * the whole tooltip.
 */

const { describe } = require('../state/displayState');
const { formatElapsed, formatClock, formatTimestamp } = require('./elapsedFormatter');
const { affectedRelevantNames } = require('../status/officialState');

/** A plain-text mark per state, since codicons do not render in a tooltip. */
const STATE_MARKS = {
    checking: '',
    operational: '',
    suspected_issue: '⚠',
    degraded_performance: '⚠',
    partial_outage: '⚠',
    major_outage: '✕',
    monitoring: '◉',
    maintenance: '⚙',
    unknown: '?',
};

/** Neutralise markdown without making the text unreadable.
 *
 * Only the characters that mean something inline are escaped, plus the block
 * markers when they open a line. Escaping the full punctuation set as well
 * would be equally safe but turns "api.anthropic.com" into a thicket of
 * backslashes in every place the raw string is looked at.
 */
function escapeMarkdown(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/[\\`*_[\]<>|~]/g, '\\$&')
        .replace(/^(\s*)([#>+-]|\d+\.)/gm, '$1\\$2');
}

/** Statuspage writes its updates as prose with hard wraps; keep the wraps. */
function quote(body) {
    return String(body || '')
        .split(/\r?\n/)
        .map((line) => '> ' + escapeMarkdown(line.trim()))
        .join('\n');
}

function titleCase(value) {
    const text = String(value || '').replace(/_/g, ' ').trim();
    if (!text) {
        return 'Unknown';
    }
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function describeIncident(incident, now, provider) {
    const lines = [];
    lines.push('**' + escapeMarkdown(incident.name) + '**');

    const facts = [];
    facts.push('Incident status: ' + escapeMarkdown(titleCase(incident.status)));
    if (incident.startedAt) {
        facts.push('Started: ' + formatTimestamp(incident.startedAt, now));
        facts.push('Elapsed: ' + formatElapsed(now - incident.startedAt));
    }
    const affected = affectedRelevantNames(incident, provider);
    if (affected.length > 0) {
        facts.push('Affected: ' + affected.map(escapeMarkdown).join(', '));
    }
    lines.push(facts.join('  \n'));

    const latest = incident.updates.length > 0 ? incident.updates[0] : null;
    if (latest && latest.body) {
        lines.push('Latest official update — ' + formatTimestamp(latest.at, now));
        lines.push(quote(latest.body));
    }

    return lines.join('\n\n');
}

function officialSection(view, now, provider) {
    const official = view.official;
    const snapshot = official.snapshot;

    if (!snapshot) {
        return official.unavailable
            ? 'The official status page could not be read.'
            : 'Reading the official status page...';
    }

    if (snapshot.incidents.length === 0 && snapshot.maintenances.length === 0) {
        if (snapshot.state === 'operational') {
            return 'No active incidents affecting ' + provider.scopeLabel + '.';
        }
        // A component can be marked down without an incident record behind it.
        // Naming the components is all the detail there is to give.
        const degraded = snapshot.relevantComponents
            .filter((component) => component.status !== 'operational')
            .map((component) => escapeMarkdown(component.name) + ': ' + escapeMarkdown(titleCase(component.status)));
        return ['No incident has been published, but a component is not operational.']
            .concat(degraded)
            .join('  \n');
    }

    const blocks = [];
    for (const incident of snapshot.incidents) {
        blocks.push(describeIncident(incident, now, provider));
    }
    for (const maintenance of snapshot.maintenances) {
        const facts = ['**' + escapeMarkdown(maintenance.name) + '**', 'Maintenance in progress'];
        if (maintenance.startedAt) {
            facts.push('Started: ' + formatTimestamp(maintenance.startedAt, now));
        }
        blocks.push(facts.join('  \n'));
    }
    return blocks.join('\n\n---\n\n');
}

function localSection(view, now) {
    if (!view.local) {
        return null;
    }
    const local = view.local.snapshot;
    if (!local.active) {
        return null;
    }

    const lines = [];
    if (view.state === 'suspected_issue') {
        lines.push('Claude Code returned an overloaded / server-side error, but Anthropic has not reported an official incident yet.');
    }

    const facts = [];
    if (local.startedAt) {
        facts.push('Local first observed: ' + formatTimestamp(local.startedAt, now));
    }
    if (local.lastFailureAt) {
        facts.push('Local last observed: ' + formatTimestamp(local.lastFailureAt, now));
    }
    facts.push('Affected local sessions: ' + local.sessionCount);
    lines.push(facts.join('  \n'));

    const detail = local.errorDetails || local.lastAssistantMessage;
    if (detail) {
        lines.push('Last local error:  \n`' + String(detail).replace(/`/g, "'").replace(/\r?\n/g, ' ') + '`');
    } else if (local.errorType) {
        lines.push('Last local error: `' + escapeMarkdown(local.errorType) + '`');
    }

    return lines.join('\n\n');
}

function footerSection(view, now) {
    const lines = [];

    if (view.official.checkedAt) {
        lines.push('Official status checked: ' + formatClock(view.official.checkedAt));
    }
    if (view.official.lastAttemptFailed) {
        const detail = view.official.lastErrorMessage ? ' (' + escapeMarkdown(view.official.lastErrorMessage) + ')' : '';
        lines.push('Official status refresh failed' + detail + '.');
        if (view.official.checkedAt) {
            lines.push('Last successful check: ' + formatClock(view.official.checkedAt));
        }
    }

    // A provider without local detection has nothing more to say here.
    if (!view.local) {
        return lines.join('  \n');
    }

    lines.push('Local 529 detection: ' + view.local.detectionLabel);
    if (view.local.listener === 'port_conflict') {
        lines.push('Local Detection Unavailable: Port ' + view.local.port + ' is already in use.');
    } else if (view.local.listener === 'secondary') {
        lines.push('Another VS Code window owns the listener on port ' + view.local.port + '.');
    } else if (view.local.enabled && !view.local.hookInstalled && view.local.hookReason) {
        lines.push('Claude Code hook not added: ' + escapeMarkdown(view.local.hookReason) + '.');
    }

    return lines.join('  \n');
}

/**
 * @param {object} view the object StateCoordinator.resolve produced
 * @param {number} now epoch ms
 * @param {import('../providers/index').StatusProvider} provider whose status the view shows
 * @returns {string} markdown for a MarkdownString
 */
function buildTooltipMarkdown(view, now, provider) {
    const at = typeof now === 'number' ? now : Date.now();
    const meta = describe(view.state);
    const mark = STATE_MARKS[view.state] || '';

    const heading = ['**' + escapeMarkdown(provider.label) + ' Status**'];
    const stateLine = (mark ? mark + ' ' : '') + '**' + meta.label + '**'
        + (meta.timed && view.elapsedFrom ? ' · ' + formatElapsed(at - view.elapsedFrom) : '');
    heading.push(stateLine);

    const sections = [heading.join('\n\n')];

    const official = officialSection(view, at, provider);
    if (official) {
        sections.push(official);
    }

    const local = localSection(view, at);
    if (local) {
        sections.push(local);
    }

    // When both clocks exist, showing them together is the point: it makes clear
    // that the elapsed time in the bar is Anthropic's, not ours.
    const snapshot = view.official.snapshot;
    if (view.source === 'official' && snapshot && snapshot.primaryIncident
        && snapshot.primaryIncident.startedAt && view.local && view.local.snapshot.startedAt) {
        sections.push([
            'Local 529 first observed: ' + formatTimestamp(view.local.snapshot.startedAt, at),
            'Official incident started: ' + formatTimestamp(snapshot.primaryIncident.startedAt, at),
        ].join('  \n'));
    }

    if (snapshot && snapshot.unrelatedIncidents.length > 0) {
        const names = snapshot.unrelatedIncidents.map((incident) => escapeMarkdown(incident.name));
        sections.push('Elsewhere on the status page: ' + names.join('; ') + '.');
    }

    const footer = footerSection(view, at);
    if (footer) {
        sections.push(footer);
    }

    return sections.join('\n\n---\n\n');
}

module.exports = { buildTooltipMarkdown, escapeMarkdown, STATE_MARKS };
