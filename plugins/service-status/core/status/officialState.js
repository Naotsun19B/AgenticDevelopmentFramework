'use strict';

/** Reduces a parsed summary to one display state plus the facts the tooltip
 * quotes.
 *
 * Two decisions live here and nowhere else:
 *
 *   - which part of the page the tool cares about. The provider's definition
 *     says which components and which component-less incidents matter. An
 *     outage elsewhere on the page (claude.ai, for Claude Code) does not stop
 *     the tool from working, so it must not turn the bar yellow. It is still
 *     worth naming in the tooltip, which is why the unrelated incidents are
 *     carried through rather than dropped.
 *
 *   - which incident represents the whole situation. The bar has room for one
 *     state and one elapsed time, so several concurrent incidents have to
 *     collapse into a primary one.
 */

const {
    COMPONENT_SEVERITY,
    COMPONENT_DISPLAY_STATE,
    IMPACT_PRIORITY,
    IMPACT_SEVERITY,
    SEVERITY_DISPLAY_STATE,
    CLOSED_INCIDENT_STATUSES,
} = require('./statusTypes');

/** @typedef {import('../providers/index').StatusProvider} StatusProvider */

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

/** The severity an incident's impact stands for, when it names no components. */
function impactSeverityOf(impact) {
    const rank = IMPACT_SEVERITY[impact];
    return typeof rank === 'number' ? rank : 0;
}

function isOpen(entity) {
    return !CLOSED_INCIDENT_STATUSES.has(entity.status);
}

/** Does this incident touch the part of the page the provider cares about?
 *
 * An incident that names components is judged by them. One that names none
 * (a page whose incident list carries no components) is judged by the
 * provider's own rule, and never counts when the provider has none.
 */
function isRelevantIncident(incident, provider) {
    if (incident.components.length > 0) {
        return incident.components.some((component) => provider.isRelevantComponent(component.name));
    }
    return typeof provider.isRelevantIncident === 'function' && provider.isRelevantIncident(incident);
}

/** How bad an incident is, judged only by the components we care about.
 *
 * An incident that also lists claude.ai as major_outage is not thereby more
 * severe for our purposes, so the unrelated components are skipped. An
 * incident that names no components is as bad as its impact says.
 */
function relevantSeverityOf(incident, provider) {
    if (incident.components.length === 0) {
        return impactSeverityOf(incident.impact);
    }
    let worst = 0;
    for (const component of incident.components) {
        if (provider.isRelevantComponent(component.name)) {
            worst = Math.max(worst, severityOf(component.status));
        }
    }
    return worst;
}

/** Severity, then impact, then age - oldest wins the tie (spec 11). */
function comparePrimaryFor(provider) {
    return (a, b) => {
        const bySeverity = relevantSeverityOf(b, provider) - relevantSeverityOf(a, provider);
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
    };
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
 * @param {StatusProvider} provider whose page the summary was read from
 * @returns {OfficialSnapshot}
 */
function evaluate(summary, provider) {
    const relevantComponents = summary.components.filter((component) => provider.isRelevantComponent(component.name));

    let worstSeverity = 0;
    let worstStatus = 'operational';
    for (const component of relevantComponents) {
        if (severityOf(component.status) > worstSeverity) {
            worstSeverity = severityOf(component.status);
            worstStatus = component.status;
        }
    }

    const openIncidents = summary.incidents.filter(isOpen);
    const incidents = openIncidents.filter((incident) => isRelevantIncident(incident, provider));
    const unrelatedIncidents = openIncidents.filter((incident) => !incidents.includes(incident));

    // An incident that names no components carries the only word on how bad it
    // is, so it stands in for the component status the page does not give.
    let worstState = (worstSeverity > 0 ? COMPONENT_DISPLAY_STATE[worstStatus] || 'degraded_performance' : null);
    for (const incident of incidents) {
        const severity = (incident.components.length === 0 ? impactSeverityOf(incident.impact) : 0);
        if (severity > worstSeverity) {
            worstSeverity = severity;
            worstState = SEVERITY_DISPLAY_STATE[severity] || 'degraded_performance';
        }
    }

    const maintenances = summary.maintenances.filter(
        (entry) => entry.status === 'in_progress' && entry.components.some((component) => provider.isRelevantComponent(component.name))
    );

    const ranked = incidents.slice().sort(comparePrimaryFor(provider));
    const primaryIncident = ranked.length > 0 ? ranked[0] : null;

    let state;
    if (worstSeverity > 0) {
        state = worstState;
    } else if (primaryIncident) {
        // The components are back but the incident is still open - the provider
        // is watching it. This is the case spec 10 calls out for `monitoring`,
        // and an incident still under investigation with healthy components
        // reads the same way from here.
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
function affectedRelevantNames(incident, provider) {
    return incident.components
        .filter((component) => provider.isRelevantComponent(component.name))
        .map((component) => component.name);
}

module.exports = {
    evaluate,
    isRelevantIncident,
    relevantSeverityOf,
    affectedRelevantNames,
    severityOf,
    impactRank,
    impactSeverityOf,
    comparePrimaryFor,
};
