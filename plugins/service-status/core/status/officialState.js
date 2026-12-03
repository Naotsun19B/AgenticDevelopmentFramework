'use strict';

/** Reduces a parsed summary to one display state plus the facts the tooltip
 * quotes.
 *
 * Two decisions live here and nowhere else:
 *
 *   - which components this extension cares about. status.claude.com covers
 *     claude.ai and Claude Cowork as well, and an outage confined to those does
 *     not stop Claude Code from working, so it must not turn the bar yellow. It
 *     is still worth naming in the tooltip, which is why the unrelated
 *     incidents are carried through rather than dropped.
 *
 *   - which incident represents the whole situation. The bar has room for one
 *     state and one elapsed time, so several concurrent incidents have to
 *     collapse into a primary one.
 */

const {
    COMPONENT_SEVERITY,
    COMPONENT_DISPLAY_STATE,
    IMPACT_PRIORITY,
    CLOSED_INCIDENT_STATUSES,
} = require('./statusTypes');

/** Does this component name gate Claude Code?
 *
 * Exact-match on the two names the page uses today, with a substring allowance
 * for the API entry because it is written as "Claude API (api.anthropic.com)"
 * and the parenthetical has changed before.
 */
function isRelevantComponent(name) {
    const value = String(name || '').toLowerCase().trim();
    return value === 'claude code' || value.includes('claude api');
}

function severityOf(status) {
    const rank = COMPONENT_SEVERITY[status];
    // An enum value we have never seen is not evidence of an outage. Treating it
    // as operational keeps a Statuspage change from producing a false alarm.
    return typeof rank === 'number' ? rank : 0;
}

function impactRank(impact) {
    const rank = IMPACT_PRIORITY[impact];
    return typeof rank === 'number' ? rank : 0;
}

function isOpen(entity) {
    return !CLOSED_INCIDENT_STATUSES.has(entity.status);
}

/** How bad an incident is, judged only by the components we care about.
 *
 * An incident that also lists claude.ai as major_outage is not thereby more
 * severe for our purposes, so the unrelated components are skipped.
 */
function relevantSeverityOf(incident) {
    let worst = 0;
    for (const component of incident.components) {
        if (isRelevantComponent(component.name)) {
            worst = Math.max(worst, severityOf(component.status));
        }
    }
    return worst;
}

/** Severity, then impact, then age - oldest wins the tie (spec 11). */
function comparePrimary(a, b) {
    const bySeverity = relevantSeverityOf(b) - relevantSeverityOf(a);
    if (bySeverity !== 0) {
        return bySeverity;
    }
    const byImpact = impactRank(b.impact) - impactRank(a.impact);
    if (byImpact !== 0) {
        return byImpact;
    }
    // Missing timestamps sort last so a dated incident is preferred as primary,
    // its started_at being what the elapsed time is measured from.
    const left = a.startedAt === null ? Number.MAX_SAFE_INTEGER : a.startedAt;
    const right = b.startedAt === null ? Number.MAX_SAFE_INTEGER : b.startedAt;
    return left - right;
}

/**
 * @typedef {object} OfficialSnapshot
 * @property {string} state one of the DisplayState values, never 'suspected_issue'
 * @property {number|null} startedAt what the elapsed time is measured from
 * @property {object|null} primaryIncident the incident the bar represents
 * @property {object[]} incidents every open incident touching a relevant component
 * @property {object[]} unrelatedIncidents open incidents elsewhere on the page
 * @property {object[]} relevantComponents the components we watch, with their status
 * @property {object[]} maintenances in-progress maintenance touching a relevant component
 */

/**
 * @param {import('./statusTypes').StatusSummary} summary
 * @returns {OfficialSnapshot}
 */
function evaluate(summary) {
    const relevantComponents = summary.components.filter((component) => isRelevantComponent(component.name));

    let worstStatus = 'operational';
    for (const component of relevantComponents) {
        if (severityOf(component.status) > severityOf(worstStatus)) {
            worstStatus = component.status;
        }
    }

    const openIncidents = summary.incidents.filter(isOpen);
    const incidents = openIncidents.filter((incident) => incident.components.some((component) => isRelevantComponent(component.name)));
    const unrelatedIncidents = openIncidents.filter((incident) => !incidents.includes(incident));

    const maintenances = summary.maintenances.filter(
        (entry) => entry.status === 'in_progress' && entry.components.some((component) => isRelevantComponent(component.name))
    );

    const ranked = incidents.slice().sort(comparePrimary);
    const primaryIncident = ranked.length > 0 ? ranked[0] : null;

    let state;
    if (severityOf(worstStatus) > 0) {
        state = COMPONENT_DISPLAY_STATE[worstStatus] || 'degraded_performance';
    } else if (primaryIncident) {
        // The components are back but the incident is still open - Anthropic is
        // watching it. This is the case spec 10 calls out for `monitoring`, and
        // an incident still under investigation with healthy components reads
        // the same way from here.
        state = 'monitoring';
    } else if (maintenances.length > 0) {
        state = 'maintenance';
    } else {
        state = 'operational';
    }

    let startedAt = null;
    if (primaryIncident) {
        startedAt = primaryIncident.startedAt;
    } else if (state === 'maintenance' && maintenances.length > 0) {
        startedAt = maintenances[0].startedAt;
    }

    return {
        state,
        startedAt,
        primaryIncident,
        incidents: ranked,
        unrelatedIncidents,
        relevantComponents,
        maintenances,
    };
}

/** Names of the components an incident affects that we actually watch. */
function affectedRelevantNames(incident) {
    return incident.components
        .filter((component) => isRelevantComponent(component.name))
        .map((component) => component.name);
}

module.exports = {
    evaluate,
    isRelevantComponent,
    relevantSeverityOf,
    affectedRelevantNames,
    severityOf,
    impactRank,
    comparePrimary,
};
